import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@hysen/shared";
import { api, ApiError, apiPaths } from "../lib/api";
import type { LiveAgent } from "../lib/activity";
import { AGENT_EVENT_RE, frameAgentId, useBusFrames } from "../lib/busEvents";
import { mockEnabled } from "../lib/devMock";
import { MOCK_ACTIVITY } from "../lib/mockActivity";
import { mockScenario, mockStats, mockStatsError, mockTaskCounts, mockJobHistory, mockTaskDetail, mockTaskList } from "../lib/mockTasks";
import { periodWord, taskPresence, type TaskCounts } from "../lib/taskPresence";
import {
  PERIOD_LABEL,
  normalizeTimeline,
  TZ_DEFAULT,
  shiftDate,
  todayInTz,
  type AgentTaskDetail,
  type AgentTaskRow,
  type Period,
  type TaskOutcome,
  type TaskStats,
} from "../lib/tasks";
import { Empty, ErrorNote, Icon, Skeleton, Tabs } from "../components/ui";
import AgentHeader from "../components/agent/AgentHeader";
import CurrentTaskPanel from "../components/agent/CurrentTaskPanel";
import PeriodPicker from "../components/agent/PeriodPicker";
import TaskStatsTiles from "../components/agent/TaskStatsTiles";
import TaskBarChart from "../components/agent/TaskBarChart";
import TaskList from "../components/agent/TaskList";
import TaskDetailDrawer from "../components/agent/TaskDetailDrawer";
import UsageTile from "../components/agent/UsageTile";
import UsageBarChart from "../components/agent/UsageBarChart";
import { hasNoUsage, normalizeUsage, USAGE_DOCS_HREF, type UsageCounts, type UsageStats } from "../lib/usage";
import { mockUsageCounts, mockUsageError, mockUsageScenario, mockUsageStats, mockTaskUsage } from "../lib/mockUsage";
import DrawerBoundary from "../components/agent/DrawerBoundary";

interface AgentDetailResponse {
  agent: LiveAgent;
  job_history: Record<string, unknown>[];
  actions: Record<string, unknown>[];
  connections: Record<string, unknown>[];
  /** #52: `null` means the backend could not read task history (see `503 schema_not_ready`). */
  task_counts?: TaskCounts;
  /** #71: today/week/month token totals; `null` when the usage table cannot be read. */
  usage_counts?: UsageCounts | null;
}

const PAGE_LIMIT = 25;

/**
 * Agent detail page (issue #29, spec #26 §6.1, empty/error states from #54).
 * Route: `#/live/agent/<agent_id>`; opens from a Live Activity card or table row.
 *
 * `/tasks/*` failure modes are contractual since #52: `503 schema_not_ready` (or `task_counts: null`)
 * means "the backend cannot read history", which is different from "this agent has no tasks".
 */
export default function AgentDetail({
  me,
  agentId,
  tick,
  onBack,
  onCompose,
}: {
  me: User;
  agentId: string;
  tick: number;
  onBack: () => void;
  /** #41: open Direct Messages Compose pre-filled for this agent. */
  onCompose?: (agentId: string) => void;
}) {
  const mock = useMemo(() => mockEnabled(), []);
  const [agent, setAgent] = useState<LiveAgent | null>(null);
  const [tab, setTab] = useState<"tasks" | "activity">("tasks");
  const [actions, setActions] = useState<Record<string, unknown>[]>([]);
  const [connections, setConnections] = useState<Record<string, unknown>[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadingAgent, setLoadingAgent] = useState(true);
  const [taskCounts, setTaskCounts] = useState<TaskCounts>(null);
  const [usageCounts, setUsageCounts] = useState<UsageCounts | null>(null);
  const [usageStats, setUsageStats] = useState<UsageStats | null>(null);
  const [usageBusy, setUsageBusy] = useState(false);
  const [usageError, setUsageError] = useState<ApiError | Error | null>(null);
  const [chartMetric, setChartMetric] = useState<"tasks" | "tokens">("tasks");
  const [jobHistory, setJobHistory] = useState<Record<string, unknown>[]>([]);
  /** Backend/API failure for the period statistics — kept as an object so code + trace_id can be shown. */
  const [statsError, setStatsError] = useState<ApiError | Error | null>(null);

  const [period, setPeriod] = useState<Period>("week");
  const [date, setDate] = useState(() => todayInTz(TZ_DEFAULT));
  const [stats, setStats] = useState<TaskStats | null>(null);
  const [statsBusy, setStatsBusy] = useState(false);

  const [tasks, setTasks] = useState<AgentTaskRow[]>([]);
  const [listBusy, setListBusy] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<"" | TaskOutcome>("");
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [selectedTask, setSelectedTask] = useState<AgentTaskDetail | null>(null);
  const [taskBusy, setTaskBusy] = useState(false);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const agentRow = useMemo(() => agent ?? null, [agent]);
  const rangeFrom = stats?.range.from ?? null;
  const rangeTo = stats?.range.to ?? null;

  // ---------------------------------------------------------------- agent header (existing API)
  const loadAgent = useCallback(async () => {
    setLoadingAgent(true);
    try {
      if (mock) {
        const base = MOCK_ACTIVITY.agents.find((row) => row.agent_id === agentId) ?? MOCK_ACTIVITY.agents[0]!;
        const scenario = mockScenario();
        // #54 fixtures: "normal" keeps the sample job; the other scenarios clear it so each empty state
        // can be captured, and only "never"/"error" also wipe task_updated_at.
        const found =
          scenario === "normal"
            ? base
            : {
                ...base,
                current_task: null,
                task_updated_at: scenario === "never" || scenario === "error" ? null : base.task_updated_at,
              };
        setAgent(found);
        setActions([]);
        setConnections([]);
        setTaskCounts(mockTaskCounts());
        setJobHistory(mockJobHistory());
        setUsageCounts(mockUsageCounts());
      } else {
        const data = await api<AgentDetailResponse>(apiPaths.activityAgent(agentId));
        setAgent(data.agent);
        setActions(data.actions ?? []);
        setConnections(data.connections ?? []);
        setTaskCounts(data.task_counts ?? null);
        setJobHistory(data.job_history ?? []);
        setUsageCounts(data.usage_counts ?? null);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the agent");
    } finally {
      setLoadingAgent(false);
    }
  }, [agentId, mock]);

  useEffect(() => {
    void loadAgent();
  }, [loadAgent, tick]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  // ---------------------------------------------------------------- stats for the period
  const loadStats = useCallback(async () => {
    setStatsBusy(true);
    try {
      if (mock) {
        if (mockScenario() === "error") throw mockStatsError();
        setStats(mockStats(agentId, period, date, TZ_DEFAULT));
      } else {
        const params = new URLSearchParams({ period, date, tz: TZ_DEFAULT });
        const data = await api<TaskStats>(apiPaths.taskStats(agentId, `?${params.toString()}`));
        setStats(data);
      }
      setStatsError(null);
    } catch (err) {
      setStatsError(err instanceof Error ? err : new Error("Could not load task statistics"));
      setStats(null);
    } finally {
      setStatsBusy(false);
    }
  }, [agentId, date, mock, period]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  // ---------------------------------------------------------------- token usage for the same period (#72)
  const loadUsage = useCallback(async () => {
    setUsageBusy(true);
    try {
      if (mock) {
        if (mockUsageScenario() === "error") throw mockUsageError();
        setUsageStats(mockUsageStats(agentId, period, date));
      } else {
        const params = new URLSearchParams({ period, date, tz: TZ_DEFAULT });
        setUsageStats(await api<UsageStats>(apiPaths.usageStats(agentId, `?${params.toString()}`)));
      }
      setUsageError(null);
    } catch (err) {
      setUsageError(err instanceof Error ? err : new Error("Could not load token usage"));
      setUsageStats(null);
    } finally {
      setUsageBusy(false);
    }
  }, [agentId, date, mock, period]);

  useEffect(() => {
    void loadUsage();
  }, [loadUsage]);

  // ---------------------------------------------------------------- task list for the range
  const loadTasks = useCallback(
    async (append: boolean, nextCursor: string | null) => {
      if (!rangeFrom || !rangeTo) return;
      setListBusy(true);
      try {
        if (mock) {
          const rows = mockTaskList(agentId, rangeFrom, rangeTo, { outcome, q: debouncedQuery });
          setTasks(rows);
          setCursor(null);
        } else {
          const params = new URLSearchParams({ from: rangeFrom, to: rangeTo, limit: String(PAGE_LIMIT) });
          if (outcome) params.set("outcome", outcome);
          if (debouncedQuery.trim()) params.set("q", debouncedQuery.trim());
          if (append && nextCursor) params.set("cursor", nextCursor);
          const data = await api<{ tasks: AgentTaskRow[]; next_cursor?: string | null }>(
            apiPaths.agentTasks(agentId, `?${params.toString()}`),
          );
          setTasks((previous) => (append ? [...previous, ...data.tasks] : data.tasks));
          setCursor(data.next_cursor ?? null);
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load the task list");
      } finally {
        setListBusy(false);
      }
    },
    [agentId, debouncedQuery, mock, outcome, rangeFrom, rangeTo],
  );

  useEffect(() => {
    void loadTasks(false, null);
  }, [loadTasks]);

  // 250 ms debounce for the task search.
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  // ---------------------------------------------------------------- task drawer
  const openTask = useCallback(
    async (taskId: string) => {
      setDrawerTaskId(taskId);
      setTaskBusy(true);
      setTaskError(null);
      try {
        if (mock) {
          const detail = mockTaskDetail(taskId);
          setSelectedTask(detail ? { ...detail, usage: mockTaskUsage(detail.task_id) } : detail);
          if (!detail) setTaskError("Task not found (mock).");
        } else {
          // `GET /activity/tasks/{id}` returns `{ task, agent, timeline }` (#64) — not a flat row.
          const res = await api<{
            task: AgentTaskDetail;
            agent: AgentTaskDetail["agent"];
            timeline: AgentTaskDetail["timeline"];
          }>(apiPaths.task(taskId));
          setSelectedTask({
            ...res.task,
            agent: res.agent,
            timeline: normalizeTimeline(res.timeline),
            refs: Array.isArray(res.task?.refs) ? res.task.refs : [],
            usage: normalizeUsage((res.task as { usage?: unknown } | undefined)?.usage),
          });
        }
      } catch (err) {
        setTaskError(err instanceof Error ? err.message : "Could not load task details");
      } finally {
        setTaskBusy(false);
      }
    },
    [mock],
  );

  const closeTask = useCallback(() => {
    setDrawerTaskId(null);
    setSelectedTask(null);
    setTaskError(null);
  }, []);

  // ---------------------------------------------------------------- realtime: refetch on this agent's events
  const refetchTimer = useRef<number | null>(null);
  useBusFrames((frame) => {
    const name = frame["event"];
    if (typeof name !== "string" || !AGENT_EVENT_RE.test(name)) return;
    const frameAgent = frameAgentId(frame);
    if (frameAgent !== agentId) return;
    // `agent.usage` is already coalesced server-side to one frame per ~10 s window (#70), so refetch the token
    // stats immediately instead of waiting for the shared debounce — that keeps the tile update inside the
    // ~10 s acceptance budget.
    if (name === "agent.usage") {
      void loadUsage();
      return;
    }
    if (refetchTimer.current !== null) return;
    // Coalesce bursts of progress frames into one refetch, but keep it short: #51 acceptance measured
    // 2.07–2.15 s end-to-end with a 1 s debounce, which is too close to the 2 s bar (#64 follow-up).
    refetchTimer.current = window.setTimeout(() => {
      refetchTimer.current = null;
      void loadStats();
      void loadTasks(false, null);
      void loadUsage();
    }, 400);
  });

  useEffect(
    () => () => {
      if (refetchTimer.current !== null) window.clearTimeout(refetchTimer.current);
    },
    [],
  );

  const periodLabel =
    stats?.range.label ?? `${PERIOD_LABEL[period]} · ${date.split("-").reverse().join("/")}`;
  const presence = taskPresence({
    task_counts: taskCounts,
    job_history_length: jobHistory.length,
    task_updated_at: agentRow?.task_updated_at ?? null,
  });
  const historyUnavailable = taskCounts === null;
  const latestTask = useMemo(() => {
    const row = tasks[0];
    if (!row) return null;
    return { task_id: row.task_id, title: row.title, at: row.started_at };
  }, [tasks]);
  const periodEmpty = Boolean(stats) && stats!.totals.worked === 0;
  const monthHasTasks = (taskCounts?.month.worked ?? 0) > 0;
  const statsIsError = Boolean(statsError);

  if (loadingAgent && !agentRow) {
    return (
      <div className="space-y-4">
        <button type="button" className="btn-ghost" onClick={onBack}>
          ← Live Activity
        </button>
        <div className="space-y-4" aria-busy="true" aria-label="Loading agent">
          <div className="card space-y-3 p-4">
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-3 w-1/4" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <div className="card space-y-3 p-4">
            <Skeleton className="h-4 w-1/4" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-2 w-full" />
          </div>
        </div>
      </div>
    );
  }

  if (!agentRow) {
    return (
      <div className="space-y-4">
        <button type="button" className="btn-ghost" onClick={onBack}>
          ← Live Activity
        </button>
        <ErrorNote error={error ?? "Agent not found"} />
        <Empty>This agent does not exist or has never been active.</Empty>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <button type="button" className="btn-ghost" onClick={onBack}>
        ← Live Activity
      </button>
      <ErrorNote error={error} />

      <AgentHeader
        agent={agentRow}
        onCompose={() => onCompose?.(agentRow.agent_id)}
        taskCounts={taskCounts}
        historyUnavailable={historyUnavailable}
        usageCounts={usageCounts}
        usageUnavailable={usageError !== null}
      />
      <CurrentTaskPanel
        agent={agentRow}
        now={now}
        presence={presence}
        lastTask={latestTask}
        onOpenLastTask={(taskId) => void openTask(taskId)}
        historyUnavailable={historyUnavailable}
      />

      {statsIsError && (
        <div role="alert" className="card card-danger space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Icon name="alert" className="text-danger" />
            <span className="text-sm font-medium text-fg">Could not read the agent task statistics</span>
            {statsError instanceof ApiError && <span className="badge badge-danger">{statsError.code}</span>}
            {statsError instanceof ApiError && <span className="badge badge-muted">HTTP {statsError.status}</span>}
          </div>
          <p className="text-sm text-muted">{statsError?.message}</p>
          {statsError instanceof ApiError && statsError.traceId && (
            <p className="font-mono text-[11px] text-dim">trace_id: {statsError.traceId}</p>
          )}
          <p className="text-xs text-dim">
            This is a backend error, not “the agent has no tasks”. Try <button type="button" className="text-cyan hover:underline" onClick={() => void loadStats()}>reload</button>{" "}
            or report it to the backend owner with the trace_id above.
          </p>
        </div>
      )}

      <div className="flex gap-1" role="tablist" aria-label="Agent content">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "tasks"}
          className={`btn-ghost ${tab === "tasks" ? "nav-link-active" : ""}`}
          onClick={() => setTab("tasks")}
        >
          Task
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "activity"}
          className={`btn-ghost ${tab === "activity" ? "nav-link-active" : ""}`}
          onClick={() => setTab("activity")}
        >
          Activity
        </button>
      </div>

      {tab === "activity" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="card" aria-label="Recent actions">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg/85">Recent actions</h2>
            {actions.length === 0 ? (
              <p className="text-sm text-dim">No actions yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {actions.slice(0, 10).map((action, index) => (
                  <li key={`${String(action["id"] ?? index)}`} className="flex justify-between gap-2 border-b border-line/60 py-1 last:border-0">
                    <span className="truncate text-fg">{String(action["summary"] ?? action["kind"] ?? "—")}</span>
                    <span className="shrink-0 text-xs text-dim">{String(action["at"] ?? "")}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card" aria-label="Recent connections">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-fg/85">Recent connections</h2>
            {connections.length === 0 ? (
              <p className="text-sm text-dim">No connection records.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {connections.slice(0, 10).map((connection, index) => (
                  <li key={`${String(connection["id"] ?? index)}`} className="flex justify-between gap-2 border-b border-line/60 py-1 last:border-0">
                    <span className="text-fg">{String(connection["transport"] ?? "—")}</span>
                    <span className="text-xs text-dim">
                      {String(connection["connected_at"] ?? connection["created_at"] ?? "")}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      ) : (
      <>
      <div className="space-y-3">
        <PeriodPicker
          period={period}
          date={date}
          label={periodLabel}
          busy={statsBusy}
          onPeriod={(next) => setPeriod(next)}
          onShift={(delta) => setDate((current) => shiftDate(current, period, delta))}
          onToday={() => setDate(todayInTz(TZ_DEFAULT))}
        />
        {statsIsError ? null : stats ? (
          <TaskStatsTiles
            totals={stats.totals}
            extra={
              <UsageTile
                stats={usageStats}
                loading={usageBusy}
                error={usageError ? "Token usage unavailable" : null}
              />
            }
          />
        ) : (
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-busy="true">
            {[0, 1, 2, 3].map((index) => (
              <div key={index} className="stat-tile space-y-2">
                <Skeleton className="h-2.5 w-1/2" />
                <Skeleton className="h-6 w-1/3" />
              </div>
            ))}
          </div>
        )}

        {hasNoUsage(usageStats) && !statsIsError && !usageError && (
          <div className="flex flex-wrap items-center gap-2 rounded-card border border-line bg-surface px-3.5 py-2.5 text-sm text-muted">
            <Icon name="info" className="text-dim" />
            <span>No token usage reported in this period.</span>
            <a className="text-cyan hover:underline" href={USAGE_DOCS_HREF} target="_blank" rel="noreferrer">
              How to report token usage →
            </a>
          </div>
        )}

        {periodEmpty && !statsIsError && (
          <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-surface px-3.5 py-3">
            <Icon name="clock" className="text-dim" />
            <div className="min-w-0">
              <div className="text-sm text-fg">No tasks in {periodWord(period)} {periodLabel}.</div>
              <div className="text-[11.5px] text-dim">
                {presence === "never"
                  ? "This agent has never reported a task — see the guide in the “Working on” panel."
                  : monthHasTasks
                    ? `This agent has tasks this month (${taskCounts?.month.worked ?? 0} tasks) — try another period.`
                    : "This agent has reported tasks before but has no entries in this range."}
              </div>
            </div>
            {monthHasTasks && period !== "month" && (
              <button
                type="button"
                className="btn btn-sm ml-auto"
                onClick={() => {
                  setPeriod("month");
                  setDate(todayInTz(TZ_DEFAULT));
                }}
              >
                View this month
              </button>
            )}
            {monthHasTasks && period === "month" && (
              <button type="button" className="btn btn-sm ml-auto" onClick={() => setDate(todayInTz(TZ_DEFAULT))}>
                Back to this month
              </button>
            )}
          </div>
        )}
        <div className="flex items-center justify-between gap-2">
          <Tabs
            label="Chart metric"
            value={chartMetric}
            onChange={setChartMetric}
            options={[
              { value: "tasks", label: "Tasks" },
              { value: "tokens", label: "Tokens" },
            ]}
          />
          {chartMetric === "tokens" && usageError && (
            <span className="badge badge-warn">token usage unavailable</span>
          )}
        </div>
        {chartMetric === "tasks"
          ? stats && <TaskBarChart buckets={stats.buckets} />
          : usageStats && <UsageBarChart buckets={usageStats.buckets} byModel={usageStats.by_model} />}
      </div>

      {statsIsError ? (
        <div className="card text-sm text-muted">
          The task list could not be read either because of the backend error — fix the error above and reload; the agent does have no tasks is not the cause.
        </div>
      ) : (
      <TaskList
        tasks={tasks}
        loading={listBusy}
        outcome={outcome}
        query={query}
        hasMore={Boolean(cursor)}
        onOutcome={setOutcome}
        onQuery={setQuery}
        onSelect={(task) => void openTask(task.task_id)}
        onMore={() => void loadTasks(true, cursor)}
      />
      )}
      </>
      )}

      {drawerTaskId && (
        <DrawerBoundary onReset={closeTask} label="task">
          <TaskDetailDrawer
            task={selectedTask}
            loading={taskBusy}
            error={taskError}
            onClose={closeTask}
            usage={selectedTask?.usage ?? null}
          />
        </DrawerBoundary>
      )}
    </div>
  );
}
