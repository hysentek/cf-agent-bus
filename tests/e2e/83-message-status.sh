#!/usr/bin/env bash
# Case: issue #83 — sender status notifications + bulk conversation read + in_reply_to.
# Two WebSocket clients (A sender, B recipient): A must receive DELIVERED/READ message.status
# frames with peer info, message.sent on create, and a bulk read of N unread messages must
# return {updated:N}, emit N events and be idempotent on the second call.
set -uo pipefail
BASE="${BASE:-http://127.0.0.1:8787}"
CASE="83-message-status"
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
m=re.search(r"wait (\d+)s",(d.get("errors") or [{}])[0].get("message") or "")
print(m.group(1) if m else "")' 2>/dev/null || true)
    [ -n "$wait_s" ] && { sleep $((wait_s + 1)); req=$(curl -s -X POST "$BASE/api/v1/auth/request-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\"}"); otp=$(printf '%s' "$req" | jqr 'd["result"].get("debug_otp","")'); }
  fi
  [ -z "$otp" ] && return 1
  tok=$(curl -s -X POST "$BASE/api/v1/auth/verify-otp" -H 'content-type: application/json' -d "{\"email\":\"$email\",\"otp\":\"$otp\"}")
  printf '%s\n' "$tok" | python3 -c 'import sys,json;d=json.load(sys.stdin)["result"];print(d["access_token"]+"|"+d["user"]["agent_id"])'
}

S="$(date +%s)-$RANDOM"
A_EMAIL="case83a-$S@example.com"; B_EMAIL="case83b-$S@example.com"
A_LOGIN="$(login "$A_EMAIL")" || A_LOGIN=""
B_LOGIN="$(login "$B_EMAIL")" || B_LOGIN=""
if [ -z "$A_LOGIN" ] || [ -z "$B_LOGIN" ]; then
  skip "login" "OTP_DEBUG is off — run through tests/local-e2e.sh"
  exit 0
fi
A_TOKEN="${A_LOGIN%%|*}"; A_ID="${A_LOGIN##*|}"
B_TOKEN="${B_LOGIN%%|*}"; B_ID="${B_LOGIN##*|}"
TMP="$(mktemp -d)"; A_OUT="$TMP/a.frames"; B_OUT="$TMP/b.frames"
: >"$A_OUT"; : >"$B_OUT"
WS_PIDS=()
cleanup() { for p in "${WS_PIDS[@]:-}"; do kill "$p" 2>/dev/null || true; done; rm -rf "$TMP"; }
trap cleanup EXIT

cat >"$TMP/listen.mjs" <<'JS'
import fs from "node:fs";
const [base, token, out] = process.argv.slice(2);
const ws = new WebSocket(`${base.replace(/^http/, "ws")}/api/v1/connect?access_token=${encodeURIComponent(token)}`);
ws.addEventListener("open", () => fs.appendFileSync(out, '{"event":"ws-open"}\n'));
ws.addEventListener("message", (e) => fs.appendFileSync(out, String(e.data) + "\n"));
ws.addEventListener("error", () => { fs.appendFileSync(out, '{"event":"ws-error"}\n'); process.exit(1); });
setTimeout(() => { ws.close(); process.exit(0); }, 60000);
JS
if ! command -v node >/dev/null 2>&1; then
  skip "websocket" "node not available"
  exit 0
fi
node "$TMP/listen.mjs" "$BASE" "$A_TOKEN" "$A_OUT" & WS_PIDS+=($!)
node "$TMP/listen.mjs" "$BASE" "$B_TOKEN" "$B_OUT" & WS_PIDS+=($!)
for _ in $(seq 1 40); do
  if grep -q '"ws-open"' "$A_OUT" 2>/dev/null && grep -q '"ws-open"' "$B_OUT" 2>/dev/null; then break; fi
  sleep 0.25
done
if ! grep -q '"ws-open"' "$A_OUT" 2>/dev/null || ! grep -q '"ws-open"' "$B_OUT" 2>/dev/null; then
  skip "websocket" "cannot open both sockets"
  exit 0
fi
pass "setup/two-sockets"

send() { # $1 token $2 to $3 text; prints message_id
  curl -s -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $1" -H 'content-type: application/json' \
    -d "{\"to\":\"$2\",\"type\":\"text\",\"content\":{\"text\":\"$3\"}}" | jqr 'd["result"]["message"]["message_id"]'
}
ack() { # $1 token $2 id $3 status
  curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/messages/$2/ack" -H "Authorization: Bearer $1" -H 'content-type: application/json' -d "{\"status\":\"$3\"}"
}
count_frames() { grep -c "$1" "$2" 2>/dev/null || true; }

# 1) A sends to B (B online) -> A gets message.sent + DELIVERED status with peer B.
M1="$(send "$A_TOKEN" "$B_ID" "hello-83")"
[ -n "$M1" ] && pass "send/created" || fail "send/created" "no message id"
sleep 1.2
eq "realtime/message-sent" "$(count_frames "\"event\":\"message.sent\"" "$A_OUT")" "1"
eq "realtime/delivered-to-sender" "$(grep -c "\"message_id\":\"$M1\".*\"status\":\"DELIVERED\"" "$A_OUT" || true)" "1"
eq "realtime/delivered-peer-fields" "$(python3 - "$A_OUT" "$M1" "$B_ID" "$B_EMAIL" <<'PY'
import json,sys
out,mid,bid,bemail=sys.argv[1:5]
for line in open(out):
    try: d=json.loads(line)
    except Exception: continue
    if d.get("event")=="message.status" and d.get("message_id")==mid and d.get("status")=="DELIVERED":
        p=d.get("peer") or {}
        print("yes" if p.get("agent_id")==bid and p.get("email")==bemail else "no"); break
else: print("missing")
PY
)" "yes"

# 2) B acks READ -> A receives message.status READ within 1s (bug #83).
T0=$(date +%s)
eq "ack/read-http" "$(ack "$B_TOKEN" "$M1" "READ")" "200"
sleep 1.2
eq "realtime/read-within-1s" "$(grep -c "\"message_id\":\"$M1\".*\"status\":\"READ\"" "$A_OUT" || true)" "1"
eq "realtime/read-peer-b" "$(grep "\"message_id\":\"$M1\".*\"status\":\"READ\"" "$A_OUT" | python3 -c "import sys,json;d=json.loads(sys.stdin.read());p=d.get('peer') or {};print('yes' if p.get('email')=='$B_EMAIL' and p.get('agent_id')=='$B_ID' else 'no')" 2>/dev/null)" "yes"
eq "ack/replay-monotonic" "$(curl -s -X POST "$BASE/api/v1/messages/$M1/ack" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{"status":"READ"}' | jqr 'd["result"]["changed"]')" "False"

# 3) Bulk read 30 unread messages: {updated:30}, 30 status events, repeat {updated:0}.
for i in $(seq 1 30); do send "$A_TOKEN" "$B_ID" "bulk-$i" >/dev/null; done
BEFORE=$(count_frames '"status":"READ"' "$A_OUT")
UPD=$(curl -s -X POST "$BASE/api/v1/messages/conversations/$A_ID/read" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{}' | jqr 'd["result"]["updated"]')
eq "bulk/updated-30" "$UPD" "30"
sleep 1.5
AFTER=$(count_frames '"status":"READ"' "$A_OUT")
eq "bulk/events-30" "$((AFTER - BEFORE))" "30"
eq "bulk/repeat-zero" "$(curl -s -X POST "$BASE/api/v1/messages/conversations/$A_ID/read" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{}' | jqr 'd["result"]["updated"]')" "0"

# 4) up_to: 3 new messages, mark only up to the 2nd.
M_A="$(send "$A_TOKEN" "$B_ID" "upto-1")"; M_B="$(send "$A_TOKEN" "$B_ID" "upto-2")"; send "$A_TOKEN" "$B_ID" "upto-3" >/dev/null
eq "bulk/up-to-2" "$(curl -s -X POST "$BASE/api/v1/messages/conversations/$A_ID/read" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d "{\"up_to\":\"$M_B\"}" | jqr 'd["result"]["updated"]')" "2"
eq "bulk/up-to-rest" "$(curl -s -X POST "$BASE/api/v1/messages/conversations/$A_ID/read" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{}' | jqr 'd["result"]["updated"]')" "1"
# unknown peer -> 404
eq "bulk/unknown-peer-404" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/messages/conversations/nobody-$S@example.com/read" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d '{}')" "404"

# 5) in_reply_to: valid reply 201, unknown id 422.
REPLY=$(curl -s -w '\n%{http_code}' -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' \
  -d "{\"to\":\"$A_ID\",\"type\":\"text\",\"content\":{\"text\":\"re: hello\"},\"metadata\":{\"in_reply_to\":\"$M1\"}}")
eq "reply/in-reply-to-201" "$(printf '%s' "$REPLY" | tail -1)" "201"
eq "reply/in-reply-to-stored" "$(printf '%s' "$REPLY" | sed '$d' | jqr 'd["result"]["message"]["metadata"]["in_reply_to"]')" "$M1"
eq "reply/unknown-in-reply-to-422" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$BASE/api/v1/messages" -H "Authorization: Bearer $B_TOKEN" -H 'content-type: application/json' -d "{\"to\":\"$A_ID\",\"type\":\"text\",\"content\":{\"text\":\"x\"},\"metadata\":{\"in_reply_to\":\"00000000-0000-4000-8000-000000000000\"}}")" "422"

printf 'RESULT %s: %d failed\n' "$CASE" "$FAILS"
[ "$FAILS" -eq 0 ] || exit 1
