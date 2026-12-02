/**
 * Dev-only token-usage fixtures for issue #72, built in the **real** #71 response shapes.
 *
 * `?mock=1` keeps the existing activity fixtures; the usage tile additionally understands
 * `?mock=1&usage=none` (agent never reported tokens) and `?mock=1&usage=error` (503 schema_not_ready).
 */

import { ApiError } from "./api";
import { mockRange } from "./mockTasks";
import type { Period } from "./tasks";
import type { UsageBucket, UsageCounts, UsagePeriod, UsageStats, UsageSummary, UsageTotals } from "./usage";

const HOUR = 3_600_000;
const DAY = 86_400_000;

export type MockUsageScenario = "normal" | "none" | "error";

export function mockUsageScenario(): MockUsageScenario {
  if (typeof window === "undefined") return "normal";
  const hash = window.location.hash;
  const fromHash = hash.includes("?") ? new URLSearchParams(hash.slice(hash.indexOf("?") + 1)) : null;
  const value = fromHash?.get("usage") ?? new URLSearchParams(window.location.search).get("usage");
  return value === "none" || value === "error" ? value : "normal";
}

export function mockUsageError(): ApiError {
  return new ApiError(
    503,
    "schema_not_ready",
    "agent_usage table is not available — run the 0005 migration on this database",
    undefined,
    "mock-usage-4b71c0",
  );
}

/** Per-period numbers that add up plausibly: day < week < month. */
const PERIOD_FACTORS: Record<UsagePeriod, { requests: number; input: number; output: number; cache: number; reasoning: number }> = {
  day: { requests: 18, input: 142_000, output: 38_400, cache: 96_500, reasoning: 9_200 },
  week: { requests: 132, input: 1_040_000, output: 268_000, cache: 705_000, reasoning: 64_100 },
  month: { requests: 486, input: 3_820_000, output: 984_000, cache: 2_610_000, reasoning: 233_500 },
};

const MODELS = ["deepseek-chat", "deepseek-reasoner"];

export function mockUsageStats(agentId: string, period: Period, date: string): UsageStats {
  const scenario = mockUsageScenario();
  const { from, to, label } = mockRange(period, date);
  const factor = PERIOD_FACTORS[period as UsagePeriod] ?? PERIOD_FACTORS.week;
  const zero = scenario !== "normal";

  const totals = {
    total_tokens: zero ? 0 : factor.input + factor.output,
    input_tokens: zero ? 0 : factor.input,
    output_tokens: zero ? 0 : factor.output,
    cache_hit_tokens: zero ? 0 : factor.cache,
    reasoning_tokens: zero ? 0 : factor.reasoning,
    requests: zero ? 0 : factor.requests,
  };

  const bucketCount = period === "day" ? 24 : Math.round((to.getTime() - from.getTime()) / DAY);
  const step = period === "day" ? HOUR : DAY;
  const buckets: UsageBucket[] = Array.from({ length: bucketCount }, (_, index) => {
    const start = new Date(from.getTime() + index * step);
    // Deterministic, slightly lumpy distribution so the chart looks like real traffic.
    const weight = zero ? 0 : (Math.sin(index * 1.7) + 1.4) / 2.5;
    const input = Math.round((factor.input / bucketCount) * weight);
    const output = Math.round((factor.output / bucketCount) * weight);
    return {
      start: start.toISOString(),
      label: period === "day" ? `${index.toString().padStart(2, "0")}h` : `T${((start.getDay() + 6) % 7) + 2} ${start.getDate()}/${start.getMonth() + 1}`,
      total_tokens: input + output,
      input_tokens: input,
      output_tokens: output,
    };
  });

  const by_model = zero
    ? []
    : [
        { model: MODELS[0]!, total_tokens: Math.round(totals.total_tokens * 0.78) },
        { model: MODELS[1]!, total_tokens: Math.round(totals.total_tokens * 0.22) },
      ];

  return {
    agent_id: agentId,
    period: period as UsagePeriod,
    range: { from: from.toISOString(), to: to.toISOString(), tz: "Asia/Ho_Chi_Minh", label },
    totals,
    buckets,
    by_model,
  };
}

/** `usage_counts` on the agent header — `null` in the error scenario mirrors #71's "cannot read" answer. */
export function mockUsageCounts(): UsageCounts | null {
  const scenario = mockUsageScenario();
  if (scenario === "error") return null;
  if (scenario === "none") return { today: 0, week: 0, month: 0 };
  return {
    today: PERIOD_FACTORS.day.input + PERIOD_FACTORS.day.output,
    week: PERIOD_FACTORS.week.input + PERIOD_FACTORS.week.output,
    month: PERIOD_FACTORS.month.input + PERIOD_FACTORS.month.output,
  };
}

/** `summary.tokens` on Live Activity. */
export function mockUsageSummary(): UsageSummary {
  const counts = mockUsageCounts();
  if (!counts) return { today: 0, week: 0, month: 0, all_time: 0 };
  return { ...counts, all_time: 24_860_000 };
}

/** `task.usage` for the drawer; `null` when the task has no usage (most fixtures). */
export function mockTaskUsage(taskId: string): UsageTotals | null {
  if (mockUsageScenario() !== "normal") return null;
  if (!taskId.startsWith("t-29")) return null;
  const day = PERIOD_FACTORS.day;
  return {
    total_tokens: day.input + day.output,
    input_tokens: day.input,
    output_tokens: day.output,
    cache_hit_tokens: day.cache,
    reasoning_tokens: day.reasoning,
    requests: day.requests,
  };
}
