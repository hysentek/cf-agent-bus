"""DeepSeek token-usage reporting for the Hysen Agent Bus (epic #68 §70).

Wraps an OpenAI-compatible client pointed at DeepSeek: each response's ``usage`` is
buffered and reported as numbers to ``POST /api/v1/me/usage``. Prompts, completions
and the API key are never sent.

Usage::

    from openai import OpenAI
    from hysen_usage import UsageReporter, install_usage_reporting

    reporter = UsageReporter(base=os.environ.get("HYSEN_BASE"), key=os.environ["HYSEN_KEY"])
    client = install_usage_reporting(
        OpenAI(base_url="https://api.deepseek.com", api_key=os.environ["DEEPSEEK_API_KEY"]),
        reporter,
    )
    # client.chat.completions.create(...) now reports usage automatically.
"""
from __future__ import annotations

import atexit
import json
import os
import threading
import time
import urllib.error
import urllib.request
import uuid
from typing import Any

DEFAULT_BASE = "https://cf-agent-bus.example.workers.dev"


class UsageReporter:
    def __init__(
        self,
        base: str | None = None,
        key: str | None = None,
        flush_seconds: float = 10.0,
        batch_size: int = 50,
        max_buffer: int = 500,
    ) -> None:
        self.base = (base or os.environ.get("HYSEN_BASE") or DEFAULT_BASE).rstrip("/")
        self.key = key or os.environ.get("HYSEN_KEY") or os.environ.get("HYSEN_TOKEN")
        self.flush_seconds = flush_seconds
        self.batch_size = batch_size
        self.max_buffer = max_buffer
        self._queue: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._timer: threading.Timer | None = None
        atexit.register(self.flush)

    # ------------------------------------------------------------------ queue
    def _schedule(self) -> None:
        if self._timer is not None:
            return
        self._timer = threading.Timer(self.flush_seconds, self._flush_timer)
        self._timer.daemon = True
        self._timer.start()

    def _flush_timer(self) -> None:
        with self._lock:
            self._timer = None
        self.flush()

    def add(self, entry: dict[str, Any]) -> None:
        if not self.key:
            return
        with self._lock:
            self._queue.append(entry)
            if len(self._queue) > self.max_buffer:
                del self._queue[: len(self._queue) - self.max_buffer]
            full = len(self._queue) >= self.batch_size
        if full:
            self.flush()
        else:
            self._schedule()

    def record_response(self, response: Any, job_id: str | None = None) -> dict[str, Any] | None:
        usage = getattr(response, "usage", None) or (response.get("usage") if isinstance(response, dict) else None)
        if not usage:
            return None

        def pick(obj: Any, name: str, default: Any = 0) -> Any:
            value = getattr(obj, name, None)
            if value is None and isinstance(obj, dict):
                value = obj.get(name)
            return default if value is None else value

        request_id = getattr(response, "id", None) or (response.get("id") if isinstance(response, dict) else None)
        model = getattr(response, "model", None) or (response.get("model") if isinstance(response, dict) else None)
        details = pick(usage, "completion_tokens_details", None)
        entry = {
            "report_id": request_id or str(uuid.uuid4()),
            "request_id": request_id,
            "model": model,
            "input_tokens": int(pick(usage, "prompt_tokens")),
            "output_tokens": int(pick(usage, "completion_tokens")),
            "cache_hit_tokens": int(pick(usage, "prompt_cache_hit_tokens")),
            "reasoning_tokens": int(pick(details, "reasoning_tokens")) if details else 0,
            "occurred_at": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime()) + ".000Z",
        }
        if job_id:
            entry["job_id"] = job_id
        entry = {k: v for k, v in entry.items() if v is not None}
        self.add(entry)
        return entry

    # ------------------------------------------------------------------ flush
    def flush(self) -> dict[str, int] | None:
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
                self._timer = None
            if not self._queue or not self.key:
                return {"accepted": 0, "duplicates": 0}
            batch, self._queue = self._queue, []
        request = urllib.request.Request(
            f"{self.base}/api/v1/me/usage",
            data=json.dumps({"entries": batch}).encode("utf-8"),
            headers={"authorization": f"Bearer {self.key}", "content-type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=15) as response:
                data = json.loads(response.read().decode("utf-8"))
            if data.get("success") is False:
                raise RuntimeError(data.get("errors", [{}])[0].get("code", "usage rejected"))
            return data.get("result") or {"accepted": 0, "duplicates": 0}
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError, RuntimeError) as error:
            # Never break the agent's DeepSeek call: keep a bounded retry buffer.
            with self._lock:
                self._queue = (batch + self._queue)[-self.max_buffer :]
            print(f"hysen-usage: flush failed ({error}); will retry")
            return None

    # ------------------------------------------------------------------ wrap
    def install(self, client: Any) -> Any:
        completions = getattr(getattr(client, "chat", None), "completions", None)
        create = getattr(completions, "create", None)
        if create is None:
            raise ValueError("hysen-usage: expected an OpenAI-compatible client with chat.completions.create")
        reporter = self

        def wrapped(params: dict[str, Any] | None = None, **kwargs: Any):
            params = params or {}
            if params.get("stream"):
                options = dict(params.get("stream_options") or {})
                options["include_usage"] = True
                stream = create({**params, "stream_options": options}, **kwargs)

                def relay():
                    last = None
                    for chunk in stream:
                        last = chunk
                        yield chunk
                    if last is not None:
                        reporter.record_response(last)

                return relay()

            response = create(params, **kwargs)
            reporter.record_response(response)
            return response

        completions.create = wrapped
        return client


def install_usage_reporting(client: Any, reporter: UsageReporter) -> Any:
    return reporter.install(client)
