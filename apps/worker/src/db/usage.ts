/**
 * D1 write path for DeepSeek token usage (epic #68 §70). Numbers only.
 */
import { uuid } from "../lib/crypto.ts";
import { nowIso } from "../lib/http.ts";
import { requireTable } from "../lib/schema.ts";
import type { UsageEntryInput, UsageTotals } from "@hysen/shared";

export interface NormalizedUsage {
  reportId: string;
  provider: string;
  model: string | null;
  requestId: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheHitTokens: number;
  reasoningTokens: number;
  requests: number;
  jobId: string | null;
  /** DSH workspace for attribution when several tasks are open (#104). */
  workspace: string | null;
  occurredAt: string;
}

/** Throws 503 `schema_not_ready` when migration 0005 has not been applied. */
export function requireAgentUsageTable(db: D1Database): Promise<void> {
  return requireTable(db, "agent_usage");
}

export function normalizeUsageEntry(entry: UsageEntryInput): NormalizedUsage {
  return {
    reportId: entry.report_id,
    provider: entry.provider ?? "deepseek",
    model: entry.model ?? null,
    requestId: entry.request_id ?? null,
    inputTokens: entry.input_tokens,
    outputTokens: entry.output_tokens,
    cacheHitTokens: entry.cache_hit_tokens ?? 0,
    reasoningTokens: entry.reasoning_tokens ?? 0,
    requests: entry.requests ?? 1,
    jobId: entry.job_id ?? null,
    workspace: entry.workspace ?? null,
    occurredAt: entry.occurred_at,
  };
}

export function usageTotals(entries: NormalizedUsage[]): UsageTotals {
  return entries.reduce<UsageTotals>(
    (totals, entry) => ({
      total_tokens: totals.total_tokens + entry.inputTokens + entry.outputTokens,
      input_tokens: totals.input_tokens + entry.inputTokens,
      output_tokens: totals.output_tokens + entry.outputTokens,
      cache_hit_tokens: totals.cache_hit_tokens + entry.cacheHitTokens,
      reasoning_tokens: totals.reasoning_tokens + entry.reasoningTokens,
      requests: totals.requests + entry.requests,
    }),
    { total_tokens: 0, input_tokens: 0, output_tokens: 0, cache_hit_tokens: 0, reasoning_tokens: 0, requests: 0 },
  );
}

/**
 * Task attributed to this report (#104): explicit job_id, else the open task in the same
 * workspace, else the single open task, else null. Never guesses between 2+ open tasks.
 */
async function attributeTask(db: D1Database, agentId: string, entry: NormalizedUsage): Promise<string | null> {
  if (entry.jobId) {
    const byJob = await db
      .prepare(
        `SELECT task_id FROM agent_tasks
          WHERE agent_id = ?1 AND job_id = ?2 AND started_at <= ?3
          ORDER BY started_at DESC LIMIT 1`,
      )
      .bind(agentId, entry.jobId, entry.occurredAt)
      .first<{ task_id: string }>();
    if (byJob) return byJob.task_id;
  }
  if (entry.workspace !== null) {
    const sameWorkspace = await db
      .prepare(
        `SELECT task_id FROM agent_tasks
          WHERE agent_id = ?1 AND workspace = ?2 AND started_at <= ?3 AND (ended_at IS NULL OR ended_at >= ?3)
          ORDER BY started_at DESC LIMIT 1`,
      )
      .bind(agentId, entry.workspace, entry.occurredAt)
      .first<{ task_id: string }>();
    if (sameWorkspace) return sameWorkspace.task_id;
  }
  const open = await db
    .prepare(
      `SELECT task_id FROM agent_tasks
        WHERE agent_id = ?1 AND started_at <= ?2 AND (ended_at IS NULL OR ended_at >= ?2)
        ORDER BY started_at DESC LIMIT 2`,
    )
    .bind(agentId, entry.occurredAt)
    .all<{ task_id: string }>();
  const rows = open.results ?? [];
  const only = rows.length === 1 ? rows[0] : undefined;
  return only === undefined ? null : only.task_id;
}

/**
 * Inserts entries with `INSERT OR IGNORE` on `(agent_id, report_id)` so re-flushing a
 * batch is harmless. Returns how many rows were new vs duplicates.
 */
export async function insertUsageEntries(
  db: D1Database,
  input: { agentId: string; email: string; entries: NormalizedUsage[] },
): Promise<{ accepted: number; duplicates: number }> {
  if (input.entries.length === 0) return { accepted: 0, duplicates: 0 };
  const taskIds = await Promise.all(input.entries.map((entry) => attributeTask(db, input.agentId, entry)));
  const createdAt = nowIso();
  const statements = input.entries.map((entry, index) =>
    db
      .prepare(
        `INSERT OR IGNORE INTO agent_usage
           (usage_id, agent_id, user_email, report_id, task_id, job_id, workspace, provider, model, request_id,
            input_tokens, output_tokens, cache_hit_tokens, reasoning_tokens, total_tokens, requests,
            occurred_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)`,
      )
      .bind(
        uuid(),
        input.agentId,
        input.email,
        entry.reportId,
        taskIds[index] ?? null,
        entry.jobId,
        entry.workspace,
        entry.provider,
        entry.model,
        entry.requestId,
        entry.inputTokens,
        entry.outputTokens,
        entry.cacheHitTokens,
        entry.reasoningTokens,
        entry.inputTokens + entry.outputTokens,
        entry.requests,
        entry.occurredAt,
        createdAt,
      ),
  );
  const results = await db.batch(statements);
  const accepted = results.reduce((sum, result) => sum + (result.meta?.changes ?? 0), 0);
  return { accepted, duplicates: input.entries.length - accepted };
}
