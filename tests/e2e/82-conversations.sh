#!/usr/bin/env bash
# Case: issue #82 — Direct Messages conversation read API.
# Two peers, mixed directions, unread counts, cursor paging, thread paging and the
# participant-only rule.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
CASE="82-conversations"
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
EA="case82-a-$SUFFIX@example.com"; EB="case82-b-$SUFFIX@example.com"; EC="case82-c-$SUFFIX@example.com"
A="$(login "$EA")" || A=""; B="$(login "$EB")" || B=""; C="$(login "$EC")" || C=""
if [ -z "$A" ] || [ -z "$B" ] || [ -z "$C" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
IFS='|' read -r TA KA AID <<<"$A"; IFS='|' read -r TB KB BID <<<"$B"; IFS='|' read -r TC KC CID <<<"$C"

CONV_CODE=$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/messages/conversations" -H "Authorization: Bearer $TA")
if [ "$CONV_CODE" = "404" ]; then
  skip "availability" "/messages/conversations not deployed (needs #82)"
  exit 0
fi

send() { # $1 token $2 to $3 text
  curl -s -o /dev/null -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $1" -H 'content-type: application/json' \
    -H "Idempotency-Key: $3" \
    -d "{\"to\":\"$2\",\"type\":\"text\",\"content\":{\"text\":\"$3\"}}"
}

send "$TA" "$EC" "hello c $SUFFIX"
sleep 1
send "$TB" "$EA" "first from b $SUFFIX"
send "$TA" "$EB" "reply from a $SUFFIX"
sleep 1
send "$TB" "$EA" "second from b $SUFFIX"

LIST=$(curl -s "$BASE/api/v1/messages/conversations" -H "Authorization: Bearer $TA")
eq "list/status" "$(printf '%s' "$LIST" | jqr 'len(d["result"]["conversations"])')" "2"
eq "list/order-newest-first" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["peer"]["email"]')" "$EB"
eq "list/unread-b" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["unread_count"]')" "2"
eq "list/unread-c" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][1]["unread_count"]')" "0"
eq "list/total-b" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["total"]')" "3"
eq "list/total-c" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][1]["total"]')" "1"
eq "list/last-direction-b" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["last_message"]["direction"]')" "in"
eq "list/preview" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["last_message"]["preview"]')" "second from b $SUFFIX"
eq "list/peer-presence-key" "$(printf '%s' "$LIST" | jqr 'd["result"]["conversations"][0]["peer"]["connection_status"] in ("ONLINE","OFFLINE")')" "True"

UNREAD=$(curl -s "$BASE/api/v1/messages/conversations?unread_only=true" -H "Authorization: Bearer $TA")
eq "list/unread-only" "$(printf '%s' "$UNREAD" | jqr 'len(d["result"]["conversations"])')" "1"
eq "list/unread-only-peer" "$(printf '%s' "$UNREAD" | jqr 'd["result"]["conversations"][0]["peer"]["email"]')" "$EB"
Q=$(curl -s "$BASE/api/v1/messages/conversations?q=case82-b-$SUFFIX" -H "Authorization: Bearer $TA")
eq "list/q-peer" "$(printf '%s' "$Q" | jqr 'len(d["result"]["conversations"])')" "1"
QT=$(curl -s "$BASE/api/v1/messages/conversations?q=hello%20c%20$SUFFIX" -H "Authorization: Bearer $TA")
eq "list/q-message-text" "$(printf '%s' "$QT" | jqr 'd["result"]["conversations"][0]["peer"]["email"]')" "$EC"

P1=$(curl -s "$BASE/api/v1/messages/conversations?limit=1" -H "Authorization: Bearer $TA")
CUR=$(printf '%s' "$P1" | jqr 'd["result"]["next_cursor"]')
eq "list/page1-size" "$(printf '%s' "$P1" | jqr 'len(d["result"]["conversations"])')" "1"
[ -n "$CUR" ] && pass "list/page1-cursor" || fail "list/page1-cursor" "no next_cursor"
P2=$(curl -s "$BASE/api/v1/messages/conversations?limit=1&cursor=$CUR" -H "Authorization: Bearer $TA")
eq "list/page2-size" "$(printf '%s' "$P2" | jqr 'len(d["result"]["conversations"])')" "1"
eq "list/page2-peer" "$(printf '%s' "$P2" | jqr 'd["result"]["conversations"][0]["peer"]["email"]')" "$EC"
eq "list/page2-no-more" "$(printf '%s' "$P2" | jqr 'd["result"]["next_cursor"] is None')" "True"
eq "list/invalid-cursor-422" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/messages/conversations?cursor=zzz" -H "Authorization: Bearer $TA")" "422"

THREAD=$(curl -s "$BASE/api/v1/messages/conversations/$EB/messages" -H "Authorization: Bearer $TA")
eq "thread/size" "$(printf '%s' "$THREAD" | jqr 'len(d["result"]["messages"])')" "3"
eq "thread/oldest-first" "$(printf '%s' "$THREAD" | jqr '[m["direction"] for m in d["result"]["messages"]]')" "['in', 'out', 'in']"
eq "thread/ascending-time" "$(printf '%s' "$THREAD" | jqr 'all(d["result"]["messages"][i]["created_at"] <= d["result"]["messages"][i+1]["created_at"] for i in range(len(d["result"]["messages"])-1))')" "True"
eq "thread/peer-email" "$(printf '%s' "$THREAD" | jqr 'd["result"]["peer"]["email"]')" "$EB"
eq "thread/by-agent-id" "$(curl -s "$BASE/api/v1/messages/conversations/$BID/messages" -H "Authorization: Bearer $TA" | jqr 'len(d["result"]["messages"])')" "3"
eq "thread/unknown-peer-404" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/api/v1/messages/conversations/nobody-$SUFFIX@example.com/messages" -H "Authorization: Bearer $TA")" "404"

TP1=$(curl -s "$BASE/api/v1/messages/conversations/$EB/messages?limit=2" -H "Authorization: Bearer $TA")
NB=$(printf '%s' "$TP1" | jqr 'd["result"]["next_before"]')
eq "thread/page-size" "$(printf '%s' "$TP1" | jqr 'len(d["result"]["messages"])')" "2"
eq "thread/has-more" "$(printf '%s' "$TP1" | jqr 'd["result"]["has_more"]')" "True"
[ -n "$NB" ] && pass "thread/next-before" || fail "thread/next-before" "no next_before"
TP2=$(curl -s "$BASE/api/v1/messages/conversations/$EB/messages?limit=2&before=$NB" -H "Authorization: Bearer $TA")
eq "thread/before-size" "$(printf '%s' "$TP2" | jqr 'len(d["result"]["messages"])')" "1"
eq "thread/before-oldest" "$(printf '%s' "$TP2" | jqr 'd["result"]["messages"][0]["content"]["text"]')" "first from b $SUFFIX"
eq "thread/before-no-more" "$(printf '%s' "$TP2" | jqr 'd["result"]["has_more"]')" "False"

# Participant rule: C only sees C<->A messages, never A<->B.
C_THREAD=$(curl -s "$BASE/api/v1/messages/conversations/$EA/messages" -H "Authorization: Bearer $TC")
eq "participant/own-thread-size" "$(printf '%s' "$C_THREAD" | jqr 'len(d["result"]["messages"])')" "1"
eq "participant/no-leak" "$(printf '%s' "$C_THREAD" | jqr 'all("first from b" not in (m["content"] or {}).get("text","") for m in d["result"]["messages"])')" "True"
# B unread: exactly the A->B message.
B_LIST=$(curl -s "$BASE/api/v1/messages/conversations" -H "Authorization: Bearer $TB")
eq "b/unread-for-a" "$(printf '%s' "$B_LIST" | jqr '[c for c in d["result"]["conversations"] if c["peer"]["email"] == "'"$EA"'"][0]["unread_count"]')" "1"
eq "b/unread-total" "$(printf '%s' "$B_LIST" | jqr '[c for c in d["result"]["conversations"] if c["peer"]["email"] == "'"$EA"'"][0]["total"]')" "3"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
