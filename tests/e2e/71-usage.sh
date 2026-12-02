#!/usr/bin/env bash
# Case: issue #71 — DeepSeek token usage read API (per-agent stats, org-wide total, per-task).
# Needs #70 (POST /me/usage + migration 0005); SKIPs cleanly when the write endpoint is absent.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
CASE="71-usage"
FAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
skip() { printf 'SKIP %s/%s: %s\n' "$CASE" "$1" "$2"; }
eq()   { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "want=$3 got $2"; fi; }
jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() { # $1 = email -> "token|apikey|agent_id"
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
  printf '%s\n' "$tok" | python3 -c 'import sys,json
d=json.load(sys.stdin)["result"]
print(d["access_token"], d.get("api_key",""), d["user"]["agent_id"], sep="|")'
}

SUFFIX="$(date +%s)-$RANDOM"
LOGIN="$(login "case71-$SUFFIX@example.com")" || LOGIN=""
if [ -z "$LOGIN" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
IFS='|' read -r TOKEN KEY AID <<<"$LOGIN"

# Probe with a GET so the check itself does not write usage rows.
PROBE=$(curl -s -w '\n%{http_code}' "$BASE/api/v1/activity/agents/$AID/usage/stats" -H "Authorization: Bearer $TOKEN")
PROBE_CODE=$(printf '%s' "$PROBE" | tail -1)
if [ "$PROBE_CODE" = "404" ]; then
  skip "availability" "usage routes not deployed (needs #70 + #71)"
  exit 0
fi
if [ "$PROBE_CODE" = "503" ] && [ "$(printf '%s' "$PROBE" | sed '$d' | jqr 'd["errors"][0]["code"]')" = "schema_not_ready" ]; then
  skip "availability" "migration 0005 not applied (needs #70)"
  exit 0
fi

# Report two calls today (input 1200 + output 300, input 800 + output 200) and one under a task.
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -s -o /dev/null -X POST "$BASE/api/v1/me/usage" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"entries\":[{\"report_id\":\"e2e-71-a-$SUFFIX\",\"model\":\"deepseek-chat\",\"input_tokens\":1200,\"output_tokens\":300,\"cache_hit_tokens\":900,\"reasoning_tokens\":0,\"occurred_at\":\"$NOW\"},{\"report_id\":\"e2e-71-b-$SUFFIX\",\"model\":\"deepseek-chat\",\"input_tokens\":800,\"output_tokens\":200,\"cache_hit_tokens\":0,\"reasoning_tokens\":50,\"occurred_at\":\"$NOW\"}]}"
EXPECTED=2500

# Attribution must be deterministic (#97): a unique job_id per run — a fixed "#71" can match an
# open task left by a previous run on the persisted local D1 — and an occurred_at inside that
# task's window. The retry below also covers a D1 hiccup after the 52-schema-guard migration.
JOB="#71-e2e-$SUFFIX"
TID=""
for attempt in 1 2 3 4 5; do
  curl -s -o /dev/null -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d "{\"current_task\":{\"job_id\":\"$JOB\",\"title\":\"Token usage read API ($SUFFIX)\",\"approach\":\"Read API on agent_usage\"}}"
  TID=$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks?limit=100" -H "Authorization: Bearer $TOKEN" \
    | JOB="$JOB" python3 -c 'import sys,json,os
try: rows=json.load(sys.stdin)["result"]["tasks"]
except Exception: raise SystemExit
print(next((r["task_id"] for r in rows if r.get("job_id") == os.environ["JOB"]), ""))' 2>/dev/null)
  [ -n "$TID" ] && break
  sleep 2
done
if [ -z "$TID" ]; then fail "task/created" "could not find task with job_id=$JOB"; else pass "task/created"; fi
OCCURRED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -s -o /dev/null -X POST "$BASE/api/v1/me/usage" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"entries\":[{\"report_id\":\"e2e-71-c-$SUFFIX\",\"model\":\"deepseek-reasoner\",\"input_tokens\":100,\"output_tokens\":400,\"reasoning_tokens\":300,\"job_id\":\"$JOB\",\"occurred_at\":\"$OCCURRED\"}]}"
EXPECTED=$((EXPECTED + 500))

STATS=$(curl -s "$BASE/api/v1/activity/agents/$AID/usage/stats?period=day" -H "Authorization: Bearer $TOKEN")
eq "stats/total" "$(printf '%s' "$STATS" | jqr 'd["result"]["totals"]["total_tokens"]')" "$EXPECTED"
eq "stats/buckets-sum" "$(printf '%s' "$STATS" | jqr 'sum(b["total_tokens"] for b in d["result"]["buckets"])')" "$EXPECTED"
eq "stats/input-output-split" "$(printf '%s' "$STATS" | jqr 'd["result"]["totals"]["input_tokens"] + d["result"]["totals"]["output_tokens"] == d["result"]["totals"]["total_tokens"]')" "True"
eq "stats/cache-subset" "$(printf '%s' "$STATS" | jqr 'd["result"]["totals"]["cache_hit_tokens"] <= d["result"]["totals"]["input_tokens"]')" "True"
eq "stats/by-model" "$(printf '%s' "$STATS" | jqr 'sorted((m["model"], m["total_tokens"]) for m in d["result"]["by_model"]) == [("deepseek-chat", 2500), ("deepseek-reasoner", 500)]')" "True"
eq "stats/week-total" "$(curl -s "$BASE/api/v1/activity/agents/$AID/usage/stats?period=week" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["totals"]["total_tokens"]')" "$EXPECTED"
eq "stats/bad-period-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/usage/stats?period=year" -H "Authorization: Bearer $TOKEN")" "422"
eq "stats/bad-tz-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/usage/stats?tz=Mars/Olympus" -H "Authorization: Bearer $TOKEN")" "422"
eq "stats/unknown-agent-404" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/00000000-0000-0000-0000-000000000000/usage/stats" -H "Authorization: Bearer $TOKEN")" "404"

# Org-wide summary on Live Activity and per-agent counts on the agent card.
LIVE_TOKENS=""
for attempt in 1 2 3; do
  LIVE_TOKENS=$(curl -s "$BASE/api/v1/activity/live" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["summary"]["tokens"]["all_time"]')
  [ -n "$LIVE_TOKENS" ] && break
  sleep 2
done
if [ -n "$LIVE_TOKENS" ] && [ "$LIVE_TOKENS" -ge "$EXPECTED" ]; then pass "live/org-all-time ($LIVE_TOKENS)"; else fail "live/org-all-time" "got=$LIVE_TOKENS want>=$EXPECTED"; fi
COUNTS=$(curl -s "$BASE/api/v1/activity/agents/$AID" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["usage_counts"]["today"]')
eq "agent/usage-counts-today" "$COUNTS" "$EXPECTED"

# Per-task attribution asserted on the task resolved above (never on list position).
TASK_ROW=$(curl -s "$BASE/api/v1/activity/agents/$AID/tasks?limit=100" -H "Authorization: Bearer $TOKEN" \
  | TID="$TID" python3 -c 'import sys,json,os
rows=json.load(sys.stdin)["result"]["tasks"]
print(json.dumps(next((r for r in rows if r["task_id"] == os.environ["TID"]), {})))' 2>/dev/null)
eq "task/job-id" "$(printf '%s' "$TASK_ROW" | jqr 'd.get("job_id")')" "$JOB"
eq "task/list-total-tokens" "$(printf '%s' "$TASK_ROW" | jqr 'd.get("total_tokens")')" "500"
eq "task/detail-usage" "$(curl -s "$BASE/api/v1/activity/tasks/$TID" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["task"]["usage"]["total_tokens"]')" "500"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
