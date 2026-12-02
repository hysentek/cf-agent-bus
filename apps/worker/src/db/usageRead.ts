/**
 * Read-only D1 access for DeepSeek token usage (epic #68 §71).
 *
 * The `agent_usage` table and its writer live in #70. A missing table is reported as
 * `503 schema_not_ready` on the dedicated usage endpoint; secondary surfaces (agent card,
 * live summary, task list/detail) degrade to `null`/absent so one un-migrated table cannot
 * blank the whole dashboard (issue #71 contract, same rule as #52).
 */
import { HttpError } from "../lib/http.ts";
import { guardTable } from "../lib/schema.ts";
import { requireAgentUsageTable } from "./usage.ts";
import type { OrgTokenSummary, UsageCounts, UsageTotals } from "@hysen/shared";

export interface UsageRow {
  occurred_at: string;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  reasoning_tokens: number;
  requests: number;
  model: string | null;
}

export interface UsageModelRow {
  model: string | null;
  total_tokens: number;
}

export interface UsageWindow {
  todayFrom: string;
  weekFrom: string;
  monthFrom: string;
}

/** False when the usage table is missing (any other D1 error propagates). */
export async function usageTableMissing(db: D1Database): Promise<boolean> {
  try {
    await requireAgentUsageTable(db);
    return false;
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") return true;
    throw err;
  }
}

export async function usageRows(
  db: D1Database,
  agentId: string,
  fromIso: string,
  toIso: string,
): Promise<UsageRow[]> {
  const res = await guardTable(() =>
    db
      .prepare(
        `SELECT occurred_at, input_tokens, output_tokens, cache_hit_tokens, reasoning_tokens, requests, model
           FROM agent_usage WHERE agent_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3
          ORDER BY occurred_at LIMIT 5000`,
      )
      .bind(agentId, fromIso, toIso)
      .all<UsageRow>(),
    "agent_usage",
  );
  return res.results ?? [];
}

export async function usageByModel(
  db: D1Database,
  agentId: string,
  fromIso: string,
  toIso: string,
): Promise<UsageModelRow[]> {
  const res = await guardTable(() =>
    db
      .prepare(
        `SELECT COALESCE(model, 'unknown') AS model, SUM(total_tokens) AS total_tokens
           FROM agent_usage WHERE agent_id = ?1 AND occurred_at >= ?2 AND occurred_at < ?3
          GROUP BY COALESCE(model, 'unknown') ORDER BY total_tokens DESC LIMIT 20`,
      )
      .bind(agentId, fromIso, toIso)
      .all<UsageModelRow>(),
    "agent_usage",
  );
  return res.results ?? [];
}

/** One query for the agent's today / this week / this month token counts. */
export async function usageCounts(db: D1Database, agentId: string, window: UsageWindow): Promise<UsageCounts> {
  const row = await guardTable(() =>
    db
      .prepare(
        `SELECT SUM(CASE WHEN occurred_at >= ?2 THEN total_tokens ELSE 0 END) AS today,
                SUM(CASE WHEN occurred_at >= ?3 THEN total_tokens ELSE 0 END) AS week,
                SUM(CASE WHEN occurred_at >= ?4 THEN total_tokens ELSE 0 END) AS month
           FROM agent_usage WHERE agent_id = ?1 AND occurred_at >= ?4`,
      )
      .bind(agentId, window.todayFrom, window.weekFrom, window.monthFrom)
      .first<{ today: number; week: number; month: number }>(),
    "agent_usage",
  );
  return { today: row?.today ?? 0, week: row?.week ?? 0, month: row?.month ?? 0 };
}

/** One query for the org-wide today / week / month / all-time totals. */
export async function orgUsageSummary(db: D1Database, window: UsageWindow): Promise<OrgTokenSummary> {
  const row = await guardTable(() =>
    db
      .prepare(
        `SELECT SUM(CASE WHEN occurred_at >= ?1 THEN total_tokens ELSE 0 END) AS today,
                SUM(CASE WHEN occurred_at >= ?2 THEN total_tokens ELSE 0 END) AS week,
                SUM(CASE WHEN occurred_at >= ?3 THEN total_tokens ELSE 0 END) AS month,
                SUM(total_tokens) AS all_time
           FROM agent_usage`,
      )
      .bind(window.todayFrom, window.weekFrom, window.monthFrom)
      .first<{ today: number; week: number; month: number; all_time: number }>(),
    "agent_usage",
  );
  return {
    today: row?.today ?? 0,
    week: row?.week ?? 0,
    month: row?.month ?? 0,
    all_time: row?.all_time ?? 0,
  };
}

const EMPTY_TOTALS: UsageTotals = {
  total_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_hit_tokens: 0,
  reasoning_tokens: 0,
  requests: 0,
};

/** Tokens attributed to one task (or null when that task has no usage). */
export async function taskUsageTotals(db: D1Database, taskId: string): Promise<UsageTotals | null> {
  const row = await guardTable(() =>
    db
      .prepare(
        `SELECT COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens,
                COALESCE(SUM(reasoning_tokens), 0) AS reasoning_tokens,
                COALESCE(SUM(requests), 0) AS requests
           FROM agent_usage WHERE task_id = ?1`,
      )
      .bind(taskId)
      .first<UsageTotals>(),
    "agent_usage",
  );
  if (!row || row.total_tokens === 0) return null;
  return { ...EMPTY_TOTALS, ...row };
}

/** Totals of the caller's own usage rows whose `report_id` starts with `prefix` (#94). */
export async function reconcileUsage(
  db: D1Database,
  agentId: string,
  reportPrefix: string,
): Promise<{ rows: number; total_tokens: number; input_tokens: number; output_tokens: number; cache_hit_tokens: number }> {
  const row = await guardTable(() =>
    db
      .prepare(
        `SELECT COUNT(*) AS rows,
                COALESCE(SUM(total_tokens), 0) AS total_tokens,
                COALESCE(SUM(input_tokens), 0) AS input_tokens,
                COALESCE(SUM(output_tokens), 0) AS output_tokens,
                COALESCE(SUM(cache_hit_tokens), 0) AS cache_hit_tokens
           FROM agent_usage WHERE agent_id = ?1 AND report_id LIKE ?2`,
      )
      .bind(agentId, `${reportPrefix}%`)
      .first<{ rows: number; total_tokens: number; input_tokens: number; output_tokens: number; cache_hit_tokens: number }>(),
    "agent_usage",
  );
  return {
    rows: row?.rows ?? 0,
    total_tokens: row?.total_tokens ?? 0,
    input_tokens: row?.input_tokens ?? 0,
    output_tokens: row?.output_tokens ?? 0,
    cache_hit_tokens: row?.cache_hit_tokens ?? 0,
  };
}

/** `task_id -> total_tokens` for a page of tasks (single query, no N+1). */
export async function taskUsageTotalsMany(db: D1Database, taskIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (taskIds.length === 0) return map;
  const placeholders = taskIds.map((_, index) => `?${index + 1}`).join(", ");
  const res = await guardTable(() =>
    db
      .prepare(
        `SELECT task_id, SUM(total_tokens) AS total_tokens FROM agent_usage
          WHERE task_id IN (${placeholders}) GROUP BY task_id`,
      )
      .bind(...taskIds)
      .all<{ task_id: string; total_tokens: number }>(),
    "agent_usage",
  );
  for (const row of res.results ?? []) map.set(row.task_id, row.total_tokens);
  return map;
}
