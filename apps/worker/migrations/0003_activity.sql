-- 0003_activity.sql — Live Activity: current job on presence + lookup indexes (spec #1 §4.1)
--
-- presence_state gains the agent-reported job. upsertPresence() deliberately does
-- not touch these columns; only setCurrentTask() writes them.

ALTER TABLE presence_state ADD COLUMN current_task TEXT;
ALTER TABLE presence_state ADD COLUMN task_updated_at TEXT;

-- /activity/live batches "last action" and "counts_15m" per agent (one query per source).
CREATE INDEX IF NOT EXISTS idx_room_messages_from ON room_messages(from_email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_logs(actor_email, action, created_at DESC);

-- Effective-online filtering and the offline sweep.
CREATE INDEX IF NOT EXISTS idx_presence_state_seen ON presence_state(connection_status, last_seen_at);
