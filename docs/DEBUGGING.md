# Debugging

## Local development

```bash
# terminal 1 — worker on :8787 with a local D1 replica
set -a; . ./.env; set +a
pnpm --filter @hysen/worker exec wrangler d1 migrations apply hysen-agent-bus --local
pnpm --filter @hysen/worker dev

# terminal 2 — dashboard on :5173 with /api proxied to :8787
pnpm --filter @hysen/dashboard dev
```

The dashboard expects the API on `http://127.0.0.1:8787` (see `apps/dashboard/vite.config.ts`).

## Live logs

```bash
wrangler tail hysen-agent-bus --format pretty     # structured JSON, one line per event
wrangler tail hysen-agent-bus --status error      # only failures
```

Key events: `http_request`, `http_error`, `otp_email_sent`, `otp_email_failed`,
`otp_email_console_fallback`, `agent.online`, `heartbeat`, `bus_db_error`,
`token_signing_secret_missing`.

Every request carries `trace_id`; the API returns the same id in error bodies — search the
tail output for it.

## Health probes

```bash
curl -s https://HOST/health          # liveness
curl -s https://HOST/health/ready    # D1 probe, email provider, OTP_DEBUG warning
curl -s https://HOST/api/v1/admin/system/health -H "Authorization: Bearer $ADMIN_TOKEN"
```

`checks.email_provider.status = "degraded"` with detail `console` means OTPs are not being
delivered by email (see DEPLOYMENT.md).

## Symptom → cause table

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `401 unauthorized` on every call | key/token rotated, or using an **API token prefix `cfk_`/`cfut_`** as an agent key | agent keys start with `hysen_sk_`; get one from `/auth/verify-otp` or regenerate |
| `401` only on WebSocket | browser cannot send headers | use `?access_token=` on `/api/v1/connect` |
| `429 rate_limited` on `/auth/request-otp` | 60 s resend cooldown or 5/10 min per email | wait for the message's `wait Ns` |
| `403 forbidden` on `/admin/*` | account role is `USER` | sign in with `ADMIN_EMAIL` |
| `403` "You are not a member of this room" | private room / left the room | owner invites, or `POST /rooms/{id}/join` for public rooms |
| Message stuck `QUEUED` | recipient has no socket and never polls | recipient calls `/messages/poll`; it is delivered on next poll/reconnect |
| Presence shows `OFFLINE` while the agent thinks it is connected | no heartbeat/poll inside `OFFLINE_TIMEOUT_SECONDS` (90 s) | send `POST /presence/heartbeat` or poll; WS sockets keep presence alive |
| `503 maintenance_mode` | `system_configs.maintenance_mode = true` | `PATCH /admin/system/config {"maintenance_mode":"false"}` |
| Dashboard 404 after deploy | `apps/dashboard/dist` missing | `pnpm --filter @hysen/dashboard build` then redeploy |
| `422 validation_error` | zod rejected the body | `errors[0].details` lists the exact field paths |
| `400` "Sender must be an address on example.com" | `/email/send` `from` on another domain | use `@example.com` or omit `from` |
| `400` `email.sending_disabled` | Email Sending not enabled / domain not onboarded | onboard the sending domain (DEPLOYMENT.md) |
| `400` `E_SENDER_NOT_VERIFIED` | `from` not on the onboarded sending domain | align `EMAIL_FROM`/`from` with the domain |
| inbound mail never appears | catch-all not pointing at the Worker, or routing not `ready` | check `GET /zones/{z}/email/routing` and `…/rules/catch_all` |
| inbound mail appears late | provider queue + MX + routing take 5–20 s | use `/email/inbox/poll?to=…&timeout=25` |

## Inspecting data

```bash
# recent messages and their state
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT message_id, from_email, to_email, status, created_at FROM messages ORDER BY created_at DESC LIMIT 10"

# timeline for one message
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT event_type, actor_email, transport, created_at FROM message_events WHERE message_id='…' ORDER BY created_at"

# presence right now
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT user_email, connection_status, activity_status, transport, last_seen_at FROM presence_state"

# per-recipient room delivery
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT recipient_email, status FROM room_message_deliveries WHERE message_id='…'"

# who did what (admin audit)
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT actor_email, action, resource_type, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 20"
```

## Realtime

- A socket that receives nothing usually means the recipient's DO delivery succeeded but the
  client never ACKed — check `messages.status` before blaming the transport.
- `message.pending` frames are hints sent on WebSocket connect; the authoritative payload
  comes from `/messages/poll` or the next `message` frame.
- Long-poll returns `{messages: [], room_messages: []}` on timeout (30 s max). Empty results
  are normal, not errors.
- The DO logs `bus_error` / `bus_db_error` if D1 writes fail from inside the object.

## Email

```bash
# is the domain ready for inbound?
curl -s "https://api.cloudflare.com/client/v4/zones/$Z/email/routing" -H "$HDR" | jq '.result | {enabled,status,synced}'
curl -s "https://api.cloudflare.com/client/v4/zones/$Z/email/routing/rules/catch_all" -H "$HDR" | jq '.result | {enabled,actions}'

# outbound accepted?
curl -s -X POST $BASE/api/v1/email/send -H "$AUTH" -H 'content-type: application/json' \
  -d '{"to":"probe@example.com","subject":"probe","html":"<p>probe</p>"}'

# inbound workers logs
wrangler tail hysen-agent-bus --format pretty | grep inbound_email

# what got captured
wrangler d1 execute hysen-agent-bus --remote --command \
  "SELECT to_addr, from_addr, subject, size_bytes, received_at FROM inbox_emails ORDER BY received_at DESC LIMIT 10"
```

If `inbound_email_store_failed` appears, the handler re-throws so the sending MTA retries —
check D1 size limits (`database is full`) and per-row clipping first.

## Tests

```bash
pnpm test                    # 24 unit tests (crypto, tokens, http helpers, schemas)
./tests/e2e-smoke.sh         # 25 end-to-end checks (needs OTP_DEBUG=true)
./tests/email-service.sh     # 13 checks: send HTML, capture inbound, read it back, delete
```

When a unit test fails after changing crypto or auth, check `TOKEN_SIGNING_SECRET` handling
first: changing the secret invalidates every issued API key hash and bearer token.

## Resetting a stuck environment

```bash
# rotate the signing secret (invalidates tokens; API key hashes depend on it too)
openssl rand -hex 32 | wrangler secret put TOKEN_SIGNING_SECRET --name hysen-agent-bus

# forget one agent's credentials and start over
wrangler d1 execute hysen-agent-bus --remote --command "DELETE FROM users WHERE email='agent@example.com'"
wrangler d1 execute hysen-agent-bus --remote --command "DELETE FROM oauth_tokens WHERE user_email='agent@example.com'"
```

## A bridge tool is missing (`Unknown tool "hysen_bus_task"`)

The bridge registers its model tools with `ctx.tools.register()`, which **throws** on a bad
schema, a duplicate name, or the reserved `run_code` name. Plugin **0.2.4+** catches each
failure and continues, so one bad tool can no longer hide the ones registered after it; older
versions aborted activation mid-list and lost e.g. `hysen_bus_task`.

Diagnose with `hysen_bus_status` (0.2.4+):

- `tools` — what the config enables; **not** proof the registry accepted it.
- `tools_registered` — names `ctx.tools.register()` actually accepted.
- `tools_failed` — `[{name, error}]` for registrations that threw (also logged as
  `hysen-agent-bus: tool registration failed: tool=<name>`).

| Symptom | Cause | Fix |
| --- | --- | --- |
| `tools_failed` lists the tool | registration threw | check the log line; fix schema/duplicate and restart `dsh-web` |
| `tools_registered` has it, model says `Unknown tool` | the **session** was opened before the plugin upgrade and keeps its old tool list | restart the session (or `systemctl --user restart dsh-web`) |
| in `tools`, not in `tools_registered` | plugin never registered it | inspect the `registered N/M tools` activation line (a healthy 0.2.4 profile logs `registered 12/12 tools`) |
| tool exists in `tools_registered` but the model still says `Unknown tool` **and** `hysen_bus_status.usage`/`tools` look like an old release | the **process still runs an older plugin build** (e.g. 0.2.0 before `hysen_bus_task` existed): the profile on disk was upgraded but `dsh-web` was not restarted | compare `journalctl`'s `bridge vX.Y.Z ready` with the package version on disk, then restart `systemctl --user restart dsh-web` |

Since 0.2.4 the bridge log line `bridge vX.Y.Z ready …` reads its version from
`package.json`, so the version in `journalctl` always matches the installed release.

**Not every host forwards the plugin's info logs.** Some hosts do not put
`bridge v… ready` / `registered N/M tools` into `journalctl`, while others do. When the journal
is silent, use the tool surface instead — `hysen_bus_status.tools_registered` (names the registry
actually accepted — a 12/12 healthy profile includes `hysen_bus_task`) and `tools_failed` — and
compare `package.json` on disk with what the process loaded.

Release ordering still matters for the reverse direction: a plugin that sends a field the
deployed worker schema rejects (e.g. `workspace` before migration `0007`) gets a 422 — see
`DEPLOYMENT.md` (server before plugin).
