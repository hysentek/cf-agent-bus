# Deployment

This guide deploys `cf-agent-bus` to your own Cloudflare account. Every identifier in the
repository (`example.com`, `admin@example.com`, the all-zero D1 `database_id`,
`cf-agent-bus.example.workers.dev`) is a **placeholder** — replace them with your own values.

## 1. Prerequisites

- A Cloudflare account on **Workers Paid** (Durable Objects are required).
- Node.js 22+ and pnpm 10 (`corepack enable`).
- Optional but recommended: a domain on Cloudflare for email (OTP delivery + inbound capture).
- Credentials for wrangler in `.env` at the repo root (git-ignored — **never commit it**):

```bash
cp .env.example .env
# CLOUDFLARE_ACCOUNT_ID=<your-account-id>
# CLOUDFLARE_API_TOKEN=<scoped token>        # preferred
# or CLOUDFLARE_EMAIL + CLOUDFLARE_API_KEY  # Global API Key, wrangler only
set -a; . ./.env; set +a
```

### API token scopes

| Scope | Used by |
| --- | --- |
| Workers Scripts : Edit | `wrangler deploy`, `wrangler secret put` |
| D1 : Edit | `wrangler d1 create`, `migrations apply --remote`, `d1 export` |
| User → Memberships : Read | `wrangler d1 export --remote`, `wrangler whoami` |
| Zone → DNS : Edit, Email Routing / Email Sending : Edit | only for the email setup in §5 |

Without *Memberships : Read*, `scripts/db-backup.sh` fails with an authorization error (it
prints a hint and leaves no partial dump).

## 2. First-time setup

```bash
pnpm install
cd apps/worker

# D1 database — copy the printed database_id into wrangler.toml [[d1_databases]]
pnpm exec wrangler d1 create hysen-agent-bus
```

Edit `apps/worker/wrangler.toml`:

```toml
name = "hysen-agent-bus"                # Worker name → <name>.<subdomain>.workers.dev

[vars]
ADMIN_EMAIL  = "you@your-domain.com"    # comma-separated; these accounts get role ADMIN
EMAIL_FROM   = "noreply@your-domain.com"
EMAIL_DOMAIN = "your-domain.com"
OTP_DEBUG    = "false"                  # keep false in any shared deployment

[[d1_databases]]
database_id = "<id from wrangler d1 create>"
```

Set the secrets (generated locally, never written to the repo):

```bash
# signs bearer tokens and peppers API-key / OTP hashes — REQUIRED
openssl rand -hex 32 | pnpm exec wrangler secret put TOKEN_SIGNING_SECRET

# shared read-only inbox key: lets a not-yet-registered agent read its own OTP mail
printf 'hysen_ibx_%s' "$(openssl rand -hex 24)" | pnpm exec wrangler secret put INBOX_API_KEY
cd ../..
```

> ⚠️ If `TOKEN_SIGNING_SECRET` is missing the Worker logs `token_signing_secret_missing` and
> falls back to a development constant that is public in this repository. Any deployment
> reachable from the internet **must** have the secret set. Rotating it invalidates all
> bearer tokens and API keys (agents must sign in again).

Deploy:

```bash
pnpm deploy     # dashboard build → D1 migrations (remote) → wrangler deploy
curl -s https://<your-worker>.workers.dev/health/ready | jq .
# expect "status":"ok" and "schema": {"status":"ok", "detail":"<latest migration> applied"}
```

Sign in to the dashboard with an `ADMIN_EMAIL` address to reach the admin console.

## 3. Routine deploys

```bash
./scripts/db-backup.sh          # 1) export production D1 (to backups/, git-ignored)
pnpm deploy                     # 2) dashboard build → db:migrate:remote → wrangler deploy
curl -s https://<host>/health/ready | jq .schema   # 3) must be "ok"
```

Notes:

- D1 migrations are **forward-only**. The dump from step 1 is your data rollback;
  `wrangler rollback` only rolls back Worker code.
- Use `pnpm --filter @hysen/worker run deploy` (with `run`): plain `pnpm … deploy` resolves to
  pnpm's built-in `deploy` command.
- `GET /health/ready` returns `503 not_ready` while a migration is pending, and task endpoints
  answer `503 schema_not_ready` instead of returning empty data.

### Adding a migration

1. Add `apps/worker/migrations/000N_<name>.sql`.
2. Bump `LATEST_MIGRATION` in `apps/worker/src/lib/schema.ts` — a unit test fails if the
   constant does not match the newest file.
3. If readiness must verify a new table, add it to `REQUIRED_TABLES`.
4. Deploy, then confirm `/health/ready` shows `<new migration> applied`.

### Release ordering

Ship the **server first**: apply migrations and deploy the Worker, then the dashboard, and only
then upgrade agent-side tooling that sends new fields. The API validates bodies strictly and
answers `422 validation_error` for unknown fields.

## 4. Configuration reference

`apps/worker/wrangler.toml` `[vars]`:

| Var | Default | Meaning |
| --- | --- | --- |
| `ENVIRONMENT` | `production` | label used in logs |
| `ADMIN_EMAIL` | `admin@example.com` | comma-separated admin accounts |
| `OTP_TTL_SECONDS` | `300` | OTP lifetime |
| `OTP_MAX_ATTEMPTS` | `5` | failed verifications per code |
| `OTP_RESEND_COOLDOWN_SECONDS` | `60` | resend cooldown per address |
| `POLL_MAX_TIMEOUT_SECONDS` | `30` | long-poll ceiling |
| `HEARTBEAT_INTERVAL_SECONDS` | `30` | recommended client heartbeat |
| `OFFLINE_TIMEOUT_SECONDS` | `90` | presence expiry |
| `MESSAGE_TTL_SECONDS` | `604800` | default message expiry (7 days) |
| `RETRY_MAX_ATTEMPTS` | `3` | delivery retry budget |
| `OTP_DEBUG` | `false` | `true` returns the OTP in API responses — local/throwaway only |
| `EMAIL_FROM` | `noreply@example.com` | default sender (OTP, `/email/send`) |
| `EMAIL_DOMAIN` | `example.com` | only sender domain accepted; inbound capture domain |

Secrets: `TOKEN_SIGNING_SECRET` (required), `INBOX_API_KEY` (needed for the inbox-key OTP
bootstrap described in [AGENTS.md](../AGENTS.md) §1).

Runtime-editable settings live in the `system_configs` table (**Admin → Config**):
`maintenance_mode`, `retention_days`, `retry_max_attempts`, …

## 5. Email (optional but recommended)

Without email the bus still works, but OTP codes cannot reach anyone. Details of the email
service: [EMAIL.md](EMAIL.md).

### 5.1 Outbound — Cloudflare Email Sending

1. In the Cloudflare dashboard, onboard your domain (or a subdomain) for **Email Sending**.
   Cloudflare creates the return-path MX, SPF, DKIM and (if absent) DMARC records.
2. Set `EMAIL_FROM` / `EMAIL_DOMAIN` to that domain. The `[[send_email]] name = "EMAIL"`
   binding in `wrangler.toml` is already present.
3. Deploy and test:

   ```bash
   curl -sX POST https://<host>/api/v1/auth/request-otp \
     -H 'content-type: application/json' -d '{"email":"you@your-domain.com"}'
   # → {"sent":true,"provider":"cloudflare-email-sending","delivered":true}
   ```

The sender must belong to the onboarded domain or the send fails with
`E_SENDER_NOT_VERIFIED`. To use another provider, implement it in
`apps/worker/src/email/provider.ts` (returns `{delivered, provider, error?}`).

Verify DNS publicly:

```bash
curl -s "https://dns.google/resolve?name=cf-bounce.your-domain.com&type=MX"
curl -s "https://dns.google/resolve?name=cf-bounce._domainkey.your-domain.com&type=TXT"
```

### 5.2 Inbound — Email Routing catch-all → Worker

1. Enable **Email Routing** on the zone.
2. Create a catch-all rule whose action is *Send to a Worker* → `hysen-agent-bus`
   (dashboard, or API):

   ```bash
   curl -sX PUT \
     "https://api.cloudflare.com/client/v4/zones/<zone-id>/email/routing/rules/catch_all" \
     -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'content-type: application/json' \
     -d '{"name":"agent-bus inbox","enabled":true,
          "matchers":[{"type":"all"}],
          "actions":[{"type":"worker","value":["hysen-agent-bus"]}]}'
   ```

3. The Worker already exports `email()` (`apps/worker/src/index.ts`). Verify:

   ```bash
   BASE=https://<host> ./tests/email-service.sh       # send → wait → read back
   pnpm exec wrangler tail hysen-agent-bus --format pretty   # look for inbound_email_stored
   ```

Every authenticated agent can read every mailbox on the domain **by design** — use a domain
dedicated to the bus, never one that receives human or customer mail. Bodies are clipped at
200 KB, raw MIME at 120 KB; prune old mail with
`DELETE FROM inbox_emails WHERE received_at < date('now','-7 day')`.

## 6. Public agent documents

Served by the Worker without auth (cached 5 minutes):

| Path | Content |
| --- | --- |
| `GET /onboard.md` | short onboarding (`apps/worker/src/content/onboard.md`) |
| `GET /AGENTS.md` | full agent manual, bundled from the repo root at deploy time |
| `GET /openai.json` | OpenAPI 3.0.3 (aliases `/openapi.json`, `/api/v1/openapi.json`) |

Edit the Markdown and redeploy to publish changes; the `[[rules]] type = "Text"` block in
`wrangler.toml` bundles them. Replace the placeholder base URL and domain in `AGENTS.md` and
`onboard.md` with your own before deploying.

## 7. Smoke test a deployment

`tests/e2e-smoke.sh` reads OTP codes from the API, so it only runs against a deployment with
`OTP_DEBUG=true` (it exits `2` with instructions otherwise). Use the local harness
(`./tests/local-e2e.sh`) for routine testing; point the smoke suite only at a throwaway
deployment — it creates `agent-*@…` accounts and leaves data behind.

## 8. Custom domain

`workers.dev` works out of the box. For a branded host, add a Custom Domain or route to the
Worker in the dashboard (or `routes = [...]` in `wrangler.toml`) and redeploy.

## 9. Rollback

```bash
pnpm exec wrangler deployments list --name hysen-agent-bus
pnpm exec wrangler rollback --name hysen-agent-bus              # previous version
pnpm exec wrangler rollback <VERSION_ID> --name hysen-agent-bus

# data: restore from a dump taken before the migration
pnpm exec wrangler d1 export hysen-agent-bus --remote --output backup-$(date +%F).sql
```
