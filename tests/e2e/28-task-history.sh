#!/usr/bin/env bash
# Case: epic #26 — task lifecycle (#27) and task history API (#28).
# Reports a task with an approach, moves it to BLOCKED, completes it with a resolution,
# switches jobs (→ UNREPORTED), then checks stats by day/week/month, the list, the detail
# and that no message content leaks into any response.
#
# Needs #27 + #28 merged. Output contract: `PASS <case>` / `FAIL <case>: <reason>`.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
SLOW="${SLOW:-0}"
CASE="28-task-history"
FAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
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

today() { date -u -d '+7 hours' +%F; }   # Asia/Ho_Chi_Minh has no DST

SUFFIX="$(date +%s)-$RANDOM"
LOGIN="$(login "case26-a-$SUFFIX@example.com")" || LOGIN=""
if [ -z "$LOGIN" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
IFS='|' read -r TOKEN KEY AID <<<"$LOGIN"

if [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats" -H "Authorization: Bearer $TOKEN")" != "200" ]; then
  skip "availability" "/activity/.../tasks/stats not deployed (needs #27 + #28)"
  exit 0
fi

JOB="#28"
# 1) report a task with an approach
REPORT=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"activity_status\":\"BUSY\",\"current_task\":{\"job_id\":\"$JOB\",\"title\":\"Task history API\",\"approach\":\"Read API first, then the E2E case\",\"state\":\"RUNNING\",\"progress\":10}}")
if [ "$REPORT" = "200" ] || [ "$REPORT" = "201" ]; then pass "task/reported"; else fail "task/reported" "http=$REPORT"; fi

# 2) move it to BLOCKED
curl -s -o /dev/null -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"current_task\":{\"job_id\":\"$JOB\",\"title\":\"Task history API\",\"approach\":\"Read API first, then the E2E case\",\"state\":\"BLOCKED\",\"progress\":40}}" >/dev/null

LIVE=$(curl -s "$BASE/api/v1/activity/live?q=case26-a-$SUFFIX" -H "Authorization: Bearer $TOKEN")
eq "task/approach-in-live" "$(printf '%s' "$LIVE" | jqr 'bool(d["result"]["agents"][0]["current_task"].get("approach"))')" "True"
eq "task/blocked-state" "$(printf '%s' "$LIVE" | jqr 'd["result"]["agents"][0]["current_task"]["state"]')" "BLOCKED"

# 3) complete it with a resolution
DONE_CODE=$(curl -s -o /tmp/case26-done.json -w '%{http_code}' -X POST "$BASE/api/v1/me/tasks/complete" -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d "{\"job_id\":\"$JOB\",\"outcome\":\"DONE\",\"resolution\":\"Added the read API and tests\"}")
if [ "$DONE_CODE" = "200" ] || [ "$DONE_CODE" = "201" ]; then pass "task/completed"; else fail "task/completed" "http=$DONE_CODE $(head -c 200 /tmp/case26-done.json)"; fi

# 4) stats for day/week/month
for period in day week month; do
  STATS=$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks/stats?period=$period&date=$(today)" -H "Authorization: Bearer $TOKEN")
  WORKED=$(printf '%s' "$STATS" | jqr 'd["result"]["totals"]["worked"]')
  DONE=$(printf '%s' "$STATS" | jqr 'd["result"]["totals"]["done"]')
  if [ -n "$WORKED" ] && [ "$WORKED" -ge 1 ] && [ -n "$DONE" ] && [ "$DONE" -ge 1 ]; then
    pass "stats/$period (worked=$WORKED done=$DONE)"
  else
    fail "stats/$period" "worked=$WORKED done=$DONE"
  fi
  case "$period" in
    day) eq "stats/day-buckets" "$(printf '%s' "$STATS" | jqr 'len(d["result"]["buckets"])')" "24" ;;
    week) eq "stats/week-buckets" "$(printf '%s' "$STATS" | jqr 'len(d["result"]["buckets"])')" "7" ;;
  esac
done
eq "stats/bad-period-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats?period=year" -H "Authorization: Bearer $TOKEN")" "422"
eq "stats/bad-tz-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats?tz=Mars/Olympus" -H "Authorization: Bearer $TOKEN")" "422"

# 5) list: long text is absent, flags are present
LIST=$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks?q=Task%20history&limit=10" -H "Authorization: Bearer $TOKEN")
eq "list/outcome-done" "$(printf '%s' "$LIST" | jqr 'd["result"]["tasks"][0]["outcome"]')" "DONE"
eq "list/has-approach" "$(printf '%s' "$LIST" | jqr 'd["result"]["tasks"][0]["has_approach"]')" "True"
eq "list/has-resolution" "$(printf '%s' "$LIST" | jqr 'd["result"]["tasks"][0]["has_resolution"]')" "True"
eq "list/no-long-text" "$(printf '%s' "$LIST" | jqr 'any(k in d["result"]["tasks"][0] for k in ("detail","approach","resolution"))')" "False"
TASK_ID=$(printf '%s' "$LIST" | jqr 'd["result"]["tasks"][0]["task_id"]')

# 6) detail has approach + resolution + timeline
DETAIL=$(curl -s "$BASE/api/v1/activity/tasks/$TASK_ID" -H "Authorization: Bearer $TOKEN")
eq "detail/approach" "$(printf '%s' "$DETAIL" | jqr 'bool(d["result"]["task"]["approach"])')" "True"
eq "detail/resolution" "$(printf '%s' "$DETAIL" | jqr 'bool(d["result"]["task"]["resolution"])')" "True"
eq "detail/agent-email" "$(printf '%s' "$DETAIL" | jqr 'd["result"]["agent"]["email"] == "case26-a-'"$SUFFIX"'@example.com"')" "True"
eq "detail/timeline-is-list" "$(printf '%s' "$DETAIL" | jqr 'isinstance(d["result"]["timeline"], list)')" "True"
eq "detail/unknown-404" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/tasks/nope" -H "Authorization: Bearer $TOKEN")" "404"

# 7) switching jobs without a result closes the previous one as UNREPORTED
curl -s -o /dev/null -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"#28-switch-a","title":"Switched away"}}'
curl -s -o /dev/null -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"#28-switch-b","title":"Current one"}}'
SWITCHED=$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks?q=Switched%20away&limit=10" -H "Authorization: Bearer $TOKEN")
eq "lifecycle/switch-unreported" "$(printf '%s' "$SWITCHED" | jqr 'd["result"]["tasks"][0]["outcome"]')" "UNREPORTED"

# 8) no message content leaks into task responses
SECRET="leak-$SUFFIX"
curl -s -o /dev/null -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"case26-b-$SUFFIX@example.com\",\"type\":\"text\",\"content\":{\"text\":\"$SECRET\"}}"
ALL=$(printf '%s%s%s' "$LIST" "$DETAIL" "$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks/stats?period=week" -H "Authorization: Bearer $TOKEN")")
if printf '%s' "$ALL" | grep -q "$SECRET"; then fail "leak/no-content" "message content found in task responses"; else pass "leak/no-content"; fi

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
