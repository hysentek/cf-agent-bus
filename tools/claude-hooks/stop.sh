#!/usr/bin/env bash
# Claude Code Stop hook: remind the agent to report the task result before stopping.
# Always exits 0 so it can never block a session from ending.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tool="${HYSEN_TASK_BIN:-$here/../hysen-task}"

if [ ! -x "$tool" ] || [ -z "${HYSEN_KEY:-${HYSEN_TOKEN:-}}" ]; then
  exit 0
fi
status="$("$tool" status --quiet 2>/dev/null || true)"
case "$status" in
  ""|"no open job") exit 0 ;;
esac
cat >&2 <<MSG
[hysen-task] You still have an open task:
  $status

Report the result before you stop (a PR/commit already pushed counts):
  hysen-task done --resolution "what you did and why" --ref pr https://github.com/…
Blocked instead?
  hysen-task progress 50 --state BLOCKED --detail "waiting on …"
MSG
exit 0
