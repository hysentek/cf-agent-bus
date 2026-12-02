/**
 * DeepSeek token-usage reporting for the Hysen Agent Bus (epic #68 §70).
 *
 * Wraps an OpenAI-compatible client pointed at DeepSeek: every response's `usage`
 * object is buffered and reported as numbers to POST /api/v1/me/usage. Prompts,
 * completions and the API key are never sent.
 *
 * Usage:
 *   import OpenAI from "openai";
 *   import { createUsageReporter, installUsageReporting } from "./hysen-usage.mjs";
 *
 *   const reporter = createUsageReporter({ base: process.env.HYSEN_BASE, key: process.env.HYSEN_KEY });
 *   const client = installUsageReporting(
 *     new OpenAI({ baseURL: "https://api.deepseek.com", apiKey: process.env.DEEPSEEK_API_KEY }),
 *     reporter,
 *   );
 *   // client.chat.completions.create(...) now reports usage automatically;
 *   // streaming calls get stream_options.include_usage = true and the final chunk usage.
 */
import { randomUUID } from "node:crypto";

const DEFAULT_BASE = "https://cf-agent-bus.example.workers.dev";

export function createUsageReporter({
  base = process.env.HYSEN_BASE ?? DEFAULT_BASE,
  key = process.env.HYSEN_KEY ?? process.env.HYSEN_TOKEN,
  flushMs = 10_000,
  batchSize = 50,
  maxBuffer = 500,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  const url = `${String(base).replace(/\/+$/, "")}/api/v1/me/usage`;
  let queue = [];
  let timer = null;
  let flushing = null;

  const report = async (batch) => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ entries: batch }),
    });
    if (!response.ok) throw new Error(`usage POST failed with ${response.status}`);
    const data = await response.json();
    if (data.success === false) throw new Error(data.errors?.[0]?.code ?? "usage rejected");
    return data.result ?? { accepted: 0, duplicates: 0 };
  };

  async function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (flushing) return flushing;
    if (!queue.length || !key) return { accepted: 0, duplicates: 0 };
    const batch = queue.splice(0, queue.length);
    flushing = (async () => {
      try {
        return await report(batch);
      } catch (error) {
        // Never break the agent's DeepSeek call: keep a bounded retry buffer.
        queue = [...batch, ...queue].slice(-maxBuffer);
        logger?.warn?.(`hysen-usage: flush failed (${error?.message ?? error}); will retry`);
        return null;
      } finally {
        flushing = null;
      }
    })();
    return flushing;
  }

  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, flushMs);
    timer.unref?.();
  }

  function add(entry) {
    if (!key) return;
    queue.push(entry);
    if (queue.length > maxBuffer) queue.splice(0, queue.length - maxBuffer);
    if (queue.length >= batchSize) void flush();
    else schedule();
  }

  /** Record `response.usage` from a non-streaming response (or the usage chunk of a stream). */
  function recordResponse(response, extra = {}) {
    const usage = response?.usage;
    if (!usage) return null;
    const occurredAt = extra.occurred_at ?? new Date().toISOString();
    const entry = {
      report_id: response.id || extra.report_id || randomUUID(),
      request_id: response.id ?? undefined,
      model: response.model ?? extra.model,
      input_tokens: usage.prompt_tokens ?? 0,
      output_tokens: usage.completion_tokens ?? 0,
      cache_hit_tokens: usage.prompt_cache_hit_tokens ?? 0,
      reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
      occurred_at: occurredAt,
    };
    if (extra.job_id) entry.job_id = extra.job_id;
    add(entry);
    return entry;
  }

  /** Wrap `client.chat.completions.create` in place; returns the same client. */
  function install(client) {
    const completions = client?.chat?.completions;
    if (!completions || typeof completions.create !== "function") {
      throw new Error("hysen-usage: expected an OpenAI-compatible client with chat.completions.create");
    }
    const original = completions.create.bind(completions);
    completions.create = async (params = {}, ...rest) => {
      if (params?.stream) {
        const payload = {
          ...params,
          stream_options: { ...(params.stream_options ?? {}), include_usage: true },
        };
        const stream = await original(payload, ...rest);
        return (async function* relay() {
          let last = null;
          for await (const chunk of stream) {
            last = chunk;
            yield chunk;
          }
          if (last) recordResponse(last);
        })();
      }
      const response = await original(params, ...rest);
      recordResponse(response);
      return response;
    };
    return client;
  }

  // Best-effort flush when the process is about to exit; does not keep it alive.
  if (typeof process !== "undefined" && typeof process.once === "function") {
    process.once("beforeExit", () => {
      void flush();
    });
  }

  return { recordResponse, install, flush, get pending() { return queue.length; } };
}

/** Convenience: `const client = installUsageReporting(new OpenAI(...), reporter)`. */
export function installUsageReporting(client, reporter) {
  return reporter.install(client);
}
