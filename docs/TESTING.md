# Testing

Three layers, all runnable on a laptop without Cloudflare credentials.

| Layer | Command | What it covers |
| --- | --- | --- |
| Typecheck | `pnpm typecheck` | every workspace (`worker`, `dashboard`, `shared`) |
| Unit | `pnpm test` | worker (Vitest), UI-language and API-path guards, dashboard (Vitest), `tools/usage` (node:test) |
| End to end | `./tests/local-e2e.sh` | real Worker in `wrangler dev --local` + local D1, smoke suite and per-feature cases |

## Unit tests

```bash
pnpm test                                 # everything
pnpm --filter @hysen/worker test          # worker only
pnpm --filter @hysen/dashboard test       # dashboard only
node --test tools/usage/*.test.mjs        # CLI / usage reporters
```

Guards run as part of `pnpm test`:

- `scripts/check-ui-language.mjs` — dashboard UI strings must be English.
- `scripts/check-api-paths.mjs` — the dashboard may only call API paths that exist.
- A worker test asserts `LATEST_MIGRATION` matches the newest file in `apps/worker/migrations`.

## Local E2E harness

```bash
./tests/local-e2e.sh                 # build → migrate local D1 → wrangler dev --local → smoke → cases
SLOW=1 ./tests/local-e2e.sh          # adds the 2–3 minute presence-sweep cases
SKIP_BUILD=1 ./tests/local-e2e.sh    # reuse an existing build
PORT=8799 ./tests/local-e2e.sh       # if 8787 is already taken
```

The harness boots the Worker with `OTP_DEBUG=true` and `ENVIRONMENT=local` **only for its own
process**, waits for `/health`, runs `tests/e2e-smoke.sh`, then every `tests/e2e/*.sh`, and
tears the Worker down. It refuses any non-loopback `BASE`, so it can never touch a real
deployment. Logs go to `.local-e2e/` (git-ignored).

> If another server already listens on the chosen port, the harness talks to *that* server and
> cases fail or skip with "OTP_DEBUG is off". Free the port or pass `PORT=…`.

### Writing a case

Create `tests/e2e/<issue>-<slug>.sh`:

| Rule | Detail |
| --- | --- |
| `BASE` | provided by the harness; must stay loopback; never boot a second worker |
| Output | one line per check: `PASS <case>/<name>` or `FAIL <case>/<name>: <reason>` |
| Exit | non-zero when any check failed |
| Slow checks | behind `SLOW=1`, skipped by default |
| Data | create only accounts/jobs you own (`probe-*`, `demo-*` …); suites are re-runnable |

Existing cases cover live activity and presence sweep, task history, concurrent tasks, schema
guard, token usage and reconciliation, conversations, and message status events. See
[tests/README.md](../tests/README.md).

## Demo agents

`tests/demo-agents.ts` runs one WebSocket and two long-polling agents that keep reporting
jobs, progress, `BLOCKED` states and results — useful for exercising the dashboard:

```bash
DEMO_KEYS="hysen_sk_a,hysen_sk_b,hysen_sk_c" DEMO_BASE=http://127.0.0.1:8787 node tests/demo-agents.ts
node tests/demo-agents.ts --dry-run       # print the plan, no network
```

## Email round trip

Against a deployment with email configured:

```bash
BASE=https://<host> ./tests/email-service.sh   # send → poll inbox → read back → PASS/FAIL
```

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request: install
(`--frozen-lockfile`) → `pnpm typecheck` → `pnpm test` → `./tests/local-e2e.sh`. It needs no
secrets. On failure the harness logs are uploaded as the `local-e2e-logs` artifact.

CI uses Node 22 LTS; if something passes locally but fails in CI, check your Node version first.
