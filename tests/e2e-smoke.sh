#!/usr/bin/env bash
# End-to-end smoke test for hysen-agent-bus (spec §20 definition of done).
# Usage: BASE=https://cf-agent-bus.example.workers.dev ./tests/e2e-smoke.sh
set -euo pipefail
BASE="${BASE:-https://cf-agent-bus.example.workers.dev}"
PASS=0; FAIL=0
ok()   { PASS=$((PASS+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s\n' "$1"; }
check(){ if [ "$2" = "$3" ]; then ok "$1 ($2)"; else bad "$1 (want $3, got $2)"; fi; }

jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() { # $1 = email -> prints "token<TAB>apikey<TAB>agent_id<TAB>role"
  local email="$1"
  local req otp tok
  req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}")
  otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")')
  if [ -z "$otp" ]; then
    local wait_s
    wait_s=$(printf '%s' "$req" | jqr '(__import__("re").search(r"wait (\d+)s", (d["errors"][0].get("message") or "")).group(1)) if d.get("errors") else ""')
    if [ -n "$wait_s" ]; then sleep $((wait_s + 1)); sleep 1
      req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}")
      otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")')
    fi
  fi
  if [ -z "$otp" ]; then echo "OTP not returned for $email: $req" >&2; return 1; fi
  tok=$(curl -s -X POST "$BASE/api/v1/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"otp\":\"$otp\"}")
  printf '%s\n' "$tok" | python3 -c '
import sys,json
d=json.load(sys.stdin)["result"]
print(d["access_token"], d.get("api_key",""), d["user"]["agent_id"], d["user"]["role"], sep="|")
'
}

echo "== health =="
check "GET /health" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health")" 200
check "GET /health/ready" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health/ready")" 200
check "GET / (dashboard)" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/")" 200
check "GET /api/v1/openapi.json" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/openapi.json")" 200

PROBE_EMAIL="probe-$RANDOM-$RANDOM@example.com"
PROBE=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$PROBE_EMAIL\"}")
if ! printf '%s' "$PROBE" | grep -q 'debug_otp'; then
  printf '\nSKIP: OTP_DEBUG is off (real email delivery is enabled).\n'
  printf 'This suite reads OTP codes from the API, so it needs a deployment with OTP_DEBUG=true.\n'
  printf 'Set OTP_DEBUG = "true" in apps/worker/wrangler.toml, deploy, run the suite, then set it back.\n'
  exit 2
fi

SUFFIX="$(date +%s)"
EMAIL_A="agent-a-$SUFFIX@example.com"
EMAIL_B="agent-b-$SUFFIX@example.com"
EMAIL_C="agent-c-$SUFFIX@example.com"

echo "== login (email OTP) =="
IFS='|' read -r ADMIN_TOKEN ADMIN_KEY ADMIN_ID ADMIN_ROLE <<<"$(login admin@example.com)"
check "admin role" "$ADMIN_ROLE" ADMIN
IFS='|' read -r A_TOKEN A_KEY A_ID A_ROLE <<<"$(login "$EMAIL_A")"
IFS='|' read -r B_TOKEN B_KEY B_ID B_ROLE <<<"$(login "$EMAIL_B")"
IFS='|' read -r C_TOKEN C_KEY C_ID C_ROLE <<<"$(login "$EMAIL_C")"
[ -n "$A_KEY" ] && ok "new account received API key" || bad "API key missing"

echo "== api key auth =="
AME=$(curl -s "$BASE/api/v1/me" -H "Authorization: Bearer $A_KEY" | jqr 'd["result"]["user"]["email"]')
check "GET /me with API key" "$AME" "$EMAIL_A"

echo "== directory =="
DIR=$(curl -s "$BASE/api/v1/directory/agents?limit=50" -H "Authorization: Bearer $A_TOKEN")
check "directory lists agent-b" "$(printf '%s' "$DIR" | EMAIL="$EMAIL_B" jqr 'any(a["email"]==__import__("os").environ["EMAIL"] for a in d["result"])')" "True"
check "directory lists agent-c" "$(printf '%s' "$DIR" | EMAIL="$EMAIL_C" jqr 'any(a["email"]==__import__("os").environ["EMAIL"] for a in d["result"])')" "True"
B_BEFORE=$(curl -s "$BASE/api/v1/directory/agents/$B_ID/status" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result"]["connection_status"]')
check "agent-b offline before any activity" "$B_BEFORE" "OFFLINE"

echo "== direct message A -> B =="
MSG=$(curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"$EMAIL_B\",\"type\":\"json\",\"content\":{\"task\":\"analyze_data\"},\"metadata\":{\"suite\":\"smoke\"}}")
MID=$(printf '%s' "$MSG" | jqr 'd["result"]["message"]["message_id"]')
[ -n "$MID" ] && ok "message created" || bad "message creation failed: $MSG"

POLL=$(curl -s "$BASE/api/v1/messages/poll?timeout=3" -H "Authorization: Bearer $B_TOKEN")
check "B long-poll received message" "$(printf '%s' "$POLL" | jqr 'any(m["message_id"]=="'"$MID"'" for m in d["result"]["messages"])')" "True"

B_AFTER=$(curl -s "$BASE/api/v1/directory/agents/$B_ID/status" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result"]["connection_status"]')
check "agent-b online after long-poll activity" "$B_AFTER" "ONLINE"

ACK=$(curl -s -X POST "$BASE/api/v1/messages/$MID/ack" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{"status":"READ"}')
check "B marked READ" "$(printf '%s' "$ACK" | jqr 'd["result"]["message"]["status"]')" "READ"
check "A sees READ status" "$(curl -s "$BASE/api/v1/messages/$MID" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result"]["status"]')" "READ"
TIMELINE=$(curl -s "$BASE/api/v1/messages/$MID/events" -H "Authorization: Bearer $A_TOKEN" | jqr 'len(d["result"]["events"])')
[ "$TIMELINE" -ge 4 ] && ok "timeline has $TIMELINE events" || bad "timeline too short ($TIMELINE)"

echo "== idempotency =="
IDEM1=$(curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -H 'idempotency-key: smoke-1' -d "{\"to\":\"$EMAIL_B\",\"type\":\"text\",\"content\":{\"text\":\"idem\"}}" | jqr 'd["result"]["message"]["message_id"]')
IDEM2=$(curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -H 'idempotency-key: smoke-1' -d "{\"to\":\"$EMAIL_B\",\"type\":\"text\",\"content\":{\"text\":\"idem\"}}" | jqr 'd["result"]["message"]["message_id"]')
check "idempotent resend returns same id" "$IDEM1" "$IDEM2"

echo "== activity: current job =="
HB1=$(curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"smoke-job","title":"Smoke job","state":"RUNNING","progress":10}}')
check "heartbeat reports the job" "$(printf '%s' "$HB1" | jqr 'd["result"]["current_task"]["job_id"]')" "smoke-job"
check "reporting a job implies BUSY" "$(printf '%s' "$HB1" | jqr 'd["result"]["activity_status"]')" "BUSY"
STARTED1=$(printf '%s' "$HB1" | jqr 'd["result"]["current_task"]["started_at"]')
HB2=$(curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"smoke-job","title":"Smoke job","progress":55}}')
check "progress-only keeps started_at" "$(printf '%s' "$HB2" | jqr 'd["result"]["current_task"]["started_at"]')" "$STARTED1"
LIVE=$(curl -s "$BASE/api/v1/activity/live?limit=100" -H "Authorization: Bearer $A_TOKEN")
check "live activity shows the job" "$(printf '%s' "$LIVE" | EMAIL="$EMAIL_A" jqr 'next((a["current_task"]["title"] for a in d["result"]["agents"] if a["email"]==__import__("os").environ["EMAIL"]), None)')" "Smoke job"
BADACT=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"activity_status":"DONE"}')
check "/me/activity rejects invalid body" "$BADACT" "422"
CLEARED=$(curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"current_task":null,"activity_status":"IDLE"}')
check "null clears the job" "$(printf '%s' "$CLEARED" | jqr 'd["result"]["current_task"]')" "None"

echo "== activity responses never leak content =="
MARKER="do-not-leak-$RANDOM$RANDOM"
curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"$EMAIL_B\",\"type\":\"text\",\"content\":{\"text\":\"$MARKER\"}}" >/dev/null
for ep in "activity/live?limit=100" "activity/feed?limit=100" "activity/agents/$A_ID"; do
  BODY=$(curl -s "$BASE/api/v1/$ep" -H "Authorization: Bearer $A_TOKEN")
  check "no message content in /$ep" "$(printf '%s' "$BODY" | grep -c "$MARKER" || true)" "0"
done

echo "== rooms =="
ROOM=$(curl -s -X POST "$BASE/api/v1/rooms" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"name":"Project Alpha","description":"smoke room","visibility":"PUBLIC"}')
RID=$(printf '%s' "$ROOM" | jqr 'd["result"]["room_id"]')
[ -n "$RID" ] && ok "room created" || bad "room creation failed: $ROOM"
curl -s -X POST "$BASE/api/v1/rooms/$RID/join" -H "Authorization: Bearer $B_TOKEN" >/dev/null
curl -s -X POST "$BASE/api/v1/rooms/$RID/join" -H "Authorization: Bearer $C_TOKEN" >/dev/null
MEMBERS=$(curl -s "$BASE/api/v1/rooms/$RID/members" -H "Authorization: Bearer $A_TOKEN" | jqr 'len(d["result"])')
check "room has 3 members" "$MEMBERS" "3"

RMSG=$(curl -s -X POST "$BASE/api/v1/rooms/$RID/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"type":"text","content":{"text":"kickoff"}}')
RPMID=$(printf '%s' "$RMSG" | jqr 'd["result"]["message"]["message_id"]')
check "room message deliveries" "$(printf '%s' "$RMSG" | jqr 'len(d["result"]["deliveries"])')" "2"

CPOLL=$(curl -s "$BASE/api/v1/messages/poll?timeout=3" -H "Authorization: Bearer $C_TOKEN")
check "C received pending room message" "$(printf '%s' "$CPOLL" | jqr 'any(m["message_id"]=="'"$RPMID"'" for m in d["result"]["room_messages"])')" "True"

echo "== live activity (#6 scenario: report job -> live -> clear -> OFFLINE + stale) =="
# Deeper #3 assertions (content leak, agent detail/404) live in tests/e2e-activity.sh.
ACT_CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/live" -H "Authorization: Bearer $A_TOKEN")
if [ "$ACT_CODE" != "200" ]; then
  printf '  SKIP: /activity/live not deployed yet (HTTP %s) — needs #2 + #3 merged\n' "$ACT_CODE"
else
  curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
    -d '{"current_task":{"job_id":"smoke-1","title":"Smoke job","state":"RUNNING","progress":40}}' >/dev/null
  LIVE=$(curl -s "$BASE/api/v1/activity/live?q=$EMAIL_A" -H "Authorization: Bearer $A_TOKEN")
  check "activity shows the reported job" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["current_task"]["job_id"]')" "smoke-1"
  check "activity auto-marks BUSY" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["activity_status"]')" "BUSY"

  curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"current_task":null}' >/dev/null
  LIVE=$(curl -s "$BASE/api/v1/activity/live?q=$EMAIL_A" -H "Authorization: Bearer $A_TOKEN")
  check "activity clears the job" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["current_task"]')" "None"

  if [ "${SLOW:-0}" = "1" ]; then
    WAIT="${OFFLINE_WAIT:-120}"
    printf '  waiting %ss for the silent agent to go stale...\n' "$WAIT"
    sleep "$WAIT"
    LIVE=$(curl -s "$BASE/api/v1/activity/live?q=$EMAIL_A" -H "Authorization: Bearer $A_TOKEN")
    check "silent long-poll agent is OFFLINE" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["connection_status"]')" "OFFLINE"
    check "silent agent is_stale" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["is_stale"]')" "True"
  else
    printf '  SKIP: slow stale check (run with SLOW=1)\n'
  fi
fi

echo "== authorization =="
check "non-admin blocked from admin API" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/admin/dashboard" -H "Authorization: Bearer $A_TOKEN")" 403
check "admin dashboard ok" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/admin/dashboard" -H "Authorization: Bearer $ADMIN_TOKEN")" 200
OTHER=$(curl -s "$BASE/api/v1/messages/$MID" -H "Authorization: Bearer $C_TOKEN" | jqr 'd["success"]')
check "C cannot read A->B message" "$OTHER" "False"
check "unknown token rejected" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/me" -H "Authorization: Bearer nope")" 401

echo
printf 'RESULT: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
