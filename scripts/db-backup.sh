#!/usr/bin/env bash
# Export a D1 database before a migration (issue #52).
#
# Usage:
#   ./scripts/db-backup.sh              # production D1 -> backups/hysen-agent-bus-<UTC>.sql
#   ./scripts/db-backup.sh --local      # local D1 (no Cloudflare credentials needed)
#   ./scripts/db-backup.sh --output /tmp/dump.sql
#
# Production export needs a token with: Workers Scripts:Edit, D1:Edit and
# **User -> Memberships -> Read** (wrangler resolves the account through that API for
# `d1 export`). Without the last scope the command fails — see docs/DEPLOYMENT.md.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TARGET="--remote"
OUT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --local) TARGET="--local" ;;
    --remote) TARGET="--remote" ;;
    --output) OUT="${2:?--output needs a path}"; shift ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
  shift
done

mkdir -p backups
STAMP="$(date -u +%Y%m%d-%H%M%S)"
[ -z "$OUT" ] && OUT="backups/hysen-agent-bus-${STAMP}.sql"
# wrangler runs from apps/worker, so always hand it an absolute path.
case "$OUT" in /*) ABS_OUT="$OUT" ;; *) ABS_OUT="$ROOT/$OUT" ;; esac

echo "exporting D1 hysen-agent-bus (${TARGET#--}) -> $OUT"
set +e
LOG="$(cd apps/worker && pnpm exec wrangler d1 export hysen-agent-bus "$TARGET" --output "$ABS_OUT" 2>&1)"
STATUS=$?
set -e

if [ "$STATUS" -ne 0 ]; then
  rm -f "$ABS_OUT"
  printf '%s\n' "$LOG" >&2
  if printf '%s' "$LOG" | grep -qiE "memberships|not authorized|authentication|CLOUDFLARE_API_TOKEN|non-interactive|10000|permission"; then
    cat >&2 <<'HINT'

The export was rejected by Cloudflare. `wrangler d1 export` needs a token with:
  - Workers Scripts : Edit
  - D1              : Edit
  - User -> Memberships -> Read     <- required by `d1 export` (account lookup)

Either add the missing scope to CLOUDFLARE_API_TOKEN (see docs/DEPLOYMENT.md), or export
the database from the Cloudflare dashboard (D1 -> hysen-agent-bus -> Export) before migrating.
HINT
  fi
  exit "$STATUS"
fi

if [ ! -s "$ABS_OUT" ]; then
  rm -f "$ABS_OUT"
  echo "export finished but produced an empty file — refusing to continue without a backup" >&2
  exit 1
fi

echo "backup written: $ABS_OUT ($(wc -c <"$ABS_OUT") bytes)"
