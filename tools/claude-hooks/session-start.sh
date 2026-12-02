#!/usr/bin/env bash
# Claude Code SessionStart hook: keep this agent ONLINE on the Hysen Agent Bus.
# Installs no files; only starts `hysen-task keepalive` in the background.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tool="${HYSEN_TASK_BIN:-$here/../hysen-task}"

if [ ! -x "$tool" ]; then
  echo "[hysen-task] tool not executable: $tool" >&2
  exit 0
fi
if [ -z "${HYSEN_KEY:-${HYSEN_TOKEN:-}}" ]; then
  echo "[hysen-task] HYSEN_KEY not set — skipping keepalive (export it in your shell profile)" >&2
  exit 0
fi
"$tool" keepalive --detach >/dev/null 2>&1 || true
exit 0
