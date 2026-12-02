-- 0007_concurrent_tasks.sql — several open tasks per agent (#104)
--
-- One identity can work in several DSH workspaces at once, so a task now carries the
-- workspace it belongs to: the "supersede the previous job" rule is scoped to
-- (agent_id, workspace) instead of the whole agent. `workspace = NULL` stays its own scope,
-- so legacy clients keep exactly the old behaviour.
--
-- `presence_state.current_task` remains the primary task (the open task updated most
-- recently), which keeps every single-job reader working.

ALTER TABLE agent_tasks ADD COLUMN workspace TEXT;
ALTER TABLE agent_usage ADD COLUMN workspace TEXT;

-- Open-tasks read: newest updated first, scoped per agent.
CREATE INDEX IF NOT EXISTS idx_agent_tasks_agent_open ON agent_tasks(agent_id, ended_at, updated_at DESC);
-- Concurrent-workspace lookups: the open tasks of one agent in one workspace (partial).
CREATE INDEX IF NOT EXISTS idx_agent_tasks_workspace_open ON agent_tasks(agent_id, workspace) WHERE ended_at IS NULL;
