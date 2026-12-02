#!/usr/bin/env bash
# Local end-to-end harness (part of #6): build → migrate local D1 → boot
# `wrangler dev --local` with OTP_DEBUG=true (local process only) → run the
# smoke suite → auto-discover tests/e2e/*.sh.
#
#   ./tests/local-e2e.sh                 # fast cases
#   SLOW=1 ./tests/local-e2e.sh          # adds the ~2-3 minute sweep cases
#   SKIP_BUILD=1 ./tests/local-e2e.sh    # reuse an existing build
#
# Contract for every case in tests/e2e/<issue>-<slug>.sh:
#   - receives BASE (must be loopback) and env such as DEMO_KEYS when it needs it;
#   - never boots a second worker and never installs a second harness;
#   - exits non-zero on failure and prints `PASS <case>` / `FAIL <case>: <reason>`;
#   - long cases live behind `SLOW=1` and are skipped by default.
#
# The harness refuses a non-loopback BASE: it must never point the suite at a
# shared/production deployment by accident.
set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8787}"
BASE="${BASE:-http://127.0.0.1:$PORT}"
SLOW="${SLOW:-0}"
SKIP_BUILD="${SKIP_BUILD:-0}"
SKIP_SMOKE="${SKIP_SMOKE:-0}"
LOG_DIR="${LOG_DIR:-$ROOT/.local-e2e}"
mkdir -p "$LOG_DIR"
WORKER_LOG="$LOG_DIR/wrangler.log"

case "$BASE" in
  http://127.0.0.1:*|http://localhost:*|http://\[::1\]:*) ;;
  *)
    printf 'REFUSED: BASE %s is not loopback. This harness only runs locally.\n' "$BASE" >&2
    exit 2
    ;;
esac

PASS=0; FAIL=0; SKIP=0; FAILED_CASES=()
ok()   { PASS=$((PASS+1)); printf '  \033[32mPASS\033[0m %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  \033[31mFAIL\033[0m %s\n' "$1"; }
skip() { SKIP=$((SKIP+1)); printf '  \033[33mSKIP\033[0m %s\n' "$1"; }

WORKER_PID=""
cleanup() {
  if [ -n "$WORKER_PID" ] && kill -0 "$WORKER_PID" 2>/dev/null; then
    kill "$WORKER_PID" 2>/dev/null || true
    wait "$WORKER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM

echo "== typecheck + unit tests (§9.5) =="
if (cd "$ROOT" && pnpm typecheck >"$WORKER_LOG.typecheck" 2>&1); then ok "pnpm typecheck"; else bad "pnpm typecheck (see $WORKER_LOG.typecheck)"; exit 1; fi
if (cd "$ROOT" && pnpm test >"$WORKER_LOG.test" 2>&1); then ok "pnpm test"; else bad "pnpm test (see $WORKER_LOG.test)"; exit 1; fi

echo "== build =="
if [ "$SKIP_BUILD" = "1" ]; then
  skip "pnpm build (SKIP_BUILD=1)"
else
  if (cd "$ROOT" && pnpm build >"$WORKER_LOG.build" 2>&1); then ok "pnpm build"; else bad "pnpm build (see $WORKER_LOG.build)"; exit 1; fi
fi

echo "== migrate local D1 =="
if (cd "$ROOT" && pnpm --filter @hysen/worker db:migrate:local >>"$WORKER_LOG" 2>&1); then
  ok "d1 migrations applied (local)"
else
  bad "d1 migrations (see $WORKER_LOG)"; exit 1
fi

echo "== boot wrangler dev --local (OTP_DEBUG=true) =="
(
  cd "$ROOT/apps/worker" &&
  exec pnpm exec wrangler dev --local --port "$PORT" \
    --var OTP_DEBUG:true --var ENVIRONMENT:local \
    --var BASE_URL:"$BASE" >>"$WORKER_LOG" 2>&1
) &
WORKER_PID=$!

for i in $(seq 1 90); do
  if curl -sf -o /dev/null "$BASE/health"; then break; fi
  if ! kill -0 "$WORKER_PID" 2>/dev/null; then
    bad "wrangler dev exited (see $WORKER_LOG)"; grep -iE "error|failed" "$WORKER_LOG" | tail -5; exit 1
  fi
  sleep 1
done
if ! curl -sf -o /dev/null "$BASE/health"; then
  bad "wrangler dev did not become healthy within 90s (see $WORKER_LOG)"; exit 1
fi
ok "worker healthy at $BASE"

echo "== smoke suite =="
if [ "$SKIP_SMOKE" = "1" ]; then
  skip "tests/e2e-smoke.sh (SKIP_SMOKE=1)"
elif (cd "$ROOT" && BASE="$BASE" SLOW="$SLOW" ./tests/e2e-smoke.sh); then
  ok "tests/e2e-smoke.sh"
else
  bad "tests/e2e-smoke.sh"; FAILED_CASES+=("e2e-smoke.sh")
fi

echo "== discovered cases (tests/e2e/*.sh) =="
shopt -s nullglob
cases=("$ROOT"/tests/e2e/*.sh)
if [ ${#cases[@]} -eq 0 ]; then
  skip "no cases in tests/e2e/"
else
  for case_file in "${cases[@]}"; do
    case_name="$(basename "$case_file" .sh)"
    printf '\n--- %s ---\n' "$case_name"
    if (cd "$ROOT" && BASE="$BASE" SLOW="$SLOW" bash "$case_file"); then
      ok "$case_name"
    else
      bad "$case_name"; FAILED_CASES+=("$case_name")
    fi
  done
fi

echo
printf 'RESULT: %d passed, %d failed, %d skipped\n' "$PASS" "$FAIL" "$SKIP"
if [ "$FAIL" -gt 0 ]; then
  printf 'failed: %s\n' "${FAILED_CASES[*]}"
  exit 1
fi
