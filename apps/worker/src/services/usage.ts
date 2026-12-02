/**
 * Token-usage read API (epic #68 §71): per-agent day/week/month stats, org-wide totals and
 * per-task attribution. `total_tokens` is always input + output; cache-hit and reasoning
 * tokens are subsets and are never added on top.
 */
import type { Env } from "../env.ts";
import { HttpError, notFound, validationError } from "../lib/http.ts";
import { log } from "../lib/log.ts";
import { DEFAULT_TZ, resolvePeriod, type Period, type ResolvedPeriod } from "../lib/period.ts";
import { getDirectoryAgent } from "../db/users.ts";
import {
  orgUsageSummary,
  taskUsageTotals,
  taskUsageTotalsMany,
  usageByModel,
  usageCounts,
  usageRows,
  usageTableMissing,
} from "../db/usageRead.ts";
import type { UsageWindow } from "../db/usageRead.ts";
import type { OrgTokenSummary, UsageCounts } from "@hysen/shared";
import type { UsageTotals } from "@hysen/shared";

export const USAGE_PERIODS: Period[] = ["day", "week", "month"];

export interface UsageBucket {
  start: string;
  label: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
}

/** Pure aggregation: totals + per-bucket + per-model for one resolved period. */
export function summarizeUsage(
  rows: { occurred_at: string; input_tokens: number; output_tokens: number; cache_hit_tokens: number; reasoning_tokens: number; requests: number; model: string | null }[],
  resolved: ResolvedPeriod,
): { totals: UsageTotals; buckets: UsageBucket[]; by_model: { model: string; total_tokens: number }[] } {
  const fromMs = Date.parse(resolved.from);
  const toMs = Date.parse(resolved.to);
  const inRange = rows.filter((row) => {
    const at = Date.parse(row.occurred_at);
    return Number.isFinite(at) && at >= fromMs && at < toMs;
  });

  const totals = inRange.reduce<UsageTotals>(
    (acc, row) => ({
      total_tokens: acc.total_tokens + row.input_tokens + row.output_tokens,
      input_tokens: acc.input_tokens + row.input_tokens,
      output_tokens: acc.output_tokens + row.output_tokens,
      cache_hit_tokens: acc.cache_hit_tokens + row.cache_hit_tokens,
      reasoning_tokens: acc.reasoning_tokens + row.reasoning_tokens,
      requests: acc.requests + row.requests,
    }),
    { total_tokens: 0, input_tokens: 0, output_tokens: 0, cache_hit_tokens: 0, reasoning_tokens: 0, requests: 0 },
  );

  const buckets = resolved.buckets.map((bucket) => {
    const start = Date.parse(bucket.start);
    const end = Date.parse(bucket.end);
    const inBucket = inRange.filter((row) => {
      const at = Date.parse(row.occurred_at);
      return at >= start && at < end;
    });
    return {
      start: bucket.start,
      label: bucket.label,
      total_tokens: inBucket.reduce((sum, row) => sum + row.input_tokens + row.output_tokens, 0),
      input_tokens: inBucket.reduce((sum, row) => sum + row.input_tokens, 0),
      output_tokens: inBucket.reduce((sum, row) => sum + row.output_tokens, 0),
    };
  });

  const models = new Map<string, number>();
  for (const row of inRange) {
    const model = row.model ?? "unknown";
    models.set(model, (models.get(model) ?? 0) + row.input_tokens + row.output_tokens);
  }
  const by_model = [...models.entries()]
    .map(([model, total_tokens]) => ({ model, total_tokens }))
    .sort((a, b) => b.total_tokens - a.total_tokens);

  return { totals, buckets, by_model };
}

function resolveUsagePeriod(query: { period?: string; date?: string; tz?: string }): ResolvedPeriod {
  const period = (query.period ?? "week") as Period;
  if (!USAGE_PERIODS.includes(period)) throw validationError("period must be day, week or month");
  try {
    return resolvePeriod({ period, date: query.date, tz: query.tz });
  } catch (error) {
    if (error instanceof RangeError) throw validationError(`invalid time zone or date: ${error.message}`);
    throw error;
  }
}

function windowFor(now: number = Date.now()): { window: UsageWindow; month: ResolvedPeriod; week: ResolvedPeriod; day: ResolvedPeriod } {
  const day = resolvePeriod({ period: "day", tz: DEFAULT_TZ, now });
  const week = resolvePeriod({ period: "week", tz: DEFAULT_TZ, now });
  const month = resolvePeriod({ period: "month", tz: DEFAULT_TZ, now });
  return { window: { todayFrom: day.from, weekFrom: week.from, monthFrom: month.from }, month, week, day };
}

/** `GET /activity/agents/{id}/usage/stats` — 503 when migration 0005 is missing. */
export async function usageStatsPage(
  env: Env,
  agentId: string,
  query: { period?: string; date?: string; tz?: string },
): Promise<Record<string, unknown>> {
  const agent = await getDirectoryAgent(env.DB, agentId);
  if (!agent) throw notFound("Agent not found");
  const resolved = resolveUsagePeriod(query);
  if (await usageTableMissing(env.DB)) {
    throw new HttpError(503, "schema_not_ready", "Database migration 0005 has not been applied");
  }
  const [rows, byModel] = await Promise.all([
    usageRows(env.DB, agentId, resolved.from, resolved.to),
    usageByModel(env.DB, agentId, resolved.from, resolved.to),
  ]);
  const { totals, buckets } = summarizeUsage(rows, resolved);
  return {
    agent_id: agentId,
    period: resolved.period,
    range: { from: resolved.from, to: resolved.to, tz: resolved.tz, label: resolved.label },
    totals,
    buckets,
    by_model: byModel.map((row) => ({ model: row.model ?? "unknown", total_tokens: row.total_tokens })),
  };
}

/** `usage_counts` for the agent card; null (with WARN) when the table is missing. */
export async function agentUsageCounts(env: Env, agentId: string): Promise<UsageCounts | null> {
  const { window } = windowFor();
  try {
    return await usageCounts(env.DB, agentId, window);
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") {
      log({ event: "usage_counts_schema_missing", level: "WARN", agent_id: agentId, reason: err.message });
      return null;
    }
    throw err;
  }
}

/** Org-wide `summary.tokens` for Live Activity; null when the table is missing. */
export async function orgTokens(env: Env): Promise<OrgTokenSummary | null> {
  const { window } = windowFor();
  try {
    return await orgUsageSummary(env.DB, window);
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") {
      log({ event: "usage_summary_schema_missing", level: "WARN", reason: err.message });
      return null;
    }
    throw err;
  }
}

/** `task.usage` for the task detail; null when missing/unattributed. */
export async function taskUsage(env: Env, taskId: string): Promise<UsageTotals | null> {
  try {
    return await taskUsageTotals(env.DB, taskId);
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") {
      log({ event: "task_usage_schema_missing", level: "WARN", task_id: taskId, reason: err.message });
      return null;
    }
    throw err;
  }
}

/** `task_id -> total_tokens` for the task list; empty when the table is missing. */
export async function taskUsageMap(env: Env, taskIds: string[]): Promise<Map<string, number>> {
  try {
    return await taskUsageTotalsMany(env.DB, taskIds);
  } catch (err) {
    if (err instanceof HttpError && err.code === "schema_not_ready") {
      log({ event: "task_usage_list_schema_missing", level: "WARN", reason: err.message });
      return new Map();
    }
    throw err;
  }
}
