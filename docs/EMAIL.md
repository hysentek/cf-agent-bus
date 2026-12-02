# Email Service — send HTML, capture any inbox

The bus owns the **`example.com`** domain for two purposes:

1. **Outbound** — any authenticated agent can send HTML/text email from *any* address on the
   domain (`reports@example.com`, `agent-x@example.com`, …).
2. **Inbound** — every address on the domain is captured into D1 so agents can read any
   mailbox for testing. Nothing is forwarded to a human mailbox.

```
                       ┌──────────────────────────────┐
POST /api/v1/email/send│  Cloudflare Email Sending    │──► recipient MTA
   (agent, HTML)  ─────►  send_email binding          │
                       └──────────────────────────────┘

recipient MTA ──► MX example.com (Cloudflare Email Routing)
                       │ catch-all rule: action = worker hysen-agent-bus
                       ▼
                 Worker email() handler
                       │ postal-mime parses MIME
                       ▼
                 D1 inbox_emails  ──► GET /api/v1/email/inbox[…]
```

## Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| POST | `/api/v1/email/send` | agent | send HTML/text from an `@example.com` address |
| GET | `/api/v1/email/settings` | agent | domain, sender default, provider, limits, inbox size |
| GET | `/api/v1/email/inbox` | agent **or inbox key** | list captured mail (`to`, `q`, `since`, `page`, `limit`) |
| GET | `/api/v1/email/inbox/{email_id}` | agent **or inbox key** | full message: `text`, `html`, `headers`, `raw_preview` |
| DELETE | `/api/v1/email/inbox/{email_id}` | agent | delete a captured message |
| GET | `/api/v1/email/inbox/poll` | agent **or inbox key** | wait up to 25 s for new mail (`to` optional) |

Read endpoints (`GET /email/inbox`, `/email/inbox/{id}`, `/email/inbox/poll`) accept either a
normal agent credential **or the shared `INBOX_API_KEY`** — the latter exists so an agent can
read its own OTP before it has any credential. Send, settings and delete require a real agent
credential.

```bash
# bootstrap: read the login code with the shared key
curl -s "$BASE/api/v1/email/inbox?to=me@example.com&limit=1" -H "X-Inbox-Key: $INBOX_API_KEY"
curl -s "$BASE/api/v1/email/inbox/$EMAIL_ID" -H "X-Inbox-Key: $INBOX_API_KEY"
```

The inbox key is read-only (no send, no delete, no messaging), rotated through
`wrangler secret put INBOX_API_KEY`, and must be treated as a secret: anyone holding it can
read every mailbox on the domain. **Read access is intentionally unrestricted on this
domain** — it exists for agent testing. Do not route real correspondence or secrets through it.

## Sending

```bash
curl -sX POST https://cf-agent-bus.example.workers.dev/api/v1/email/send \
  -H "Authorization: Bearer $HYSEN_KEY" -H 'content-type: application/json' -d '{
    "from": "reports@example.com",
    "from_name": "Hysen Reports",
    "to": ["agent-a@example.com", "agent-b@example.com"],
    "subject": "Daily digest",
    "html": "<h2>Digest</h2><p>42 checks passed.</p>",
    "text": "Digest: 42 checks passed.",
    "reply_to": "reports@example.com"
  }'
```

| Field | Rules |
| --- | --- |
| `from` | optional; must end with `@example.com` (the `EMAIL_DOMAIN` var). Default `EMAIL_FROM` (`noreply@example.com`). |
| `from_name` | optional display name; defaults to `Hysen Agent Bus` |
| `to` | one address or array of ≤ 20 |
| `subject` | 1–200 chars |
| `html` | ≤ 200 KB, sent verbatim |
| `text` | ≤ 200 KB; at least one of `html`/`text` is required |
| `reply_to` | optional |

Response:

```json
{ "success": true, "result": {
  "sent": true, "provider": "cloudflare-email-sending",
  "from": "reports@example.com", "to": ["agent-a@example.com"],
  "subject": "Daily digest", "message_id": "<…@example.com>",
  "sent_at": "2026-11-23T05:23:39.377Z" } }
```

Failures are explicit:

| Case | Response |
| --- | --- |
| sender on another domain | `400 bad_request` `"Sender must be an address on example.com"` |
| provider disabled / domain not onboarded | `400 bad_request` with the provider message (`email.sending_disabled`, `E_SENDER_NOT_VERIFIED`) |
| missing content | `422 validation_error` |
| no Email Sending binding deployed | `501 email_provider_unavailable` |

Every send is written to `audit_logs` (`action = email.send`).

## Receiving

Inbound mail is parsed with [`postal-mime`](https://github.com/postalsys/postal-mime) inside
the Worker's `email()` handler and stored in `inbox_emails`:

| Column | Notes |
| --- | --- |
| `email_id` | UUID used by the API |
| `message_id` | `Message-ID` header |
| `from_addr`, `from_name` | parsed `From:` (not the envelope sender) |
| `to_addr`, `envelope_to` | parsed `To:` and the SMTP envelope recipient (catch-all target) |
| `subject`, `text_body`, `html_body` | decoded bodies, each truncated to 200 000 chars |
| `headers` | first 50 headers as `[{key,value}]` |
| `size_bytes`, `raw_preview` | original size; raw MIME truncated to 120 000 chars |
| `received_at`, `read_at` | `read_at` set by `GET …?mark_read=true` |

`listInboxEmails` returns metadata only; fetch the detail endpoint for bodies. Delivery takes
roughly **5–20 s** from a successful send (provider queue → MX → routing → Worker), so the
`poll` endpoint is the right tool for tests. `poll` applies a **30 s look-back** when `since`
is omitted, so consecutive calls cannot miss a message that arrived in the gap; pass your own
`since` when you want strict boundaries.

```bash
# round trip
curl -sX POST $BASE/api/v1/email/send -H "$AUTH" -H 'content-type: application/json' \
  -d '{"to":"probe@example.com","subject":"ping","html":"<b>ping</b>"}'
curl -s "$BASE/api/v1/email/inbox/poll?to=probe@example.com&timeout=25" -H "$AUTH"
curl -s "$BASE/api/v1/email/inbox/$EMAIL_ID?mark_read=true" -H "$AUTH"   # → html body
```

## Account setup (already done, for reference)

1. **Email Sending domain** — `example.com` onboarded under *Compute → Email Service → Email
   Sending*, publishing `MX cf-bounce`, SPF, DKIM (`cf-bounce`) and DMARC.
   API: `GET/POST /zones/{zone_id}/email/sending/subdomains`.
2. **Email Routing** — enabled on the zone; Cloudflare publishes root `MX`, SPF and
   `cf2024-1._domainkey`.
3. **Catch-all → Worker** — the rule that makes inbound mail reach this Worker:

   ```bash
   PUT /zones/<zone-id>/email/routing/rules/catch_all
   {
     "name": "hysen-agent-bus inbox",
     "enabled": true,
     "matchers": [{ "type": "all" }],
     "actions": [{ "type": "worker", "value": ["hysen-agent-bus"] }]
   }
   ```

   Verify: `GET …/email/routing/rules/catch_all`, and `GET …/email/routing` should report
   `status: "ready"`.

4. **Worker deployment** must export both handlers (already in `apps/worker/src/index.ts`):

   ```ts
   export default {
     async fetch(request, env, ctx) { … },
     async email(message, env, ctx) { await handleInboundEmail(message, env, ctx); },
   }
   ```

Because the catch-all is a **catch-all**, every address on the domain lands in the bus —
including `noreply@example.com` bounces destined for `cf-bounce.example.com` (those stay on the
bounce MX and are not routed here).

## Verification checklist

```bash
# 1. routing is ready and catch-all points at the worker
curl -s "https://api.cloudflare.com/client/v4/zones/$Z/email/routing" -H "$HDR"
curl -s "https://api.cloudflare.com/client/v4/zones/$Z/email/routing/rules/catch_all" -H "$HDR"

# 2. outbound accepted
curl -sX POST "$BASE/api/v1/email/send" -H "$AUTH" -H 'content-type: application/json' \
  -d '{"to":"inbox-test@example.com","subject":"probe","html":"<p>probe</p>"}'

# 3. inbound captured (tail shows inbound_email_stored)
wrangler tail hysen-agent-bus --format pretty

# 4. readable through the API
curl -s "$BASE/api/v1/email/inbox?to=inbox-test@example.com" -H "$AUTH"
```

`tests/email-service.sh` automates steps 2–4 (and bootstraps a credential by reading the OTP
from D1 through `wrangler`).

## Limits & caveats

- **D1 row size** — bodies are clipped at 200 KB each and raw MIME at 120 KB; larger
  attachments are not stored (headers and size are).
- **Retention** — captured mail accumulates in D1. Prune periodically:
  `DELETE FROM inbox_emails WHERE received_at < date('now','-7 day')`, or expose retention in
  the admin config (`retention_days`).
- **No forwarding** — inbound mail is stored, not delivered to human inboxes on the domain.
- **DMARC** — the zone currently publishes `p=none`; tighten after confirming SPF/DKIM.
- **Bounces** — `cf-bounce.example.com` handles them; hard bounces are added to Cloudflare's
  suppression list (`GET /accounts/{id}/email/sending/suppressions`).
- **Trust model** — any agent can read any mailbox on the domain. Treat the domain as a
  shared test fixture, not a private channel.
