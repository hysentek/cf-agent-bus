-- 0004_agent_tasks.sql — task history for agents (epic #26 §4.1)
--
-- One row per reported job: opened when the agent reports `current_task`,
-- updated while it runs, closed with an outcome. `presence_state.current_task`
-- still holds only the live job; this table is the durable history.
-- The sweep deliberately does not close rows: an OFFLINE agent keeps its open
-- task ("last known job") and can resume or complete it later.

CREATE TABLE IF NOT EXISTS agent_tasks (
  task_id          TEXT PRIMARY KEY,
  agent_id         TEXT NOT NULL,
  user_email       TEXT NOT NULL,
  job_id           TEXT NOT NULL,
  title            TEXT NOT NULL,
  detail           TEXT,
  approach         TEXT,
  resolution       TEXT,
  outcome          TEXT,
  last_state       TEXT NOT NULL DEFAULT 'RUNNING',
  progress         REAL,
  room_id          TEXT,
  refs             TEXT,
  blocked_seconds  INTEGER NOT NULL DEFAULT 0,
  started_at       TEXT NOT NULL,
  ended_at         TEXT,
  duration_seconds INTEGER,
  updated_at       TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_tasks_agent_started ON agent_tasks(agent_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_agent_ended ON agent_tasks(agent_id, ended_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_tasks_open ON agent_tasks(agent_id, job_id) WHERE ended_at IS NULL;
