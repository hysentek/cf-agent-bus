/**
 * Mock task history for the agent detail page (issue #29, spec #26 §5).
 *
 * Only used in a dev build with `?mock=1` — the same switch as `mockActivity.ts`:
 *   http://localhost:5173/?mock=1#/live/agent/<agent_id>
 *
 * When #27 (`agent_tasks`) and #28 (`/tasks/*` API) merge, delete this file and let the page hit the API.
 */

import { ApiError } from "./api";
import {
  TZ_DEFAULT,
  type AgentTaskDetail,
  type AgentTaskRow,
  type Period,
  type TaskRef,
  type TaskStats,
  type TaskBucket,
  type TaskOutcome,
  type TaskTotals,
} from "./tasks";

const DAY_MS = 86_400_000;

/**
 * Dev-only scenario switch for the empty/error states of issue #54:
 *   ?mock=1&state=never   agent never reported a task
 *   ?mock=1&state=idle    reported before, idle now
 *   ?mock=1&state=empty   has history, but nothing in the selected period
 *   ?mock=1&state=error   backend answers 503 schema_not_ready
 */
export type MockScenario = "normal" | "never" | "idle" | "empty" | "error";

export function mockScenario(): MockScenario {
  if (typeof window === "undefined") return "normal";
  const hash = window.location.hash;
  const fromHash = hash.includes("?") ? new URLSearchParams(hash.slice(hash.indexOf("?") + 1)) : null;
  const value = fromHash?.get("state") ?? new URLSearchParams(window.location.search).get("state");
  return value === "never" || value === "idle" || value === "empty" || value === "error" ? value : "normal";
}

const ZERO_COUNTS = { worked: 0, done: 0 };
const MOCK_COUNTS = { today: { worked: 1, done: 1 }, week: { worked: 3, done: 2 }, month: { worked: 5, done: 3 } };

/** `task_counts` fixture: #52's contract is `null` when history cannot be read. */
export function mockTaskCounts(): Record<"today" | "week" | "month", { worked: number; done: number }> | null {
  const scenario = mockScenario();
  if (scenario === "error") return null;
  if (scenario === "never") return { today: ZERO_COUNTS, week: ZERO_COUNTS, month: ZERO_COUNTS };
  if (scenario === "empty") return { today: ZERO_COUNTS, week: ZERO_COUNTS, month: { worked: 2, done: 1 } };
  return MOCK_COUNTS;
}

/** `job_history` fixture — empty when the agent never reported. */
export function mockJobHistory(): Record<string, unknown>[] {
  const scenario = mockScenario();
  if (scenario === "never" || scenario === "error") return [];
  return [
    { event: "agent.activity", at: new Date(Date.now() - 20 * 60_000).toISOString(), metadata: { job_id: "#29" } },
    { event: "agent.activity", at: new Date(Date.now() - 3 * 3_600_000).toISOString(), metadata: { job_id: "#26" } },
  ];
}

/** Mirrors the backend contract from #52 so the dashboard can be built before it lands. */
export function mockStatsError(): ApiError {
  return new ApiError(
    503,
    "schema_not_ready",
    "agent_tasks table is not available — run the 0004 migration on this database",
    undefined,
    "mock-9f2c7d41",
  );
}

function zeroStats(agentId: string, period: Period, date: string, tz: string): TaskStats {
  const { from, to, label } = mockRange(period, date);
  const buckets: TaskBucket[] = period === "day"
    ? Array.from({ length: 24 }, (_, hour) => {
        const start = new Date(from.getTime() + hour * HOUR);
        return { start: start.toISOString(), label: `${hour.toString().padStart(2, "0")}h`, worked: 0, done: 0, active_seconds: 0 };
      })
    : Array.from({ length: Math.round((to.getTime() - from.getTime()) / DAY_MS) }, (_, index) => {
        const start = new Date(from.getTime() + index * DAY_MS);
        return { start: start.toISOString(), label: `T${((start.getDay() + 6) % 7) + 2} ${start.getDate()}/${start.getMonth() + 1}`, worked: 0, done: 0, active_seconds: 0 };
      });
  return {
    agent_id: agentId,
    period,
    range: { from: from.toISOString(), to: to.toISOString(), tz, label },
    totals: { worked: 0, started: 0, done: 0, failed: 0, cancelled: 0, unreported: 0, in_progress: 0, active_seconds: 0, blocked_seconds: 0, avg_done_seconds: 0 },
    buckets,
  };
}

interface MockTask {
  task_id: string;
  job_id: string | null;
  title: string;
  outcome: TaskOutcome | null;
  last_state: string;
  progress: number | null;
  startedAt: Date;
  endedAt: Date | null;
  blockedSeconds: number;
  detail: string;
  approach: string | null;
  resolution: string | null;
  refs: TaskRef[];
}

const HOUR = 3_600_000;

function refsFor(jobId: string | null): TaskRef[] {
  const match = jobId ? /^#(\d+)$/u.exec(jobId) : null;
  if (!match) return [];
  return [
    { kind: "issue", url: `https://github.com/hysentek/cf-agent-bus/issues/${match[1]}`, label: match[0] },
  ];
}

/** Anchor: "today" at 09:00 in the statistics timezone-ish (mock only). */
const anchor = (() => {
  const now = new Date();
  const at = new Date(now);
  at.setHours(9, 0, 0, 0);
  return at;
})();

const TASKS: MockTask[] = [
  {
    task_id: "t-29-1",
    job_id: "#29",
    title: "Agent detail page: task stats by day/week/month",
    outcome: null,
    last_state: "RUNNING",
    progress: 55,
    startedAt: new Date(anchor.getTime() - 2.5 * HOUR),
    endedAt: null,
    blockedSeconds: 0,
    detail: "Build route #/live/agent/<id>, Day/Week/Month tabs, task list + detail drawer.",
    approach:
      "1) Read spec #26 §5–§6.1 and the mock shape.\n2) Build the page + components first, using mock data via ?mock=1.\n3) Wire /tasks/stats, /tasks and /tasks/{id} after #27/#28 merge.",
    resolution: null,
    refs: refsFor("#29"),
  },
  {
    task_id: "t-29-2",
    job_id: "#26",
    title: "Read the Agent Task History epic and scope issue #29",
    outcome: "DONE",
    last_state: "DONE",
    progress: 100,
    startedAt: new Date(anchor.getTime() - 6 * HOUR),
    endedAt: new Date(anchor.getTime() - 5 * HOUR),
    blockedSeconds: 300,
    detail: "Read #26 (spec), #27, #28, #30 and #31 to map dependencies and boundaries.",
    approach: "Read the epic body + 4 sub-issues, note the dependency on #28 (API) and #30 (Network cleanup).",
    resolution:
      "Confirm #29 can start against mocks; merge after #30 because both touch App.tsx / LiveActivity / AgentCard.",
    refs: refsFor("#26"),
  },
  {
    task_id: "t-29-3",
    job_id: "pr-13",
    title: "Finish #5: realtime patch + live feed for Live Activity",
    outcome: "DONE",
    last_state: "DONE",
    progress: 100,
    startedAt: new Date(anchor.getTime() - 28 * HOUR),
    endedAt: new Date(anchor.getTime() - 22 * HOUR),
    blockedSeconds: 1800,
    detail: "useBusFrames patch theo agent_id, FeedPanel cap 200, Network filter BUSY/IDLE.",
    approach: "Split lib/activity.ts into pure helpers and check them with node type-stripping before wiring the UI.",
    resolution: "PR #13 merge qua #24; unit check 5/5; worker 51 test pass.",
    refs: [{ kind: "pr", url: "https://github.com/hysentek/cf-agent-bus/pull/13", label: "PR #13" }],
  },
  {
    task_id: "t-29-4",
    job_id: "#6",
    title: "Cross-acceptance for the #6 backend (D1–D6)",
    outcome: "FAILED",
    last_state: "DONE",
    progress: 100,
    startedAt: new Date(anchor.getTime() - 3 * DAY_MS),
    endedAt: new Date(anchor.getTime() - 3 * DAY_MS + 3 * HOUR),
    blockedSeconds: 600,
    detail: "Run SLOW=1 local-e2e independently and check the 6 DoD §9 items.",
    approach: "Run the harness on main 67f7371 and record evidence per item instead of trusting dev04's report.",
    resolution: "D1–D6 PASS but 2 bridge cases SKIP; marked FAILED for the 'complete harness' item so the gap is not hidden.",
    refs: [],
  },
  {
    task_id: "t-29-5",
    job_id: "pr-9",
    title: "Trang Live Activity: summary tiles, filter, grid/table",
    outcome: "DONE",
    last_state: "DONE",
    progress: 100,
    startedAt: new Date(anchor.getTime() - 4 * DAY_MS),
    endedAt: new Date(anchor.getTime() - 4 * DAY_MS + 5 * HOUR),
    blockedSeconds: 0,
    detail: "Build pages/LiveActivity.tsx + components/activity/* on mock data.",
    approach: "Mock per spec §5.2, every helper pure so it is testable with node.",
    resolution: "PR #9 merged; desktop/mobile/table screenshots attached.",
    refs: [{ kind: "pr", url: "https://github.com/hysentek/cf-agent-bus/pull/9", label: "PR #9" }],
  },
  {
    task_id: "t-29-6",
    job_id: null,
    title: "Clear the MCP credential warning on dev02",
    outcome: "CANCELLED",
    last_state: "CANCELLED",
    progress: null,
    startedAt: new Date(anchor.getTime() - 5 * DAY_MS),
    endedAt: new Date(anchor.getTime() - 5 * DAY_MS + 40 * 60_000),
    blockedSeconds: 0,
    detail: "The cloudflare-mcp warning 'credential templates require a credentials provider'.",
    approach: "Check the journal to see whether agent-bus causes it.",
    resolution: null,
    refs: [],
  },
  {
    task_id: "t-29-7",
    job_id: "#15",
    title: "Review migration 0003 + the current_task schema before using it",
    outcome: "UNREPORTED",
    last_state: "RUNNING",
    progress: 80,
    startedAt: new Date(anchor.getTime() - 12 * DAY_MS),
    endedAt: null,
    blockedSeconds: 7200,
    detail: "Check the current_task/task_updated_at columns and the index.",
    approach: "Read the migration and compare it with spec §4.1.",
    resolution: null,
    refs: refsFor("#15"),
  },
  {
    task_id: "t-29-8",
    job_id: "pr-3",
    title: "Docs PR: dev02 deploy status + guard semantics",
    outcome: "DONE",
    last_state: "DONE",
    progress: 100,
    startedAt: new Date(anchor.getTime() - 33 * DAY_MS),
    endedAt: new Date(anchor.getTime() - 33 * DAY_MS + 2 * HOUR),
    blockedSeconds: 0,
    detail: "Status page + README link.",
    approach: "Apply the frozen patch and fix the 'blocked on credentials' line.",
    resolution: "PR plugin#3 merged; the guard still holds.",
    refs: [{ kind: "pr", url: "https://github.com/hysentek/cf-agent-bus/pull/3", label: "plugin#3" }],
  },
];

function startOfDay(date: Date): Date {
  const copy = new Date(date.getTime());
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function isoDateString(date: Date): string {
  // en-CA gives YYYY-MM-DD; build it explicitly so the anchor stays tz-stable for mocks.
  const y = date.getFullYear();
  const m = `${date.getMonth() + 1}`.padStart(2, "0");
  const d = `${date.getDate()}`.padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Range for a period anchored on `date` (`YYYY-MM-DD`), resolved in the statistics timezone. */
export function mockRange(period: Period, date: string): { from: Date; to: Date; label: string } {
  const parts = date.split("-").map((part) => Number(part));
  const y = parts[0] ?? 1970;
  const m = parts[1] ?? 1;
  const d = parts[2] ?? 1;
  const anchorDay = new Date(y, m - 1, d);
  if (period === "day") {
    const from = startOfDay(anchorDay);
    const to = new Date(from.getTime() + DAY_MS);
    return { from, to, label: `${d}/${m}/${y}` };
  }
  if (period === "week") {
    const dow = (anchorDay.getDay() + 6) % 7; // Monday = 0
    const from = startOfDay(new Date(anchorDay.getTime() - dow * DAY_MS));
    const to = new Date(from.getTime() + 7 * DAY_MS);
    const last = new Date(to.getTime() - DAY_MS);
    return {
      from,
      to,
      label: `Week ${isoWeek(from)} · ${from.getDate()}–${last.getDate()}/${last.getMonth() + 1}/${last.getFullYear()}`,
    };
  }
  const from = new Date(y, m - 1, 1);
  const to = new Date(y, m - 1 + 1, 1);
  return { from, to, label: `Month ${m}/${y}` };
}

function isoWeek(date: Date): number {
  const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = (target.getUTCDay() + 6) % 7;
  target.setUTCDate(target.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(target.getUTCFullYear(), 0, 4));
  const diff = target.getTime() - firstThursday.getTime();
  return 1 + Math.round(diff / (7 * DAY_MS));
}

function overlaps(task: MockTask, from: Date, to: Date): boolean {
  const start = task.startedAt.getTime();
  const end = task.endedAt ? task.endedAt.getTime() : Date.now();
  return start < to.getTime() && end >= from.getTime();
}

function durationSeconds(task: MockTask): number | null {
  if (!task.endedAt) return null;
  return Math.max(0, Math.round((task.endedAt.getTime() - task.startedAt.getTime()) / 1000));
}

function toRow(task: MockTask): AgentTaskRow {
  return {
    task_id: task.task_id,
    job_id: task.job_id,
    title: task.title,
    outcome: task.outcome,
    last_state: task.last_state,
    progress: task.progress,
    started_at: task.startedAt.toISOString(),
    ended_at: task.endedAt ? task.endedAt.toISOString() : null,
    duration_seconds: durationSeconds(task),
    blocked_seconds: task.blockedSeconds,
    refs: task.refs,
    has_approach: Boolean(task.approach),
    has_resolution: Boolean(task.resolution),
  };
}

export function mockStats(agentId: string, period: Period, date: string, tz: string = TZ_DEFAULT): TaskStats {
  const scenario = mockScenario();
  if (scenario === "never" || scenario === "empty") return zeroStats(agentId, period, date, tz);
  const { from, to, label } = mockRange(period, date);
  const inRange = TASKS.filter((task) => overlaps(task, from, to));

  const totals: TaskTotals = {
    worked: inRange.length,
    started: inRange.filter((task) => task.startedAt >= from && task.startedAt < to).length,
    done: inRange.filter((task) => task.outcome === "DONE").length,
    failed: inRange.filter((task) => task.outcome === "FAILED").length,
    cancelled: inRange.filter((task) => task.outcome === "CANCELLED").length,
    unreported: inRange.filter((task) => task.outcome === "UNREPORTED").length,
    in_progress: inRange.filter((task) => task.outcome === null).length,
    active_seconds: inRange.reduce((sum, task) => sum + (durationSeconds(task) ?? 0), 0),
    blocked_seconds: inRange.reduce((sum, task) => sum + task.blockedSeconds, 0),
    avg_done_seconds: 0,
  };
  const doneTasks = inRange.filter((task) => task.outcome === "DONE" && task.endedAt);
  totals.avg_done_seconds = doneTasks.length
    ? Math.round(doneTasks.reduce((sum, task) => sum + (durationSeconds(task) ?? 0), 0) / doneTasks.length)
    : 0;

  const buckets: TaskBucket[] = [];
  if (period === "day") {
    for (let hour = 0; hour < 24; hour++) {
      const start = new Date(from.getTime() + hour * HOUR);
      const end = new Date(start.getTime() + HOUR);
      const hit = inRange.filter((task) => overlaps(task, start, end));
      buckets.push({
        start: start.toISOString(),
        label: `${hour.toString().padStart(2, "0")}h`,
        worked: hit.length,
        done: hit.filter((task) => task.outcome === "DONE").length,
        active_seconds: hit.reduce((sum, task) => sum + (durationSeconds(task) ?? 0), 0),
      });
    }
  } else {
    const days = Math.round((to.getTime() - from.getTime()) / DAY_MS);
    for (let index = 0; index < days; index++) {
      const start = new Date(from.getTime() + index * DAY_MS);
      const end = new Date(start.getTime() + DAY_MS);
      const hit = inRange.filter((task) => overlaps(task, start, end));
      buckets.push({
        start: start.toISOString(),
        label: `T${((start.getDay() + 6) % 7) + 2} ${start.getDate()}/${start.getMonth() + 1}`,
        worked: hit.length,
        done: hit.filter((task) => task.outcome === "DONE").length,
        active_seconds: hit.reduce((sum, task) => sum + (durationSeconds(task) ?? 0), 0),
      });
    }
  }

  return {
    agent_id: agentId,
    period,
    range: { from: from.toISOString(), to: to.toISOString(), tz, label },
    totals,
    buckets,
  };
}

export function mockTaskList(
  _agentId: string,
  fromIso: string,
  toIso: string,
  options: { outcome?: string; q?: string } = {},
): AgentTaskRow[] {
  const scenario = mockScenario();
  if (scenario === "never" || scenario === "empty") return [];
  const from = new Date(fromIso);
  const to = new Date(toIso);
  const rows = TASKS.filter((task) => overlaps(task, from, to))
    .filter((task) => (options.outcome ? task.outcome === options.outcome : true))
    .filter((task) =>
      options.q ? task.title.toLowerCase().includes(options.q.toLowerCase()) : true,
    )
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())
    .map(toRow);
  return rows;
}

export function mockTaskDetail(taskId: string): AgentTaskDetail | null {
  const task = TASKS.find((item) => item.task_id === taskId);
  if (!task) return null;
  return {
    ...toRow(task),
    detail: task.detail,
    approach: task.approach,
    resolution: task.resolution,
    agent: { agent_id: "mock", email: "dev02@example.com", name: "Developer Agent 02" },
    timeline: [
      { at: task.startedAt.toISOString(), kind: "agent.activity", label: `Started: ${task.title}` },
      ...(task.progress !== null
        ? [
            {
              at: new Date(task.startedAt.getTime() + 40 * 60_000).toISOString(),
              kind: "agent.activity",
              label: `Progress ${task.progress}%`,
            },
          ]
        : []),
      ...(task.endedAt
        ? [{ at: task.endedAt.toISOString(), kind: "agent.task", label: `Finished: ${task.outcome ?? "—"}` }]
        : []),
    ],
  };
}

export { isoDateString };
