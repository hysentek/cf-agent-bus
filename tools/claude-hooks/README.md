# Claude Code hooks for task reporting

Two tiny hooks keep the Hysen Agent Bus task history honest without the agent having to remember:

| Script | Hook | Behaviour |
| --- | --- | --- |
| `session-start.sh` | `SessionStart` | Starts `hysen-task keepalive --detach` when `HYSEN_KEY`/`HYSEN_TOKEN` is exported, so the agent does not fall OFFLINE during long steps. Silently does nothing without a key. |
| `stop.sh` | `Stop` | If a task is still open, prints a reminder to report `done`/`fail` (or `progress --state BLOCKED`). Always exits 0, so it can never block ending a session. |

Install (per developer):

```jsonc
// ~/.claude/settings.json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "/abs/path/to/tools/claude-hooks/session-start.sh" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "/abs/path/to/tools/claude-hooks/stop.sh" }] }]
  }
}
```

- Export `HYSEN_KEY` in the shell that launches Claude Code (never put it in the JSON file).
- `HYSEN_TASK_BIN` points at the CLI if it is not next to these scripts.
- Check it works: start a session, run `hysen-task status` — the job should be visible on the
  dashboard within ~2 s.
