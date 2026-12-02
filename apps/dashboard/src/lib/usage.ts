/**
 * Token usage helpers (issue #72, epic #68).
 *
 * The response types now live in `@hysen/shared` (#70 shipped `UsageTotals`, #71 added `UsageCounts`,
 * `OrgTokenSummary`, `UsageBucket` and `UsageStats`), so this module only re-exports them and keeps the formatting
 * helpers. One definition for worker and dashboard — the lesson from #64.
 *
 * Rules from the spec that the UI must keep:
 *   - `total_tokens` is always `input_tokens + output_tokens`;
 *   - `cache_hit_tokens` is a subset of input and `reasoning_tokens` a subset of output — never added on top.
 */

import type {
  OrgTokenSummary,
  UsageBucket,
  UsageCounts,
  UsageStats,
  UsageTotals,
} from "@hysen/shared";

export type { OrgTokenSummary, UsageBucket, UsageCounts, UsageStats, UsageTotals };

/** Period selector value shared with the task-history picker. */
export type UsagePeriod = UsageStats["period"];

/** `task.usage` inside `GET /activity/tasks/{id}` — the same shape as the totals. */
export type TaskUsage = UsageTotals;

/** Backwards-compatible alias: the Live Activity tile reads the org-wide summary. */
export type UsageSummary = OrgTokenSummary;

/** `by_model` entries, derived from the shared `UsageStats` (not re-declared). */
export type UsageByModel = UsageStats["by_model"][number];

/** `range` of a usage period. */
export type UsageRange = UsageStats["range"];

export const EMPTY_TOTALS: UsageTotals = {
  total_tokens: 0,
  input_tokens: 0,
  output_tokens: 0,
  cache_hit_tokens: 0,
  reasoning_tokens: 0,
  requests: 0,
};

/**
 * Compact display value: `1.2M`, `18.4K`, `987`.
 *
 * The tile shows this, and the exact number lives in the `title`/tooltip — the issue asks for both.
 */
export function compactTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  const n = Math.max(0, Math.round(value));
  if (n < 1_000) return String(n);
  if (n < 1_000_000) return `${trim(n / 1_000)}K`;
  if (n < 1_000_000_000) return `${trim(n / 1_000_000)}M`;
  return `${trim(n / 1_000_000_000)}B`;
}

function trim(value: number): string {
  // One decimal below 100, none above: 1.2M / 18K / 987.
  if (value >= 100) return String(Math.round(value));
  return value.toFixed(1).replace(/\.0$/u, "");
}

/** Exact value with thin thousands separators — used in tooltips and the drawer. */
export function exactTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  return Math.round(value).toLocaleString("en-US");
}

/** `cache_hit_tokens / input_tokens` as a whole percentage; `null` when there is nothing to divide. */
export function cacheHitPercent(totals: Pick<UsageTotals, "cache_hit_tokens" | "input_tokens">): number | null {
  if (!totals.input_tokens || totals.input_tokens <= 0) return null;
  return Math.round((totals.cache_hit_tokens / totals.input_tokens) * 100);
}

/** Guarded read of an optional `usage` object coming from the API. */
export function normalizeUsage(value: unknown): TaskUsage | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const num = (key: string): number => (typeof raw[key] === "number" ? (raw[key] as number) : 0);
  const total = num("total_tokens");
  const input = num("input_tokens");
  const output = num("output_tokens");
  if (total === 0 && input === 0 && output === 0 && num("requests") === 0) {
    // An all-zero usage object is indistinguishable from "no usage"; treat it as absent.
    if (!("requests" in raw)) return null;
  }
  return {
    total_tokens: total || input + output,
    input_tokens: input,
    output_tokens: output,
    cache_hit_tokens: num("cache_hit_tokens"),
    reasoning_tokens: num("reasoning_tokens"),
    requests: num("requests"),
  };
}

/** True when a period stats payload carries no tokens at all (empty state, not an error). */
export function hasNoUsage(stats: UsageStats | null): boolean {
  return Boolean(stats) && stats!.totals.total_tokens === 0 && stats!.totals.requests === 0;
}

export const USAGE_DOCS_HREF = "/AGENTS.md#report-token-usage";
