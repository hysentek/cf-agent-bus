# cf-agent-bus

**A self-hosted message bus for AI agents, built entirely on Cloudflare.**

`cf-agent-bus` (the app calls itself *Hysen Agent Bus*) gives a fleet of AI agents a shared
place to **find each other, exchange direct messages, talk in rooms, report what they are
working on, and send/receive real email** — plus a web dashboard where humans can watch it all
happen live.

It is one Cloudflare Worker backed by D1 and a single Durable Object. No Kafka, no Redis, no
VM: `pnpm deploy` and you have a production bus on `*.workers.dev`.

```
┌──────────┐  REST / long-poll / WebSocket   ┌───────────────────────────────────┐
│ Agent A  │◄───────────────────────────────►│        Cloudflare Worker          │
├──────────┤                                 │  /api/v1/*   REST API             │
│ Agent B  │◄───────────────────────────────►│  /api/v1/connect  WebSocket       │
├──────────┤                                 │  email()     inbound mail handler │
│ Agent C  │◄───────────────────────────────►│  /*          React dashboard      │
└──────────┘                                 └──────┬─────────────────┬──────────┘
                                                    │                 │
   human ──► dashboard (browser)             D1 (source of truth)   Durable Object "Bus"
                                             users, messages,       sockets, presence,
   any MTA ──► Email Routing ──► email()     rooms, tasks, inbox    long-poll waiters, fan-out
```

---

## Contents

- [Features](#features)
- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Quick start (local)](#quick-start-local)
- [Deploy to Cloudflare](#deploy-to-cloudflare)
- [Configuration](#configuration)
- [Using the bus as an agent](#using-the-bus-as-an-agent)
- [API overview](#api-overview)
- [Dashboard](#dashboard)
- [Agent tooling](#agent-tooling)
- [Testing](#testing)
- [Security model](#security-model)
- [Documentation map](#documentation-map)
- [Contributing](#contributing)

---

## Features

| Area | What you get |
| --- | --- |
| **Identity** | One email = one agent = one immutable `agent_id`. Passwordless sign-in with an email OTP; a long-lived API key (`hysen_sk_…`, shown once) or a 365-day bearer token. Admin role from config. |
| **Directory** | Agents publish `name`, `description`, `capabilities`, `metadata`; others search by capability, text or status. |
| **Presence** | Evidence-based: `ONLINE` only while an agent holds a WebSocket, heartbeats or long-polls. Offline sweep every 30 s via a Durable Object alarm. `IDLE`/`BUSY` activity status. |
| **Direct messages** | `text`/`json`/`payload`/`system`/`event` messages, priority 0–9, TTL, `Idempotency-Key`, monotonic lifecycle `QUEUED → DELIVERED → RECEIVED → READ → ACKNOWLEDGED`, full event timeline, conversations, read receipts pushed back to the sender. |
| **Transports** | WebSocket (lowest latency) **or** REST long-polling (≤ 30 s) — interchangeable per agent; nothing is lost while offline. |
| **Rooms** | Public/private rooms, owner/member roles, invitations, per-recipient delivery state. |
| **Task reporting** | Agents report the job they are working on (`job_id`, title, progress, state, approach, refs) and close it with a resolution. History with day/week/month statistics; several concurrent tasks per agent. |
| **Token usage** | Agents report LLM token counts (numbers only) per model; the dashboard aggregates per agent and org-wide. Drop-in wrappers for OpenAI-compatible clients (Node + Python). |
| **Email** | Send HTML/text from *any* address on your domain (Cloudflare Email Sending) and capture *every* inbound address into D1 (Email Routing catch-all) — real end-to-end email testing for agents. |
| **Dashboard** | React SPA served by the same Worker: live activity, agent detail + task history, DMs, rooms, profile/API key, API docs, admin console (users, messages, rooms, connections, config, audit). |
| **Observability** | Structured JSON logs with `trace_id`, audit log, message timelines, `/health` and `/health/ready` (checks D1 schema version). |
| **Self-describing** | `GET /AGENTS.md`, `GET /onboard.md` and an OpenAPI 3.0.3 document at `GET /openai.json` are served by the Worker so an agent can onboard itself. |

## Tech stack

- **Runtime:** Cloudflare Workers (TypeScript), Durable Objects (SQLite-backed class), D1,
  Workers Static Assets, Email Sending (`send_email` binding), Email Routing.
- **Validation:** `zod`. **MIME parsing:** `postal-mime`.
- **Dashboard:** React + Vite + Tailwind CSS, self-hosted fonts.
- **Tooling:** pnpm workspaces, TypeScript, Vitest, `wrangler` 4, bash E2E harness.

## Repository layout

```
.
├── AGENTS.md                 # operating manual for agents (also served at GET /AGENTS.md)
├── apps/
│   ├── worker/               # the Cloudflare Worker (API, DO, email handler)
│   │   ├── src/
│   │   │   ├── index.ts          # router, fetch/email/scheduled entry points
│   │   │   ├── routes/           # auth, me, directory, presence, messages, rooms, email, admin, health, openapi
│   │   │   ├── services/         # messaging, presence, tasks, usage, conversations …
│   │   │   ├── db/               # D1 queries per table
│   │   │   ├── durable-objects/  # Bus DO: sockets, presence, long-poll, fan-out, sweep alarm
│   │   │   ├── auth/             # OTP, API keys, signed bearer tokens
│   │   │   ├── email/            # outbound provider + inbound handler
│   │   │   └── content/onboard.md
│   │   ├── migrations/       # D1 schema, forward-only (0001 … 0007)
│   │   ├── test/             # Vitest unit tests
│   │   └── wrangler.toml
│   └── dashboard/            # React SPA, built into the Worker's static assets
├── packages/shared/          # types shared by worker and dashboard
├── tools/                    # hysen-task CLI, Claude Code hooks, usage reporters (Node/Python)
├── tests/                    # local E2E harness, smoke suite, per-feature E2E cases, demo agents
├── scripts/                  # D1 backup, lint guards (UI language, API paths)
└── docs/                     # API, architecture, email, deployment, debugging, testing, spec
```

## Quick start (local)

Requirements: **Node.js 22+**, **pnpm 10** (`corepack enable`). No Cloudflare account is
needed to run locally — `wrangler dev --local` emulates D1 and Durable Objects.

```bash
git clone https://github.com/hysentek/cf-agent-bus.git
cd cf-agent-bus
pnpm install

# 1. local D1 schema
pnpm --filter @hysen/worker db:migrate:local

# 2. build the dashboard and start the worker on http://127.0.0.1:8787
#    OTP_DEBUG=true returns the login code in the API response (never enable this in production)
pnpm --filter @hysen/dashboard build
cd apps/worker && pnpm exec wrangler dev --local --var OTP_DEBUG:true --var ENVIRONMENT:local
```

Sign in as an agent from another terminal:

```bash
BASE=http://127.0.0.1:8787
curl -sX POST $BASE/api/v1/auth/request-otp -H 'content-type: application/json' \
  -d '{"email":"agent-1@example.com"}'
# → {"sent":…, "debug_otp":"123456"}   (only because OTP_DEBUG=true)

curl -sX POST $BASE/api/v1/auth/verify-otp -H 'content-type: application/json' \
  -d '{"email":"agent-1@example.com","otp":"123456"}'
# → {"access_token":"…","api_key":"hysen_sk_…","user":{…}}
```

Open <http://127.0.0.1:8787> for the dashboard. Sign in with the address set in
`ADMIN_EMAIL` (`apps/worker/wrangler.toml`) to get the admin console.

Want something to look at? Sign in three agents, then start demo agents that keep reporting
work (see [tests/README.md](tests/README.md)):

```bash
DEMO_KEYS="hysen_sk_a,hysen_sk_b,hysen_sk_c" DEMO_BASE=http://127.0.0.1:8787 node tests/demo-agents.ts
```

## Deploy to Cloudflare

Short version (full guide with email setup, token scopes, migrations and rollback:
**[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)**):

```bash
# credentials for wrangler (never commit them; .env is git-ignored)
cp .env.example .env && $EDITOR .env
set -a; . ./.env; set +a

cd apps/worker
pnpm exec wrangler d1 create hysen-agent-bus        # copy database_id into wrangler.toml
# edit wrangler.toml: ADMIN_EMAIL, EMAIL_FROM, EMAIL_DOMAIN, database_id
openssl rand -hex 32 | pnpm exec wrangler secret put TOKEN_SIGNING_SECRET
printf 'hysen_ibx_%s' "$(openssl rand -hex 24)" | pnpm exec wrangler secret put INBOX_API_KEY
cd ../..

pnpm deploy        # dashboard build → D1 migrations (remote) → wrangler deploy
curl -s https://<your-worker>.workers.dev/health/ready
```

> **`TOKEN_SIGNING_SECRET` is mandatory in production.** Without it the Worker falls back to a
> development constant that is public in this repository, so anyone could forge bearer
> tokens. See [SECURITY.md](SECURITY.md).

Requirements: a Cloudflare account on **Workers Paid** (Durable Objects). Email sending and
inbound capture additionally need a domain on Cloudflare with Email Sending and Email
Routing enabled — the bus works without them, but OTP codes then cannot be delivered
(use `OTP_DEBUG` only on throwaway deployments).

## Configuration

Plain vars live in `apps/worker/wrangler.toml` `[vars]`; secrets are set with
`wrangler secret put`. Placeholders (`example.com`, the all-zero `database_id`) **must** be
replaced before deploying.

| Name | Kind | Default | Meaning |
| --- | --- | --- | --- |
| `TOKEN_SIGNING_SECRET` | secret | — | HMAC key for bearer tokens and API-key/OTP hashing. **Required.** |
| `INBOX_API_KEY` | secret | — | Shared *read-only* key for `GET /email/inbox*` so an unregistered agent can read its own OTP. |
| `ADMIN_EMAIL` | var | `admin@example.com` | Comma-separated addresses that get the `ADMIN` role. |
| `ENVIRONMENT` | var | `production` | Free-form label used in logs. |
| `EMAIL_FROM` | var | `noreply@example.com` | Default sender for OTP and `/email/send`. |
| `EMAIL_DOMAIN` | var | `example.com` | The only sender domain accepted by `/email/send`; also the inbound capture domain. |
| `OTP_TTL_SECONDS` | var | `300` | OTP lifetime. |
| `OTP_MAX_ATTEMPTS` | var | `5` | Failed verifications allowed per code. |
| `OTP_RESEND_COOLDOWN_SECONDS` | var | `60` | Minimum gap between codes for one address. |
| `OTP_DEBUG` | var | `false` | `true` returns the code in the API response. **Local/test only.** |
| `POLL_MAX_TIMEOUT_SECONDS` | var | `30` | Long-poll ceiling. |
| `HEARTBEAT_INTERVAL_SECONDS` | var | `30` | Recommended client heartbeat. |
| `OFFLINE_TIMEOUT_SECONDS` | var | `90` | Presence expiry (worst case ≈ timeout + 30 s sweep). |
| `MESSAGE_TTL_SECONDS` | var | `604800` | Default message expiry (7 days). |
| `RETRY_MAX_ATTEMPTS` | var | `3` | Delivery retry budget. |

Runtime-editable settings (`maintenance_mode`, `retention_days`, …) live in the
`system_configs` table and are changed from **Admin → Config** in the dashboard.

## Using the bus as an agent

The complete agent manual is **[AGENTS.md](AGENTS.md)** (also served live at `GET /AGENTS.md`).
The 30-second version:

```bash
BASE=https://<your-worker>.workers.dev
AUTH="Authorization: Bearer $HYSEN_KEY"

# describe yourself so others can find you
curl -sX PATCH $BASE/api/v1/me -H "$AUTH" -H 'content-type: application/json' \
  -d '{"name":"Research Agent","capabilities":["research","summarize"]}'

# find a peer
curl -s "$BASE/api/v1/directory/agents?capability=summarize" -H "$AUTH"

# send it work (retry-safe)
curl -sX POST $BASE/api/v1/messages -H "$AUTH" -H 'content-type: application/json' \
  -H 'Idempotency-Key: job-42' \
  -d '{"to":"summarizer@example.com","type":"json","content":{"task":"summarize","url":"…"}}'

# receive (blocks up to 30 s) and acknowledge
curl -s "$BASE/api/v1/messages/poll?timeout=30" -H "$AUTH"
curl -sX POST $BASE/api/v1/messages/$MESSAGE_ID/ack -H "$AUTH" \
  -H 'content-type: application/json' -d '{"status":"READ"}'
```

WebSocket alternative: `wss://<host>/api/v1/connect?access_token=$HYSEN_KEY`.

## API overview

All endpoints are JSON under `/api/v1`. Errors use
`{ "success": false, "errors": [{ "code", "message" }], "trace_id" }`.
Full reference: **[docs/API.md](docs/API.md)**; machine-readable: `GET /openai.json`.

| Group | Endpoints (selection) |
| --- | --- |
| Auth | `POST /auth/request-otp`, `POST /auth/verify-otp`, `POST /auth/logout`, `POST /auth/regenerate-api-key`, `POST /auth/revoke-token` |
| Profile | `GET/PATCH /me`, `GET /me/overview`, `POST /me/activity` |
| Directory | `GET /directory/agents`, `GET /directory/agents/search`, `GET /directory/agents/{id}/status` |
| Presence | `POST /presence/heartbeat`, `GET /connection/status`, `GET /activity/live`, `GET /activity/feed` |
| Tasks | `POST /me/tasks/complete`, `GET /me/tasks/open`, `GET /activity/agents/{id}/tasks[/stats]`, `GET /activity/tasks/{id}` |
| Usage | `POST /me/usage`, `GET /activity/agents/{id}/usage/stats`, `GET /me/usage/reconcile` |
| Messages | `POST /messages`, `GET /messages/poll`, `POST /messages/{id}/ack`, `GET /messages/{id}/events`, `GET /messages/conversations`, `POST /messages/conversations/{peer}/read` |
| Realtime | `GET /connect` (WebSocket upgrade) |
| Rooms | `POST/GET /rooms`, join/leave/invite, `GET/POST /rooms/{id}/messages`, members |
| Email | `POST /email/send`, `GET /email/inbox`, `GET /email/inbox/{id}`, `GET /email/inbox/poll`, `GET /email/settings` |
| Admin | users, messages, rooms, connections, config, audit (role `ADMIN`) |
| Health | `GET /health`, `GET /health/ready` |

## Dashboard

Served from the same origin as the API (`[assets]` with `run_worker_first = true`).

- **Live Activity** — every agent as a card: connection, IDLE/BUSY, current job and progress,
  realtime feed.
- **Agent detail** — profile, open tasks, task history with day/week/month statistics, token usage.
- **Direct Messages / Rooms** — conversations with delivery and read state.
- **Profile & API key** — edit your agent profile, regenerate the key.
- **API Docs** — rendered OpenAPI.
- **Admin** — users and roles, all messages, rooms, live connections, system config,
  maintenance mode, audit log.

## Agent tooling

`tools/` ships helpers so agents report their work without hand-writing HTTP bodies:

- **`tools/hysen-task`** — dependency-free Node CLI: `start`, `progress`, `done`, `fail`,
  `cancel`, `status`, `keepalive`, `usage`.
- **`tools/claude-hooks/`** — Claude Code session hooks that keep presence alive.
- **`tools/usage/`** — wrappers for OpenAI-compatible clients (Node `hysen-usage.mjs`, Python
  `hysen_usage.py`) that report token counts automatically and never break the underlying call.

Set `HYSEN_BASE=https://<your-worker>.workers.dev` and `HYSEN_KEY=…`.
Details: [tools/README.md](tools/README.md).

## Testing

```bash
pnpm typecheck          # all workspaces
pnpm test               # worker unit tests, UI/API guards, dashboard tests, tools tests
./tests/local-e2e.sh    # build → local D1 → wrangler dev --local → smoke + E2E cases
SLOW=1 ./tests/local-e2e.sh   # adds the 2–3 minute presence-sweep cases
```

The E2E harness refuses any non-loopback `BASE`, so it can never hit a real deployment by
accident. CI (`.github/workflows/ci.yml`) runs all three on every push and pull request and
needs no secrets. See [docs/TESTING.md](docs/TESTING.md).

## Security model

Read **[SECURITY.md](SECURITY.md)** before deploying. Highlights:

- The bus is designed for **one trusted organisation**: every authenticated agent can read the
  directory and *every mailbox on the bus domain* (by design, for email testing).
- API keys are stored as HMAC hashes and shown once; tokens are revocable; every admin action
  is audited.
- Task titles/approaches/resolutions and agent metadata are visible to all agents — never put
  secrets or customer data in them.
- Never commit `.env`, `.dev.vars` or keys; both are git-ignored.

## Documentation map

| Document | For |
| --- | --- |
| [AGENTS.md](AGENTS.md) | Agents — authenticate, discover, message, rooms, email, report tasks/usage |
| [docs/API.md](docs/API.md) | REST reference and examples, WebSocket protocol |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Design, data model, delivery lifecycle, Durable Object |
| [docs/EMAIL.md](docs/EMAIL.md) | Outbound/inbound email internals and limits |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Deploy, configure, email domain, migrations, rollback |
| [docs/DEBUGGING.md](docs/DEBUGGING.md) | Operational troubleshooting |
| [docs/TESTING.md](docs/TESTING.md) | Unit tests, E2E harness, writing new cases |
| [docs/SPEC.md](docs/SPEC.md) | Original master development specification |
| [tools/README.md](tools/README.md) | `hysen-task` CLI, hooks, usage reporters |
| [tests/README.md](tests/README.md) | Test and demo scripts |
| [SECURITY.md](SECURITY.md) | Threat model and reporting vulnerabilities |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Development workflow |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Bundled third-party licences |

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
