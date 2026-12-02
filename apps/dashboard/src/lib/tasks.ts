/**
 * Types + helpers for the agent detail page (issue #29, spec #26 §5/§6.1).
 *
 * The backend for task history (#27 `agent_tasks` + #28 `/tasks/stats|/tasks|/tasks/{id}`) is still in flight, so these
 * shapes mirror spec §5 exactly and are backed by `mockTasks.ts` until those land. When #27/#28 merge, swap the local
 * types for the `@hysen/shared` exports (`AgentTask`, `TaskStats`, …) without touching the components.
 */

export const TASK_OUTCOMES = ["DONE", "FAILED", "CANCELLED", "UNREPORTED"] as const;
export type TaskOutcome = (typeof TASK_OUTCOMES)[number];

export const PERIODS = ["day", "week", "month"] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABEL: Record<Period, string> = { day: "Day", week: "Week", month: "Month" };

export interface TaskRef {
  kind: "issue" | "pr" | "commit" | "url";
  url: string;
  label?: string;
}

export interface TaskStatsRange {
  from: string;
  to: string;
  tz: string;
  label: string;
}

export interface TaskTotals {
  worked: number;
  started: number;
  done: number;
  failed: number;
  cancelled: number;
  unreported: number;
  in_progress: number;
  active_seconds: number;
  blocked_seconds: number;
  avg_done_seconds: number;
}

export interface TaskBucket {
  start: string;
  label: string;
  worked: number;
  done: number;
  active_seconds: number;
}

export interface TaskStats {
  agent_id: string;
  period: Period;
  range: TaskStatsRange;
  totals: TaskTotals;
  buckets: TaskBucket[];
}

/** A row from `GET /activity/agents/{id}/tasks` — no long text. */
export interface AgentTaskRow {
  task_id: string;
  job_id: string | null;
  title: string;
  /** `null` while the task is still open (spec §5.2: no `IN_PROGRESS` in TASK_OUTCOME). */
  outcome: TaskOutcome | null;
  last_state: string | null;
  progress: number | null;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  blocked_seconds: number | null;
  refs: TaskRef[];
  has_approach: boolean;
  has_resolution: boolean;
  /** #71: total tokens for this task (list column). */
  total_tokens?: number | null;
}

export interface AgentTaskList {
  tasks: AgentTaskRow[];
  next_cursor?: string | null;
}

export interface TaskTimelineEntry {
  at: string;
  kind: string;
  label: string;
}

/** `GET /activity/tasks/{task_id}` — the full row plus agent identity and a timeline. */
export interface AgentTaskDetail extends AgentTaskRow {
  detail: string | null;
  approach: string | null;
  resolution: string | null;
  agent: { agent_id: string; email: string; name: string | null };
  timeline: TaskTimelineEntry[];
  /** #71: tokens consumed by this task; `null` when the task has no usage. */
  usage?: import("./usage").TaskUsage | null;
}

export const TZ_DEFAULT = "Asia/Ho_Chi_Minh";

const OUTCOME_STYLES: Record<TaskOutcome | "OPEN", string> = {
  DONE: "bg-emerald-500/15 text-emerald-300",
  FAILED: "bg-rose-500/15 text-rose-300",
  CANCELLED: "bg-amber-500/15 text-amber-300",
  UNREPORTED: "bg-white/10 text-muted",
  OPEN: "bg-sky-500/15 text-sky-300",
};

export function outcomeClass(outcome: TaskOutcome | null): string {
  return outcome ? (OUTCOME_STYLES[outcome] ?? OUTCOME_STYLES.UNREPORTED) : OUTCOME_STYLES.OPEN;
}

export function outcomeLabel(outcome: TaskOutcome | null): string {
  return outcome ?? "IN PROGRESS";
}

/** "3h 20m" / "12m" / "45s" — used for durations and active time. */
export function duration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "—";
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days}d ${restHours}h` : `${days}d`;
}

/** Today's date in the statistics timezone, as `YYYY-MM-DD`. */
export function todayInTz(tz: string = TZ_DEFAULT): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  // en-CA renders YYYY-MM-DD already; guard anyway.
  return /^\d{4}-\d{2}-\d{2}$/u.test(parts) ? parts : new Date().toISOString().slice(0, 10);
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/u;

function parseIsoDate(date: string): { y: number; m: number; d: number } {
  const match = ISO_DATE.exec(date);
  if (!match) return { y: 1970, m: 1, d: 1 };
  return { y: Number(match[1]), m: Number(match[2]), d: Number(match[3]) };
}

function formatIsoDate(y: number, m: number, d: number): string {
  return `${y.toString().padStart(4, "0")}-${m.toString().padStart(2, "0")}-${d.toString().padStart(2, "0")}`;
}

/**
 * Shift a `YYYY-MM-DD` anchor by `delta` periods. Pure calendar arithmetic — the server resolves
 * the anchor against the statistics timezone, so the client never converts timezones itself.
 */
export function shiftDate(date: string, period: Period, delta: number): string {
  const { y, m, d } = parseIsoDate(date);
  const base = new Date(Date.UTC(y, m - 1, d));
  if (period === "day") base.setUTCDate(base.getUTCDate() + delta);
  else if (period === "week") base.setUTCDate(base.getUTCDate() + 7 * delta);
  else base.setUTCMonth(base.getUTCMonth() + delta);
  return formatIsoDate(base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate());
}

/** `#123` → GitHub issue URL, `pr-12`/`#!12` style ids pass through unchanged. */
export function jobHref(jobId: string | null): string | null {
  if (!jobId) return null;
  const match = /^#(\d+)$/u.exec(jobId.trim());
  return match ? `https://github.com/hysentek/cf-agent-bus/issues/${match[1]}` : null;
}

export function formatDateTime(iso: string | null, tz: string = TZ_DEFAULT): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(at));
}

/**
 * `/activity/tasks/{id}` returns raw `presence_events` rows, not the `{ at, kind, label }` shape the drawer
 * renders (#64). Normalise them here so a payload change cannot crash the panel again.
 */
export function normalizeTimeline(entries: unknown): TaskTimelineEntry[] {
  if (!Array.isArray(entries)) return [];
  return entries
    .map((raw) => {
      const event = raw as Record<string, unknown>;
      const meta = (event["metadata"] ?? {}) as Record<string, unknown>;
      const kind = String(event["event_type"] ?? event["kind"] ?? "event");
      const at = String(event["created_at"] ?? event["at"] ?? "");
      return { at, kind, label: describeTimelineEvent(kind, meta) };
    })
    .filter((entry) => entry.at !== "" || entry.label !== "");
}

function describeTimelineEvent(kind: string, meta: Record<string, unknown>): string {
  const task = (meta["current_task"] ?? null) as Record<string, unknown> | null;
  if (kind === "agent.task") {
    const outcome = String(meta["outcome"] ?? "task");
    return `Task finished: ${outcome}`;
  }
  if (kind === "agent.activity") {
    if (task) {
      const title = String(task["title"] ?? "(untitled)");
      const state = String(task["state"] ?? "RUNNING");
      const progress = typeof task["progress"] === "number" ? ` · ${task["progress"]}%` : "";
      return `Task reported: ${title} · ${state}${progress}`;
    }
    const previous = meta["previous_job_id"];
    if (previous) return `Task cleared (job ${String(previous)})`;
    return `Presence: ${String(meta["activity_status"] ?? "IDLE")}`;
  }
  return kind;
}
