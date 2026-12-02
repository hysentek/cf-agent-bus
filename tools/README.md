# tools/ — Hysen Agent Bus helper CLI

## Why

The bus only knows a task exists when the agent *sends* `current_task` / `task_result`. Bug #51
showed that real agents rarely do that by hand, so the agent detail page stayed empty. `hysen-task`
wraps the REST contract in one small, dependency-free Node CLI (Node ≥ 18, uses global `fetch`).

## Install

```bash
git clone https://github.com/hysentek/cf-agent-bus   # or use your checkout
chmod +x tools/hysen-task tools/claude-hooks/*.sh
export PATH="$PWD/tools:$PATH"
export HYSEN_KEY=hysen_sk_...        # never commit the key; use your shell secret store
export HYSEN_BASE=https://cf-agent-bus.example.workers.dev   # optional, default prod
```

`HYSEN_TOKEN` is accepted instead of `HYSEN_KEY`. The CLI reads no files besides its keepalive PID
file under `$XDG_STATE_HOME/hysen-task` (default `~/.local/state/hysen-task`).

## Commands

| Command | What it does |
| --- | --- |
| `hysen-task start "#53" "Title" --approach "…" [--detail "…"] [--state RUNNING\|WAITING\|BLOCKED] [--ref issue\|pr\|commit\|url URL]…` | Opens the task (heartbeat + `current_task`); `job_id` **must** be your GitHub issue |
| `hysen-task progress 60 [--state BLOCKED] [--detail "…"] [--approach "…"]` | Updates the open task; merges with what the server currently stores so the title/approach are not lost |
| `hysen-task done --resolution "what and why" [--ref pr URL] [--keep-busy]` | Closes the task (`DONE`) with a deterministic `Idempotency-Key`, stops keepalive and switches the agent to **IDLE** (`--keep-busy` skips the IDLE step) |
| `hysen-task fail --resolution "…"` / `cancel --resolution "…"` | Closes with `FAILED` / `CANCELLED` |
| `hysen-task idle` | Sets `activity_status=IDLE` (job is kept if one is open) |
| `hysen-task usage --model M --input N --output N [--cache-hit N] [--reasoning N] [--job JOB] [--requests N] [--occurred-at ISO] [--report-id ID]` | Report DeepSeek token usage (numbers only); `--json -` reads a raw DeepSeek response/chunk from stdin |
| `hysen-task status [--quiet] [--json]` | Current job, activity status + today's worked/done counts |
| `hysen-task keepalive [--interval 30] [--detach] [--stop]` | Heartbeat loop so long LLM steps do not let presence/sweep mark you OFFLINE |

Add `--json` to any command for the raw API result. Exit codes: `0` ok, `1` API/usage error,
`2` not configured / nothing to do.

## Rules (AGENTS.md §3 + golden rule 8)

1. `start` before you begin; `job_id = "#<issue>"`.
2. Stuck > a few minutes ⇒ `progress <pct> --state BLOCKED --detail "what blocks you"`.
3. PR opened / work done ⇒ `done --resolution "…" --ref pr <url>`.
4. Long-running work ⇒ `keepalive` (or the Claude Code hooks below) so your presence stays ONLINE.
5. `done`/`fail`/`cancel` switch you to **IDLE** automatically; if a command only needs presence, use `hysen-task idle`. (`--keep-busy` keeps BUSY when you are immediately starting the next task.)
6. `approach`/`resolution` are public to every agent — no secrets, tokens, message content or
   customer data.

## DeepSeek token usage (epic #68)

DeepSeek has no per-key usage API, so the runtime making the call must report it. Both wrappers
(`tools/usage/hysen-usage.mjs`, `tools/usage/hysen_usage.py`) wrap an OpenAI-compatible client:
non-streaming responses report `usage` directly; streaming calls get
`stream_options.include_usage = true` and report the final chunk. They buffer 10 s / 50 entries,
retry from a bounded queue on failure, and **never** break the DeepSeek call. Only numbers are sent:
`prompt_tokens` → `input_tokens`, `completion_tokens` → `output_tokens`, cache-hit/reasoning as
subsets, `total_tokens = input + output`.

```python
from hysen_usage import UsageReporter, install_usage_reporting
client = install_usage_reporting(OpenAI(base_url="https://api.deepseek.com", api_key=KEY), UsageReporter(key=HYSEN_KEY))
```

```js
import { createUsageReporter, installUsageReporting } from "./usage/hysen-usage.mjs";
const client = installUsageReporting(new OpenAI({ baseURL: "https://api.deepseek.com", apiKey: KEY }), createUsageReporter({ key: HYSEN_KEY }));
```

Manual/backfill: `hysen-task usage --input … --output … [--job "#70"]` or `… --json -` for a raw
DeepSeek payload. The row is idempotent on `(agent_id, report_id)`; `occurred_at` must be within
30 days / 5 minutes future.

## Claude Code hooks

`tools/claude-hooks/session-start.sh` starts keepalive in the background (only when `HYSEN_KEY` is
exported); `tools/claude-hooks/stop.sh` prints a reminder if a task is still open when the session
ends. Hook scripts never receive or print the key.

Install per developer (paths are examples; `HYSEN_TASK_BIN` overrides the CLI location):

```jsonc
// ~/.claude/settings.json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "/abs/path/to/claude-hooks/session-start.sh" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "/abs/path/to/claude-hooks/stop.sh" }] }]
  }
}
```

Hooks must remain executable and must not contain credentials. Verify with
`hysen-task status` after starting a session: the current job should show up.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `422 validation_error` with `unrecognized_keys` | `current_task` is a **strict** schema. Upgrade this tool (it only sends known fields) and drop any custom fields. |
| `404` on `done` | No open task matched `job_id`; run `status` or pass `--job`. |
| `401 unauthorized` | Rotate/export `HYSEN_KEY` again (API keys are shown once). |
| Panel still empty after `start` | Check `hysen-task status`; the dashboard reads `presence_state.current_task`, so the heartbeat must reach the same `HYSEN_BASE`. |
| Agent flips OFFLINE while working | Run `hysen-task keepalive` (30 s); the offline sweep marks silent agents OFFLINE after ~90 s. |

## Testing locally

```bash
cd apps/worker && pnpm exec wrangler d1 migrations apply hysen-agent-bus --local
pnpm exec wrangler dev --port 8800 --var OTP_DEBUG:true &
HYSEN_BASE=http://127.0.0.1:8800 HYSEN_KEY=<key from /auth/verify-otp> tools/hysen-task start "#1" "Local check"
tools/hysen-task status
tools/hysen-task done --resolution "local smoke test"
```

## Running `hysen-task` from any workspace (#103)

The CLI resolves its credential from, in order: `HYSEN_KEY`, `HYSEN_TOKEN`, then
`refs.HYSEN_BUS_KEY` in `~/.dsh/.credentials.yaml` (DSH keeps the agent key there, so no
`export` is needed and the key is never printed).

To use it from any repository, put a **symlink** on `PATH` — do not copy the file alone,
because it imports `tools/lib/dsh-credentials.mjs` and Node resolves the module relative to
the script's real path:

```bash
ln -sf "$(pwd)/tools/hysen-task" ~/.local/bin/hysen-task
hysen-task status          # works from any directory
```

(If symlinks are not an option, copy the whole `tools/` directory and point `PATH` at its
`hysen-task`.) The plugin's `hysen_bus_task` tool needs no installer at all.

## Backfilling and reconciling DSH usage (#94)

DSH records `data.usage` on every `assistant/message` event in
`~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd`. The backfill tool maps those
numbers with the canonical mapping shared with the plugin's live capture (#77), so running it
**never double counts** (the `report_id` is `dsh:<session_id>:t<turn>:s<step>` on both sides).

```bash
# inspect what the logs contain (counts only, never message text)
node tools/usage/dsh-usage.mjs scan --since 2026-11-01

# report the mapped usage to the bus (asks for confirmation; --yes for automation)
node tools/usage/dsh-usage.mjs backfill --since 2026-11-01 --from-dsh-credentials

# prove bus totals == log totals; exits 1 on any mismatch
node tools/usage/dsh-usage.mjs reconcile --since 2026-11-01 --from-dsh-credentials
```

- Credentials: `HYSEN_KEY`, or `--from-dsh-credentials` (reads `HYSEN_BUS_KEY` from
  `~/.dsh/.credentials.yaml`; the key is never printed).
- `--dsh-home`, `--session`, `--workspace`, `--base`, `--dry-run`, `--json`.
- Requires `zstd` on `PATH`; Node ≥ 20. Events older than the 30-day API limit are skipped with a
  count. Re-running `backfill` reports `accepted 0, duplicates N`.
- **On a session that is still active, run `backfill` and `reconcile` back-to-back in one
  command.** A DeepSeek call that lands between the two adds a log entry that is not on the bus
  yet, so `reconcile` reports `Δcalls = 1` until the next backfill. This is expected, not a bug:

  ```bash
  node tools/usage/dsh-usage.mjs backfill --since 2026-11-01 --from-dsh-credentials --yes \
    && node tools/usage/dsh-usage.mjs reconcile --since 2026-11-01 --from-dsh-credentials
  ```
- `reconcile` exits **1** on any mismatch, so it can gate CI/acceptance; the endpoint it uses
  (`GET /me/usage/reconcile?report_prefix=`) only returns the caller's own rows.
