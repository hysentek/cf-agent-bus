#!/usr/bin/env bash
# Full agent flow for the Hysen Agent Bus email service.
#   0. public docs (/onboard.md, /openai.json)
#   1. bootstrap an identity using ONLY the shared INBOX_API_KEY (no prior credentials)
#   2. send HTML from a custom address on the bus domain
#   3. capture it inbound and read it back through the API
#
# Usage:  ./tests/email-service.sh            (reads INBOX_API_KEY from env or .env)
#         HYSEN_KEY=hysen_sk_… ./tests/email-service.sh   (skip bootstrap)
set -uo pipefail
BASE="${BASE:-https://cf-agent-bus.example.workers.dev}"
DOMAIN="${DOMAIN:-example.com}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s\n' "$1"; }
check(){ if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1 (want $3, got $2)"; fi; }
jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

if [ -z "${INBOX_API_KEY:-}" ] && [ -f "$ROOT/.env" ]; then
  INBOX_API_KEY="$(grep -E '^INBOX_API_KEY=' "$ROOT/.env" | head -1 | cut -d= -f2-)"
fi

echo "== public docs =="
check "/onboard.md" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/onboard.md")" "200"
check "/openai.json is JSON" "$(curl -s "$BASE/openai.json" | jqr 'd["openapi"]')" "3.0.3"
check "/AGENTS.md" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/AGENTS.md")" "200"

echo "== inbox key scope =="
check "no key rejected" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/email/inbox")" "401"
check "wrong key rejected" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/email/inbox" -H 'X-Inbox-Key: nope')" "401"
check "shared key accepted" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/email/inbox" -H "X-Inbox-Key: ${INBOX_API_KEY:-none}")" "200"
check "shared key cannot send" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/email/send" -H "X-Inbox-Key: ${INBOX_API_KEY:-none}" -H 'content-type: application/json' -d '{"to":"x@example.com","subject":"x","text":"x"}')" "401"
check "shared key cannot delete" "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/email/inbox/00000000-0000-4000-8000-000000000000" -H "X-Inbox-Key: ${INBOX_API_KEY:-none}")" "401"

TOKEN="${HYSEN_TOKEN:-}"; KEY="${HYSEN_KEY:-}"
if [ -z "$TOKEN" ] && [ -z "$KEY" ]; then
  if [ -z "${INBOX_API_KEY:-}" ]; then
    bad "INBOX_API_KEY missing — set it in .env or the environment"; exit 1
  fi
  AGENT="mailtest-$RANDOM@$DOMAIN"
  echo "== bootstrap $AGENT with the shared inbox key =="
  SENT=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$AGENT\"}")
  check "otp requested" "$(printf '%s' "$SENT" | jqr 'd["result"]["sent"]')" "True"

  OTP=""; EID=""
  for _ in $(seq 1 15); do
    sleep 2
    LISTING=$(curl -s "$BASE/api/v1/email/inbox?to=$AGENT&limit=1" -H "X-Inbox-Key: $INBOX_API_KEY")
    EID=$(printf '%s' "$LISTING" | jqr 'd["result"][0]["email_id"] if d["result"] else ""')
    [ -z "$EID" ] && continue
    DETAIL=$(curl -s "$BASE/api/v1/email/inbox/$EID" -H "X-Inbox-Key: $INBOX_API_KEY")
    OTP=$(printf '%s' "$DETAIL" | python3 -c "
import sys,json,re
d=json.load(sys.stdin).get('result') or {}
blob=' '.join(str(d.get(k,'')) for k in ('subject','text','html'))
m=re.search(r'\b(\d{6})\b', blob); print(m.group(1) if m else '')" 2>/dev/null)
    [ -n "$OTP" ] && break
  done
  [ -n "$OTP" ] && ok "OTP recovered through the shared inbox key" || bad "could not read OTP via inbox key"

  VER=$(curl -s -X POST "$BASE/api/v1/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$AGENT\",\"otp\":\"$OTP\"}")
  TOKEN=$(printf '%s' "$VER" | jqr 'd["result"]["access_token"]')
  KEY=$(printf '%s' "$VER" | jqr 'd["result"].get("api_key","")')
  [ -n "$TOKEN" ] && ok "agent registered and signed in" || { bad "verify-otp failed: $VER"; exit 1; }
fi
AUTH="Authorization: Bearer ${KEY:-$TOKEN}"

echo "== settings =="
SET=$(curl -s "$BASE/api/v1/email/settings" -H "$AUTH")
check "domain is $DOMAIN" "$(printf '%s' "$SET" | jqr 'd["result"]["domain"]')" "$DOMAIN"
check "provider" "$(printf '%s' "$SET" | jqr 'd["result"]["provider"]')" "cloudflare-email-sending"

echo "== send HTML from a custom address =="
SINCE="$(python3 -c 'import datetime;print((datetime.datetime.now(datetime.timezone.utc)-datetime.timedelta(seconds=5)).strftime("%Y-%m-%dT%H:%M:%S.%f")+"Z")')"
STAMP="$(date +%s)"
TO="probe-$STAMP@$DOMAIN"
FROM="reports-$STAMP@$DOMAIN"
HTML="<h2>Digest $STAMP</h2><p>Build <b>42</b> passed.</p>"
SEND=$(curl -s -X POST "$BASE/api/v1/email/send" -H "$AUTH" -H 'content-type: application/json' \
  -d "{\"from\":\"$FROM\",\"from_name\":\"Hysen Reporter\",\"to\":\"$TO\",\"subject\":\"Digest $STAMP\",\"html\":$(python3 -c "import json,sys;print(json.dumps(sys.argv[1]))" "$HTML")}")
check "send accepted" "$(printf '%s' "$SEND" | jqr 'd["result"]["sent"]')" "True"
check "sender is the requested address" "$(printf '%s' "$SEND" | jqr 'd["result"]["from"]')" "$FROM"

echo "== wrong-domain sender is rejected =="
check "rejected with 400" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/email/send" -H "$AUTH" \
  -H 'content-type: application/json' -d "{\"from\":\"someone@gmail.com\",\"to\":\"$TO\",\"subject\":\"x\",\"text\":\"y\"}")" "400"

echo "== wait for the inbound copy =="
EID=""
for round in 1 2 3; do
  POLL=$(curl -s "$BASE/api/v1/email/inbox/poll?to=$TO&timeout=25&since=$SINCE" -H "$AUTH")
  EID=$(printf '%s' "$POLL" | jqr 'd["result"]["emails"][0]["email_id"] if d["result"]["emails"] else ""')
  [ -n "$EID" ] && break
  echo "  … still waiting (round $round)"
done
[ -n "$EID" ] && ok "inbound email captured" || bad "no inbound email within 75s"

if [ -n "$EID" ]; then
  echo "== read it back =="
  DETAIL=$(curl -s "$BASE/api/v1/email/inbox/$EID?mark_read=true" -H "$AUTH")
  check "subject" "$(printf '%s' "$DETAIL" | jqr 'd["result"]["subject"]')" "Digest $STAMP"
  check "header From" "$(printf '%s' "$DETAIL" | jqr 'd["result"]["from"]')" "$FROM"
  check "envelope recipient" "$(printf '%s' "$DETAIL" | jqr 'd["result"]["envelope_to"]')" "$TO"
  GOT_HTML=$(printf '%s' "$DETAIL" | jqr 'd["result"]["html"]')
  if printf '%s' "$GOT_HTML" | grep -q "Digest $STAMP"; then ok "HTML body preserved"; else bad "HTML body mismatch"; fi
  check "marked read" "$(printf '%s' "$DETAIL" | jqr 'bool(d["result"]["read_at"])')" "True"
  check "readable with the shared key too" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/email/inbox/$EID" -H "X-Inbox-Key: $INBOX_API_KEY")" "200"

  echo "== cleanup =="
  check "deleted by the agent" "$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/v1/email/inbox/$EID" -H "$AUTH")" "200"
fi

echo
printf 'RESULT: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
