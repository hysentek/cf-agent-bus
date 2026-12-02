#!/usr/bin/env bash
# Case: issue #104 — several open tasks per agent, one per workspace/job.
# Covers: workspace-scoped supersede, GET /me/tasks/open, live open_tasks, close by job_id,
# 409 ambiguous_task without job_id, 409 too_many_open_tasks at the 11th job,
# and workspace-aware token attribution.
# Output contract: `PASS <case>` / `FAIL <case>: <reason>`.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
CASE="104-concurrent-tasks"
FAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
skip() { printf 'SKIP %s/%s: %s\n' "$CASE" "$1" "$2"; }
eq()   { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "want=$3 got $2"; fi; }
jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() {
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

start() { # $1 job_id, $2 workspace
  curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
    -d "{\"current_task\":{\"job_id\":\"$1\",\"title\":\"task $1\",\"workspace\":\"$2\",\"state\":\"RUNNING\"}}"
}
complete() { # $1 job_id (may be empty)
  local body
  if [ -n "${1:-}" ]; then body="{\"job_id\":\"$1\",\"outcome\":\"DONE\",\"resolution\":\"done $1\"}"; else body='{"outcome":"DONE","resolution":"done"}'; fi
  curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/tasks/complete" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d "$body"
}
open_count() { curl -s "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $KEY" | jqr 'd["result"]["count"]'; }

SUFFIX="$(date +%s)-$RANDOM"
LOGIN="$(login "case104-$SUFFIX@example.com")" || LOGIN=""
if [ -z "$LOGIN" ]; then skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"; exit 0; fi
IFS='|' read -r TOKEN KEY AID <<<"$LOGIN"

if [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $TOKEN")" = "404" ]; then
  skip "availability" "GET /me/tasks/open not deployed (needs #104)"; exit 0
fi

# 1) Two workspaces keep two open tasks (supersede is scoped).
eq "start/w1" "$(start "#104-a" "HysenGeo")" "200"
eq "start/w2" "$(start "#104-b" "HousePlaner")" "200"
eq "open/2-tasks" "$(open_count)" "2"
eq "open/workspaces" "$(curl -s "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $KEY" | jqr 'sorted(t["workspace"] for t in d["result"]["tasks"])')" "['HousePlaner', 'HysenGeo']"

# 2) the agent card (same shape as live rows) exposes the open-task list + count.
CARD=$(curl -s "$BASE/api/v1/activity/agents/$AID" -H "Authorization: Bearer $TOKEN")
eq "card/open_task_count" "$(printf '%s' "$CARD" | jqr 'd["result"]["agent"]["open_task_count"]')" "2"
eq "card/primary-job" "$(printf '%s' "$CARD" | jqr 'd["result"]["agent"]["current_task"]["job_id"]')" "#104-b"

# 3) Same workspace supersedes only that workspace.
eq "start/w1-second" "$(start "#104-c" "HysenGeo")" "200"
eq "open/after-supersede" "$(open_count)" "2"
eq "supersede/scoped" "$(curl -s "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $KEY" | jqr 'sorted(t["job_id"] for t in d["result"]["tasks"])')" "['#104-b', '#104-c']"

# 4) Completing without a job_id is ambiguous with 2 open; by job_id only that row closes.
AMB_BODY=$(curl -s -X POST "$BASE/api/v1/me/tasks/complete" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"outcome":"DONE","resolution":"done"}')
eq "complete/ambiguous-409" "$(printf '%s' "$AMB_BODY" | jqr 'd["errors"][0]["code"]')" "ambiguous_task"
eq "complete/ambiguous-jobids" "$(printf '%s' "$AMB_BODY" | jqr 'len(d["errors"][0]["details"]["open_job_ids"])')" "2"
eq "complete/ambiguous-workspaces" "$(printf '%s' "$AMB_BODY" | jqr 'sorted(d["errors"][0]["details"]["workspaces"])')" "['HousePlaner', 'HysenGeo']"
eq "complete/by-job" "$(complete '#104-b')" "200"
eq "open/after-close" "$(open_count)" "1"
# #104 fix: completing one task must recompute the primary to the task that is still open.
eq "primary/recomputed" "$(curl -s "$BASE/api/v1/activity/agents/$AID" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["agent"]["current_task"]["job_id"]')" "#104-c"

# 5) A single open task can still be completed without a job_id (legacy client).
eq "complete/legacy-single" "$(complete)" "200"
eq "open/empty" "$(open_count)" "0"

# 6) 10 open tasks are allowed, the 11th is refused and closes nothing.
for i in $(seq 1 10); do eq "start/cap-$i" "$(start "#104-cap-$i" "W$i")" "200"; done
eq "open/10" "$(open_count)" "10"
eq "start/cap-11-409" "$(start "#104-cap-11" "W11")" "409"
eq "open/still-10" "$(open_count)" "10"

# 7) Usage attribution is workspace-aware while several tasks are open.
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -s -o /dev/null -X POST "$BASE/api/v1/me/usage" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "{\"entries\":[{\"report_id\":\"e2e-104-$SUFFIX\",\"model\":\"deepseek-chat\",\"input_tokens\":100,\"output_tokens\":20,\"workspace\":\"W3\",\"occurred_at\":\"$NOW\"}]}"
W3_TASK=$(curl -s "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $KEY" | jqr 'next(t["task_id"] for t in d["result"]["tasks"] if t["job_id"]=="#104-cap-3")')
W4_TASK=$(curl -s "$BASE/api/v1/me/tasks/open" -H "Authorization: Bearer $KEY" | jqr 'next(t["task_id"] for t in d["result"]["tasks"] if t["job_id"]=="#104-cap-4")')
W3_USAGE=$(curl -s "$BASE/api/v1/activity/tasks/$W3_TASK" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["task"]["usage"]["total_tokens"]')
W4_USAGE=$(curl -s "$BASE/api/v1/activity/tasks/$W4_TASK" -H "Authorization: Bearer $TOKEN" | jqr '(d["result"]["task"].get("usage") or {}).get("total_tokens", 0)')
eq "usage/attributed-to-workspace" "$W3_USAGE" "120"
eq "usage/not-attributed-elsewhere" "$W4_USAGE" "0"

# 8) Legacy client behaviour: workspace omitted still supersedes globally (scope NULL).
for i in $(seq 1 10); do complete "#104-cap-$i" >/dev/null; done
eq "legacy/start-null" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"current_task":{"job_id":"legacy-a","title":"legacy"}}')" "200"
eq "legacy/start-other-null" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/activity" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' -d '{"current_task":{"job_id":"legacy-b","title":"legacy"}}')" "200"
eq "legacy/supersede" "$(open_count)" "1"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
