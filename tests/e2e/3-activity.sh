#!/usr/bin/env bash
# Case: issue #3 — Live Activity read API (`/activity/live`, `/activity/feed`,
# `/activity/agents/{id}`) and the G3/G4 presence-accuracy behaviour that ships
# with it. Run through tests/local-e2e.sh, which owns BASE and the local worker.
#
# Output contract: `PASS <case>` / `FAIL <case>: <reason>`; exit non-zero on any
# failure. Long cases are behind SLOW=1.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
SLOW="${SLOW:-0}"
CASE="3-activity"
FAILS=0; XFAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
xfail() { XFAILS=$((XFAILS+1)); printf 'XFAIL %s/%s: %s\n' "$CASE" "$1" "$2"; }
skip() { printf 'SKIP %s/%s: %s\n' "$CASE" "$1" "$2"; }
eq()   { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "want=$3 got $2"; fi; }

jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() { # $1 = email -> prints "token|apikey|agent_id"
  local email="$1" req otp tok wait_s
  req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}")
  otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")')
  if [ -z "$otp" ]; then
    wait_s=$(printf '%s' "$req" | python3 -c 'import sys,json,re
try: d=json.load(sys.stdin)
except Exception: raise SystemExit
m=re.search(r"wait (\d+)s", (d.get("errors") or [{}])[0].get("message") or "")
print(m.group(1) if m else "")' 2>/dev/null || true)
    if [ -n "$wait_s" ]; then
      sleep $((wait_s + 1))
      req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}")
      otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")')
    fi
  fi
  [ -z "$otp" ] && return 1
  tok=$(curl -s -X POST "$BASE/api/v1/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"otp\":\"$otp\"}")
  printf '%s\n' "$tok" | python3 -c '
import sys,json
d=json.load(sys.stdin)["result"]
print(d["access_token"], d.get("api_key",""), d["user"]["agent_id"], sep="|")'
}

wait_field() { # $1 url $2 token $3 jqr expr $4 want $5 timeout seconds -> prints elapsed
  local start now got
  start=$(date +%s)
  while :; do
    got=$(curl -s "$1" -H "Authorization: Bearer $2" | jqr "$3")
    [ "$got" = "$4" ] && { echo $(( $(date +%s) - start )); return 0; }
    now=$(date +%s); [ $((now - start)) -ge "$5" ] && { echo $((now - start)); return 1; }
    sleep 0.5
  done
}

count_offline_events() { # $1 token $2 agent_id $3 since ISO
  curl -s "$BASE/api/v1/directory/events?limit=100" -H "Authorization: Bearer $1" |
    AGENT="$2" SINCE="$3" python3 -c '
import json,os,sys
rows=(json.load(sys.stdin).get("result") or [])
print(sum(1 for r in rows if r.get("event_type")=="agent.offline"
          and r.get("agent_id")==os.environ["AGENT"] and str(r.get("created_at","")) >= os.environ["SINCE"]))' 2>/dev/null || echo 0
}

wait_events() { # $1 token $2 agent_id $3 since $4 want $5 timeout -> prints the final count
  local start now got
  start=$(date +%s)
  while :; do
    got=$(count_offline_events "$1" "$2" "$3")
    [ "$got" = "$4" ] && { echo "$got"; return 0; }
    now=$(date +%s); [ $((now - start)) -ge "$5" ] && { echo "$got"; return 1; }
    sleep 2
  done
}

ws_hold() { # $1 token $2 close|hold $3 seconds
  WS_URL="$BASE" NODE_NO_WARNINGS=1 node --input-type=module -e '
const base = process.env.WS_URL.replace(/^http/, "ws")
const ws = new WebSocket(`${base}/api/v1/connect?access_token=${encodeURIComponent(process.argv[1])}`)
const mode = process.argv[2], seconds = Number(process.argv[3] || 3)
ws.addEventListener("open", () => {
  console.log("ws-open")
  if (mode === "close") { setTimeout(() => { ws.close(); console.log("ws-closed") }, 1200); setTimeout(() => process.exit(0), 3000) }
})
ws.addEventListener("error", () => { console.log("ws-error"); process.exit(1) })
if (mode === "hold") setTimeout(() => { ws.close(); process.exit(0) }, seconds * 1000)
' "$1" "$2" "$3" 2>&1 || true
}

SUFFIX="$(date +%s)-$RANDOM"
if ! LOGIN_A="$(login "case3-a-$SUFFIX@example.com")" || [ -z "$LOGIN_A" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
IFS='|' read -r A_TOKEN A_KEY A_ID <<<"$LOGIN_A"
LOGIN_B="$(login "case3-b-$SUFFIX@example.com")" || LOGIN_B=""
IFS='|' read -r B_TOKEN B_KEY B_ID <<<"$LOGIN_B"
[ -n "${B_TOKEN:-}" ] && pass "login/two-agents" || fail "login/two-agents" "second login failed"

# availability gate
if [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/live" -H "Authorization: Bearer $A_TOKEN")" != "200" ]; then
  skip "availability" "/activity/live not deployed (needs #2 + #3)"
  exit 0
fi

# §9.1 — summary matches the page and ONLINE sorts first
SUMMARY_OK=$(curl -s "$BASE/api/v1/activity/live?limit=100" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result_info"]["total"] == d["result"]["summary"]["total"] and d["result"]["summary"]["busy"] + d["result"]["summary"]["idle"] == d["result"]["summary"]["online"]')
eq "summary/matches-total" "$SUMMARY_OK" "True"
ORDER_OK=$(curl -s "$BASE/api/v1/activity/live?limit=100" -H "Authorization: Bearer $A_TOKEN" | jqr 'next((i for i,a in enumerate(d["result"]["agents"]) if a["connection_status"]=="OFFLINE"), len(d["result"]["agents"])) > max([i for i,a in enumerate(d["result"]["agents"]) if a["connection_status"]=="ONLINE"], default=-1)')
eq "summary/online-first" "$ORDER_OK" "True"

# 1) §9.2 report a job -> the card reflects it within 2 s
curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"job-1","title":"E2E job","state":"RUNNING","progress":40}}' >/dev/null
JOB_SECS=$(wait_field "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" "$A_TOKEN" 'd["result"]["agents"][0]["current_task"]["job_id"]' "job-1" 5) || JOB_SECS=6
LIVE=$(curl -s "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" -H "Authorization: Bearer $A_TOKEN")
JOB=$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["current_task"]["job_id"]')
[ "$JOB_SECS" -le 2 ] && pass "live/job-visible-2s (${JOB_SECS}s)" || fail "live/job-visible-2s" "took ${JOB_SECS}s"
if [ "$JOB" = "job-1" ]; then
  eq "live/auto-busy" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["activity_status"]')" "BUSY"
  eq "live/not-stale" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["is_stale"]')" "False"
else
  skip "live/job-visible" "job columns absent (needs #2): $JOB"
fi

# 2) null clears it
curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{"current_task":null}' >/dev/null
eq "live/job-cleared" "$(curl -s "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result"]["agents"][0]["current_task"]')" "None"

# 3) no content leak
SECRET="leak-$SUFFIX"
curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"case3-b-$SUFFIX@example.com\",\"type\":\"text\",\"content\":{\"text\":\"$SECRET\"}}" >/dev/null
LEAK=$(printf '%s%s' \
  "$(curl -s "$BASE/api/v1/activity/live?limit=100" -H "Authorization: Bearer $A_TOKEN")" \
  "$(curl -s "$BASE/api/v1/activity/feed?limit=100" -H "Authorization: Bearer $A_TOKEN")")
if printf '%s' "$LEAK" | grep -q "$SECRET"; then fail "leak/no-content" "secret found in /activity"; else pass "leak/no-content"; fi

# 4) detail + 404 + feed
eq "detail/200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$A_ID" -H "Authorization: Bearer $A_TOKEN")" "200"
eq "detail/404" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/00000000-0000-0000-0000-000000000000" -H "Authorization: Bearer $A_TOKEN")" "404"
eq "feed/has-events" "$(curl -s "$BASE/api/v1/activity/feed?limit=5" -H "Authorization: Bearer $A_TOKEN" | jqr 'len(d["result"]["events"]) >= 1')" "True"

# 5) A6: return ONLINE within 5s
curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{}' >/dev/null
SECS=$(wait_field "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" "$A_TOKEN" 'd["result"]["agents"][0]["connection_status"]' "ONLINE" 5) || SECS=6
[ "$SECS" -le 5 ] && pass "presence/return-online-5s" || fail "presence/return-online-5s" "took ${SECS}s"

# 6) A2: the long-poll path still delivers while WS is unavailable
T_POLL=$(date +%s%3N)
curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"case3-a-$SUFFIX@example.com\",\"type\":\"text\",\"content\":{\"text\":\"poll-path\"}}" >/dev/null
POLLED=$(curl -s "$BASE/api/v1/messages/poll?timeout=3" -H "Authorization: Bearer $A_TOKEN" | jqr 'len([m for m in d["result"]["messages"] if (m.get("content") or {}).get("text")=="poll-path"]) ')
ELAPSED=$(( $(date +%s%3N) - T_POLL ))
if [ "$POLLED" = "1" ] && [ "$ELAPSED" -le 3000 ]; then pass "polling/delivery-3s"; else fail "polling/delivery-3s" "got=$POLLED elapsed=${ELAPSED}ms"; fi

# 7) A4: socket close -> OFFLINE <=3s + exactly one agent.offline event
if command -v node >/dev/null 2>&1; then
  # Timestamp BEFORE the socket is opened: the close (and its event) happens while
  # ws_hold blocks, so a timestamp taken afterwards would miss the event.
  T_BEFORE=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)
  OUT=$(ws_hold "$A_KEY" close 3)
  if printf '%s' "$OUT" | grep -q "ws-open"; then
    SECS=$(wait_field "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" "$A_TOKEN" 'd["result"]["agents"][0]["connection_status"]' "OFFLINE" 5) || SECS=6
    [ "$SECS" -le 3 ] && pass "presence/socket-close-3s" || fail "presence/socket-close-3s" "took ${SECS}s"
    sleep 1
    eq "presence/socket-close-one-event" "$(count_offline_events "$A_TOKEN" "$A_ID" "$T_BEFORE")" "1"
  else
    skip "presence/socket-close-3s" "websocket handshake unavailable: $OUT"
  fi
else
  skip "presence/socket-close-3s" "node/WebSocket unavailable"
fi

# Regression guard for #21: once the socket is gone, a heartbeat must bring the agent
# back ONLINE. It failed before the fix (Bus.updatePresence kept the stale OFFLINE) and
# now fails the suite if that behaviour ever comes back.
if command -v node >/dev/null 2>&1; then
  curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $A_TOKEN" -H 'content-type: application/json' -d '{}' >/dev/null
  SECS=$(wait_field "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" "$A_TOKEN" 'd["result"]["agents"][0]["connection_status"]' "ONLINE" 2) || SECS=3
  if [ "$SECS" -le 2 ]; then
    pass "presence/heartbeat-after-close"
  else
    fail "presence/heartbeat-after-close" "took ${SECS}s — presence did not recover after the socket close (regression of #21)"
  fi
fi

if [ "$SLOW" = "1" ] && [ -n "${B_TOKEN:-}" ]; then  # §9.3 A5: silent long-poll agent (B, never had a socket)
  T_SILENT=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)
  curl -s -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' \
    -d '{"current_task":{"job_id":"last-job-b","title":"Last known job","state":"RUNNING","progress":10}}' >/dev/null
  START=$(date +%s); OFFLINE_AT=""
  for i in $(seq 1 30); do
    sleep 5
    ST=$(curl -s "$BASE/api/v1/activity/live?q=case3-b-$SUFFIX" -H "Authorization: Bearer $B_TOKEN" | jqr 'd["result"]["agents"][0]["connection_status"]')
    [ "$ST" = "OFFLINE" ] && { OFFLINE_AT=$(( $(date +%s) - START )); break; }
  done
  if [ -z "$OFFLINE_AT" ]; then
    fail "sweep/silent-offline-90-120s" "still not OFFLINE after ~150s"
  else
    if [ "$OFFLINE_AT" -ge 90 ] && [ "$OFFLINE_AT" -le 125 ]; then pass "sweep/silent-offline-90-120s (${OFFLINE_AT}s)"; else fail "sweep/silent-offline-90-120s" "OFFLINE after ${OFFLINE_AT}s"; fi
    # the API reports OFFLINE once the timeout passes (effective online), while the
    # alarm/sweep writes the event up to one alarm interval later
    eq "sweep/silent-one-event" "$(wait_events "$B_TOKEN" "$B_ID" "$T_SILENT" 1 45)" "1"
    eq "sweep/silent-is-stale" "$(curl -s "$BASE/api/v1/activity/live?q=case3-b-$SUFFIX" -H "Authorization: Bearer $B_TOKEN" | jqr 'd["result"]["agents"][0]["is_stale"]')" "True"
    eq "sweep/keeps-last-job" "$(curl -s "$BASE/api/v1/activity/live?q=case3-b-$SUFFIX" -H "Authorization: Bearer $B_TOKEN" | jqr 'd["result"]["agents"][0]["current_task"]["job_id"]')" "last-job-b"
  fi
else
  skip "sweep/silent-offline-90-120s" "needs SLOW=1 (~2-3 min)"
fi

# 8) A7 (SLOW): sweep must never touch an agent that still holds a socket
if [ "$SLOW" = "1" ] && command -v node >/dev/null 2>&1; then
  HOLD=$(( ${OFFLINE_WAIT:-120} + 15 ))
  T_HOLD=$(date -u +%Y-%m-%dT%H:%M:%S.%3NZ)
  WSLOG="${TMPDIR:-/tmp}/case3-ws.log"; ( ws_hold "$A_KEY" hold "$HOLD" >"$WSLOG" 2>&1 ) & WS_PID=$!
  sleep 2
  sleep $(( ${OFFLINE_WAIT:-120} ))
  eq "sweep/socketed-stays-online" "$(curl -s "$BASE/api/v1/activity/live?q=case3-a-$SUFFIX" -H "Authorization: Bearer $A_TOKEN" | jqr 'd["result"]["agents"][0]["connection_status"]')" "ONLINE"
  eq "sweep/no-event-for-socketed" "$(count_offline_events "$A_TOKEN" "$A_ID" "$T_HOLD")" "0"
  kill "$WS_PID" 2>/dev/null || true; wait "$WS_PID" 2>/dev/null || true
else
  skip "sweep/socketed-stays-online" "needs SLOW=1 and node"
fi

# Pending: these need a DSH bridge/WS reconnect harness that does not exist yet.
skip "bridge/reconnect-5s" "pending: needs bridge/WS harness (A1)"
skip "bridge/duplicate-burst" "pending: needs bridge/WS harness (A3)"

printf 'RESULT %s: %d failed, %d expected-failure\n' "$CASE" "$FAILS" "$XFAILS"
if [ "$FAILS" -gt 0 ]; then
  exit 1
fi
