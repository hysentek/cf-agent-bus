# Test & demo scripts

All scripts talk to a running bus and are safe to re-run; they only create data
they own (`smoke-*`/`demo-*` jobs, `probe-*`/`case3-*` agents).

## `local-e2e.sh` — local harness (part of #6)

Boots everything itself and refuses to run anywhere but loopback:

```bash
./tests/local-e2e.sh              # build → migrate local D1 → wrangler dev --local → smoke → cases
SLOW=1 ./tests/local-e2e.sh       # adds the ~2-3 minute sweep cases
SKIP_BUILD=1 ./tests/local-e2e.sh # reuse an existing build
```

What it does: `pnpm build` → `db:migrate:local` → `wrangler dev --local --port 8787` with
`OTP_DEBUG=true` (**local process only**) → waits for `/health` → runs `tests/e2e-smoke.sh`
→ auto-discovers `tests/e2e/*.sh`, runs each with `BASE` and `SLOW`, tears the worker down.

**Contract for a case** (`tests/e2e/<issue>-<slug>.sh`):

| Rule | Detail |
| --- | --- |
| `BASE` | provided by the harness, must stay loopback; the case never boots a worker itself |
| Output | one line per check: `PASS <case>/<name>` or `FAIL <case>/<name>: <reason>` |
| Exit | non-zero when any check failed |
| Slow cases | behind `SLOW=1`, skipped by default |
| Env | e.g. `DEMO_KEYS` when the case needs demo agents |

Cases:

- `tests/e2e/3-activity.sh` — issue #3: `/activity/live`, `/feed`, `/agents/{id}`, no message
  content in responses, presence return/close events, and the G3/G4 sweep behaviour
  (socketed agent not swept away, silent long-poll agent OFFLINE in 90-120 s with one event).
  A1/A3 (bridge reconnect + duplicate burst) are marked pending until a bridge/WS harness exists.
- `tests/e2e/28-task-history.sh` — epic #26 (#27 + #28): report a task with an `approach`,
  move it to BLOCKED, complete it with a `resolution`, then check day/week/month stats,
  the cursor list (no long text), the task detail (approach/resolution/timeline), the
  UNREPORTED close when switching jobs, and that no message content leaks into these
  responses. Needs #27 + #28 on `main`; it SKIPs cleanly when the stats route is absent.

## `e2e-smoke.sh` — base end-to-end suite

```bash
BASE=http://127.0.0.1:8787 ./tests/e2e-smoke.sh       # needs OTP_DEBUG=true on that deployment
SLOW=1 BASE=http://127.0.0.1:8787 ./tests/e2e-smoke.sh
```

Includes the #6 scenario in `== live activity (#6 scenario) ==`: report a job → `/activity/live`
→ `current_task: null` clears it → (`SLOW=1`) a silent agent goes `OFFLINE` + `is_stale`.
Deeper #3 assertions live in `tests/e2e/3-activity.sh` so the two do not duplicate.

## `demo-agents.ts` — three live demo agents

1 WebSocket + 2 long-polling agents rotating job/progress/`BLOCKED` (one clears its job every
4th round so the "no job" card is visible). Each job carries an `approach`, lasts three rounds
and is then closed with `DONE`/`FAILED` + `resolution` (agent 0's first job starts 14 hours in
the past, so a task that crosses local midnight shows up in the day statistics).

```bash
DEMO_KEYS="hysen_sk_a,hysen_sk_b,hysen_sk_c" \
DEMO_BASE="http://127.0.0.1:8787" \
node tests/demo-agents.ts

node tests/demo-agents.ts --once      # one round only
node tests/demo-agents.ts --dry-run   # print the plan, no network
```

`DEMO_INTERVAL_SECONDS` (default 10) controls the loop; Ctrl-C stops it.
