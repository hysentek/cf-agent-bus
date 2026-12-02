#!/usr/bin/env bash
# Case: issue #52 — the task-history API must never hide a missing migration behind empty data.
# Drops `agent_tasks` (and its d1_migrations row) in the LOCAL database only, checks the 503
# `schema_not_ready` contract on reads + the write path + /health/ready, then restores it.
#
# Runs last among the task cases (alphabetical discovery) and restores the table in a trap.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CASE="52-schema-guard"
FAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
skip() { printf 'SKIP %s/%s: %s\n' "$CASE" "$1" "$2"; }
eq()   { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "want=$3 got $2"; fi; }

jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() { # $1 = email -> prints "token|agent_id"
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
print(d["access_token"] + "|" + d["user"]["agent_id"])'
}

SUFFIX="$(date +%s)-$RANDOM"
LOGIN="$(login "case52-$SUFFIX@example.com")" || LOGIN=""
if [ -z "$LOGIN" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
TOKEN="${LOGIN%%|*}"
AID="${LOGIN##*|}"

# Only run against a worker started by tests/local-e2e.sh (it owns the local D1).
if [ "$(printf '%s' "$BASE" | python3 -c 'import sys,urllib.parse as u;h=u.urlparse(sys.stdin.read().strip()).hostname or "";print("local" if h in ("127.0.0.1","localhost","::1") else "remote")')" != "local" ]; then
  skip "local-only" "refusing to drop a table on a non-loopback BASE"
  exit 0
fi

restore_schema() {
  # Rebuild the task/usage tables from their migrations. Migrations after 0004 ALTER these
  # tables, so the rows of every migration from 0004 on must be cleared and the tables dropped;
  # otherwise a recreated table would be missing columns added later (#104 `workspace`).
  (cd "$ROOT" && pnpm --filter @hysen/worker exec wrangler d1 execute hysen-agent-bus --local \
    --command "DROP TABLE IF EXISTS agent_tasks; DROP TABLE IF EXISTS agent_usage; DELETE FROM d1_migrations WHERE name >= '0004_agent_tasks.sql'" >/dev/null 2>&1) || true
  (cd "$ROOT" && pnpm --filter @hysen/worker db:migrate:local >/dev/null 2>&1) || true
}
trap restore_schema EXIT

if [ "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats" -H "Authorization: Bearer $TOKEN")" != "200" ]; then
  skip "availability" "/tasks/stats not deployed (needs #27 + #28)"
  exit 0
fi

# 1) Baseline: schema present → healthy contract.
eq "baseline/stats-200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats" -H "Authorization: Bearer $TOKEN")" "200"
eq "baseline/health-200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health/ready")" "200"

# 2) Remove the table + its migration marker from the LOCAL database.
DROP_OUT=$(cd "$ROOT" && pnpm --filter @hysen/worker exec wrangler d1 execute hysen-agent-bus --local \
  --command "DROP TABLE IF EXISTS agent_tasks; DELETE FROM d1_migrations WHERE name = '0004_agent_tasks.sql'" 2>&1)
if printf '%s' "$DROP_OUT" | grep -qiE "error|failed"; then
  fail "setup/drop-table" "$(printf '%s' "$DROP_OUT" | tail -2 | tr '\n' ' ')"
else
  pass "setup/drop-table"
fi

# 3) Reads: 503 schema_not_ready, never empty data.
STATS=$(curl -s -w '\n%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats" -H "Authorization: Bearer $TOKEN")
STATS_CODE=$(printf '%s' "$STATS" | tail -1); STATS_BODY=$(printf '%s' "$STATS" | sed '$d')
eq "missing-table/stats-503" "$STATS_CODE" "503"
eq "missing-table/error-code" "$(printf '%s' "$STATS_BODY" | jqr 'd["errors"][0]["code"]')" "schema_not_ready"
LIST=$(curl -s -w '\n%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks" -H "Authorization: Bearer $TOKEN")
eq "missing-table/list-503" "$(printf '%s' "$LIST" | tail -1)" "503"
eq "missing-table/list-code" "$(printf '%s' "$LIST" | sed '$d' | jqr 'd["errors"][0]["code"]')" "schema_not_ready"
eq "missing-table/detail-503" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/tasks/anything" -H "Authorization: Bearer $TOKEN")" "503"

# 4) Agent card keeps rendering with task_counts: null.
eq "missing-table/agent-200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID" -H "Authorization: Bearer $TOKEN")" "200"
eq "missing-table/task-counts-null" "$(curl -s "$BASE/api/v1/activity/agents/$AID" -H "Authorization: Bearer $TOKEN" | jqr 'd["result"]["task_counts"] is None')" "True"

# 5) /health/ready degrades on the schema check and the write path fails clearly.
READY=$(curl -s -w '\n%{http_code}' "$BASE/health/ready")
eq "missing-table/health-503" "$(printf '%s' "$READY" | tail -1)" "503"
eq "missing-table/health-schema-degraded" "$(printf '%s' "$READY" | sed '$d' | jqr 'd["checks"]["schema"]["status"]')" "degraded"
WRITE=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/v1/presence/heartbeat" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"current_task":{"job_id":"#52","title":"schema guard probe"}}')
eq "missing-table/report-503" "$(printf '%s' "$WRITE" | tail -1)" "503"
eq "missing-table/report-code" "$(printf '%s' "$WRITE" | sed '$d' | jqr 'd["errors"][0]["code"]')" "schema_not_ready"

# 6) Restore the migration and confirm the API recovers without a restart.
restore_schema
eq "restored/stats-200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/activity/agents/$AID/tasks/stats" -H "Authorization: Bearer $TOKEN")" "200"
eq "restored/health-200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/health/ready")" "200"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
