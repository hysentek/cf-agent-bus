/**
 * Task-history presence for one agent (issue #54).
 *
 * The agent detail page has to answer a different question for each empty-looking state, and the API
 * contract for it comes from #52:
 *   - `503 schema_not_ready`  → the `agent_tasks` table is missing/unmigrated: it is a backend fault;
 *   - `task_counts: null`     → the detail payload could not read the history (same cause, softer);
 *   - `task_counts.*.worked`  → how many tasks the agent actually reported.
 *
 * "Never reported" is therefore not "zero tasks in this period": it is `task_counts.month.worked === 0`
 * **and** no `job_history` at all. Anything else is "reported before, but nothing in this period".
 */

export type PeriodKey = "today" | "week" | "month";

export interface TaskCount {
  worked: number;
  done: number;
}

export type TaskCounts = Record<PeriodKey, TaskCount> | null;

export type TaskPresence = "unknown" | "never" | "reported";

export interface PresenceInput {
  /** `null` means the backend could not read task history (#52's contract). */
  task_counts: TaskCounts;
  /** `agent.activity.job_history` from `GET /activity/agents/{id}`. */
  job_history_length: number;
  /** `presence_state.task_updated_at` — non-null means this agent reported a task at least once. */
  task_updated_at?: string | null;
}

/** Did this agent ever report a task? `unknown` when the backend cannot tell us. */
export function taskPresence(input: PresenceInput): TaskPresence {
  if (input.job_history_length > 0) return "reported";
  if (input.task_updated_at) return "reported";
  if (input.task_counts === null) return "unknown";
  return input.task_counts.month.worked > 0 ? "reported" : "never";
}

/** True when the backend answered "I cannot read task history" instead of "no tasks". */
export function historyUnavailable(input: PresenceInput): boolean {
  return input.task_counts === null;
}

export const NEVER_REPORTED_SNIPPET = `hysen-task start --job "#123" --title "what you are doing" --approach "how you will do it"`;

/** Human-readable period label for the empty-period copy. */
export function periodWord(period: "day" | "week" | "month"): string {
  return period === "day" ? "day" : period === "week" ? "week" : "month";
}
