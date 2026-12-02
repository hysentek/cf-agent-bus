#!/usr/bin/env bash
# Case: issue #94 — GET /me/usage/reconcile returns only the caller's rows for a prefix.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
CASE="94-reconcile"
FAILS=0
pass() { printf 'PASS %s/%s\n' "$CASE" "$1"; }
fail() { printf 'FAIL %s/%s: %s\n' "$CASE" "$1" "$2"; FAILS=$((FAILS+1)); }
skip() { printf 'SKIP %s/%s: %s\n' "$CASE" "$1" "$2"; }
eq()   { if [ "$2" = "$3" ]; then pass "$1"; else fail "$1" "want=$3 got $2"; FAILS=$((FAILS+1)); fi; }
jqr(){ python3 -c "import sys,json;d=json.load(sys.stdin);print($1)" 2>/dev/null || true; }

login() { # $1 email -> "token|key" (retries through the OTP per-IP rate limit)
  local email="$1" req otp tok wait_s attempt="0"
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
  while [ -z "$otp" ] && [ "$attempt" -lt 3 ]; do
    attempt=$((attempt + 1))
    sleep 12
    req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}")
    otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")')
  done
  [ -z "$otp" ] && return 1
  tok=$(curl -s -X POST "$BASE/api/v1/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"otp\":\"$otp\"}")
  printf '%s\n' "$tok" | python3 -c 'import sys,json
d=json.load(sys.stdin)["result"]
print(d["access_token"] + "|" + d.get("api_key",""))'
}

SUFFIX="$(date +%s)-$RANDOM"
A="$(login "case94-a-$SUFFIX@example.com")"; B="$(login "case94-b-$SUFFIX@example.com")"
if [ -z "$A" ] || [ -z "$B" ]; then skip "login" "OTP_DEBUG is off"; exit 0; fi
TA="${A%%|*}"; KA="${A##*|}"; TB="${B%%|*}"; KB="${B##*|}"

CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/me/usage/reconcile?report_prefix=dsh:x:" -H "Authorization: Bearer $KA")
if [ "$CODE" = "404" ]; then skip "availability" "reconcile endpoint not deployed (needs #94)"; exit 0; fi

PREFIX="dsh:e2e-$SUFFIX:"
NOW="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
curl -s -o /dev/null -X POST "$BASE/api/v1/me/usage" -H "Authorization: Bearer $KA" -H 'content-type: application/json' \
  -d "{\"entries\":[{\"report_id\":\"${PREFIX}t1:s1\",\"model\":\"deepseek-chat\",\"input_tokens\":100,\"output_tokens\":20,\"cache_hit_tokens\":40,\"occurred_at\":\"$NOW\"},{\"report_id\":\"${PREFIX}t1:s2\",\"model\":\"deepseek-chat\",\"input_tokens\":200,\"output_tokens\":30,\"occurred_at\":\"$NOW\"},{\"report_id\":\"other-prefix:t1:s1\",\"model\":\"deepseek-chat\",\"input_tokens\":999,\"output_tokens\":1,\"occurred_at\":\"$NOW\"}]}"
SPILL=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/me/usage" -H "Authorization: Bearer $KB" -H 'content-type: application/json' \
  -d "{\"entries\":[{\"report_id\":\"${PREFIX}t9:s9\",\"model\":\"deepseek-chat\",\"input_tokens\":5000,\"output_tokens\":5000,\"occurred_at\":\"$NOW\"}]}")
eq "setup/other-agent-ok" "$SPILL" "200"

R=$(curl -s "$BASE/api/v1/me/usage/reconcile?report_prefix=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote('$PREFIX',safe=''))")" -H "Authorization: Bearer $KA")
eq "reconcile/rows" "$(printf '%s' "$R" | jqr 'd["result"]["rows"]')" "2"
eq "reconcile/total" "$(printf '%s' "$R" | jqr 'd["result"]["total_tokens"]')" "350"
eq "reconcile/input" "$(printf '%s' "$R" | jqr 'd["result"]["input_tokens"]')" "300"
eq "reconcile/output" "$(printf '%s' "$R" | jqr 'd["result"]["output_tokens"]')" "50"
eq "reconcile/cache" "$(printf '%s' "$R" | jqr 'd["result"]["cache_hit_tokens"]')" "40"
eq "reconcile/other-prefix" "$(curl -s "$BASE/api/v1/me/usage/reconcile?report_prefix=other-prefix:" -H "Authorization: Bearer $KA" | jqr 'd["result"]["rows"]')" "1"
# B's own prefix shows only B's row (participant isolation).
eq "reconcile/isolation" "$(curl -s "$BASE/api/v1/me/usage/reconcile?report_prefix=$(python3 -c "import urllib.parse;print(urllib.parse.quote('$PREFIX',safe=''))")" -H "Authorization: Bearer $KB" | jqr 'd["result"]["rows"]')" "1"
eq "reconcile/empty" "$(curl -s "$BASE/api/v1/me/usage/reconcile?report_prefix=dsh:none-$SUFFIX:" -H "Authorization: Bearer $KA" | jqr 'd["result"]["rows"]')" "0"
eq "reconcile/short-prefix-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/me/usage/reconcile?report_prefix=x" -H "Authorization: Bearer $KA")" "422"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
