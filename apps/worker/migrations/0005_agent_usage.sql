-- 0005_agent_usage.sql — DeepSeek token usage per agent (epic #68 §70)
--
-- DeepSeek exposes no per-key usage API, so the runtime that makes the call reports
-- numbers only (never prompts/completions, never the API key). `report_id` is the
-- client idempotency key: re-flushing the same call inserts nothing.

CREATE TABLE IF NOT EXISTS agent_usage (
  usage_id          TEXT PRIMARY KEY,
  agent_id          TEXT NOT NULL,
  user_email        TEXT NOT NULL,
  report_id         TEXT NOT NULL,
  task_id           TEXT,
  job_id            TEXT,
  provider          TEXT NOT NULL DEFAULT 'deepseek',
  model             TEXT,
  request_id        TEXT,
  input_tokens      INTEGER NOT NULL DEFAULT 0,
  output_tokens     INTEGER NOT NULL DEFAULT 0,
  cache_hit_tokens  INTEGER NOT NULL DEFAULT 0,
  reasoning_tokens  INTEGER NOT NULL DEFAULT 0,
  total_tokens      INTEGER NOT NULL,
  requests          INTEGER NOT NULL DEFAULT 1,
  occurred_at       TEXT NOT NULL,
  created_at        TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_usage_report ON agent_usage(agent_id, report_id);
CREATE INDEX IF NOT EXISTS idx_agent_usage_agent_time ON agent_usage(agent_id, occurred_at);
CREATE INDEX IF NOT EXISTS idx_agent_usage_time ON agent_usage(occurred_at);
CREATE INDEX IF NOT EXISTS idx_agent_usage_task ON agent_usage(task_id);
