/**
 * Types + pure helpers for the Live Activity page.
 *
 * The backend (`GET /api/v1/activity/live`, issue #3) is still in flight, so the shapes
 * below mirror spec §5.2 exactly. When #2/#3 land, `CurrentTask`/`LiveAgent` can be swapped
 * for the shared exports from `@hysen/shared` without touching the components.
 */

export const JOB_STATES = ["RUNNING", "WAITING", "BLOCKED"] as const;
export type JobState = (typeof JOB_STATES)[number];

export type ConnectionStatus = "ONLINE" | "OFFLINE" | "CONNECTING" | "ERROR";
export type ActivityStatus = "IDLE" | "BUSY";

export interface CurrentTask {
  job_id?: string;
  /** DSH workspace the job belongs to (#104); null for legacy clients. */
  workspace?: string | null;
  title: string;
  detail?: string;
  state: JobState;
  progress?: number;
  room_id?: string;
  started_at?: string;
}

export interface LastAction {
  kind: string;
  summary: string;
  at: string;
}

export interface Counts15m {
  dm_sent: number;
  room_posts: number;
  emails_sent: number;
}

/** One open task row from `open_tasks` (#104); `current_task` stays the primary one. */
export interface OpenTask extends CurrentTask {
  task_id?: string;
  workspace?: string | null;
  updated_at?: string | null;
  /** API rows are `AgentTask`, whose live state field is `last_state`. */
  last_state?: JobState;
}

export interface LiveAgent {
  agent_id: string;
  email: string;
  name: string;
  description: string;
  capabilities: string[];
  connection_status: ConnectionStatus | string;
  activity_status: ActivityStatus | string;
  transport: string;
  last_seen_at: string | null;
  current_task: CurrentTask | null;
  task_updated_at: string | null;
  /** Every open task of the agent (#104); empty/absent on pre-#104 backends. */
  open_tasks?: OpenTask[];
  open_task_count?: number;
  is_stale: boolean;
  last_action: LastAction | null;
  counts_15m: Counts15m;
}

export interface ActivitySummary {
  total: number;
  online: number;
  busy: number;
  idle: number;
  offline: number;
  /** Org-wide token totals (epic #68 / #71). Absent until the backend ships it. */
  tokens?: { today: number; week: number; month: number; all_time: number };
}

export interface ActivityLiveResult {
  summary: ActivitySummary;
  agents: LiveAgent[];
}

/** A job with no update for this long is flagged "no update 30m+". */
export const STALE_JOB_MS = 30 * 60 * 1000;

export function recomputeSummary(agents: LiveAgent[]): ActivitySummary {
  const summary: ActivitySummary = { total: agents.length, online: 0, busy: 0, idle: 0, offline: 0 };
  for (const agent of agents) {
    if (agent.connection_status === "ONLINE") {
      summary.online += 1;
      if (agent.activity_status === "BUSY") summary.busy += 1;
      else summary.idle += 1;
    } else {
      summary.offline += 1;
    }
  }
  return summary;
}

export function isOnline(agent: LiveAgent): boolean {
  return agent.connection_status === "ONLINE";
}

/** True when the running job has not been updated for STALE_JOB_MS. */
export function isJobStale(agent: LiveAgent, now: number): boolean {
  if (!agent.current_task) return false;
  const stamp = agent.task_updated_at ?? agent.current_task.started_at;
  if (!stamp) return agent.is_stale;
  const at = Date.parse(stamp);
  if (Number.isNaN(at)) return agent.is_stale;
  return now - at >= STALE_JOB_MS;
}

/** "4m" / "2h 10m" / "3d" — the spec's "for 4m" label. */
export function durationSince(iso: string | null | undefined, now: number): string {
  if (!iso) return "—";
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return "—";
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 24) return rest ? `${hours}h ${rest}m` : `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** ONLINE first, BUSY before IDLE, then most recently updated. */
export function sortAgents(agents: LiveAgent[]): LiveAgent[] {
  const rank = (agent: LiveAgent): number => {
    if (agent.connection_status !== "ONLINE") return 3;
    return agent.activity_status === "BUSY" ? 0 : 1;
  };
  const stamp = (agent: LiveAgent, field: string): number => {
    const raw = (agent as unknown as Record<string, unknown>)[field];
    const at = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
    return Number.isNaN(at) ? 0 : at;
  };
  return [...agents].sort((a, b) => {
    const byRank = rank(a) - rank(b);
    if (byRank !== 0) return byRank;
    const byTask = stamp(b, "task_updated_at") - stamp(a, "task_updated_at");
    if (byTask !== 0) return byTask;
    return stamp(b, "last_seen_at") - stamp(a, "last_seen_at");
  });
}

export type StatusFilter = "" | "ONLINE" | "OFFLINE" | "BUSY" | "IDLE";

export interface AgentFilter {
  q: string;
  status: StatusFilter;
  capability: string;
}

export function agentMatches(agent: LiveAgent, filter: AgentFilter): boolean {
  if (filter.status === "ONLINE" && agent.connection_status !== "ONLINE") return false;
  if (filter.status === "OFFLINE" && agent.connection_status === "ONLINE") return false;
  if (filter.status === "BUSY" && agent.activity_status !== "BUSY") return false;
  if (filter.status === "IDLE" && agent.activity_status !== "IDLE") return false;
  if (filter.capability && !agent.capabilities.includes(filter.capability)) return false;
  const q = filter.q.trim().toLowerCase();
  if (!q) return true;
  const haystack = [agent.name, agent.email, agent.description, agent.current_task?.title ?? "", ...agent.capabilities]
    .join(" ")
    .toLowerCase();
  return haystack.includes(q);
}

export function capabilityOptions(agents: LiveAgent[]): string[] {
  const seen = new Set<string>();
  for (const agent of agents) for (const capability of agent.capabilities) seen.add(capability);
  return [...seen].sort((a, b) => a.localeCompare(b));
}

/** One row of `GET /api/v1/activity/feed` (spec §5.2). */
export interface FeedEvent {
  id: string;
  at: string;
  agent_id: string;
  email?: string | null;
  name?: string | null;
  kind: string;
  summary: string;
}

/** The feed keeps at most this many rows in memory (spec §7.2). */
export const FEED_LIMIT = 200;

const AGENT_FIELDS = [
  "email",
  "name",
  "capabilities",
  "connection_status",
  "activity_status",
  "transport",
  "last_seen_at",
  "current_task",
  "task_updated_at",
  "is_stale",
] as const;

/**
 * Merge the `agent` payload of a realtime frame into an existing row.
 * Frames carry the same snake_case fields as `/activity/live`, but a partial payload must
 * never blank out data the list already has.
 */
export function mergeAgentSnapshot(agent: LiveAgent, snapshot: Record<string, unknown>): LiveAgent {
  const next: LiveAgent = { ...agent };
  for (const field of AGENT_FIELDS) {
    if (!(field in snapshot)) continue;
    const value = snapshot[field];
    if (value === undefined) continue;
    (next as unknown as Record<string, unknown>)[field] = value;
  }
  return next;
}

/** Read the `agent` object out of a realtime frame, if it has one. */
export function frameAgentSnapshot(frame: Record<string, unknown>): Record<string, unknown> | undefined {
  const agent = frame["agent"];
  return agent && typeof agent === "object" && !Array.isArray(agent) ? (agent as Record<string, unknown>) : undefined;
}

/**
 * Derive a feed row for an agent.* frame. Mirrors the backend's `shapeEvent` closely enough
 * for the optimistic prepend; the next full fetch replaces it with the canonical row.
 */
export function frameToFeedEvent(frame: Record<string, unknown>, agents: LiveAgent[]): FeedEvent | null {
  const event = frame["event"];
  if (typeof event !== "string" || !event.startsWith("agent.")) return null;
  const snapshot = frameAgentSnapshot(frame);
  const directId = frame["agent_id"];
  const agentId =
    (snapshot?.["agent_id"] as string | undefined) ?? (typeof directId === "string" ? directId : undefined);
  if (!agentId) return null;
  const known = agents.find((agent) => agent.agent_id === agentId);
  const at = typeof frame["timestamp"] === "string" ? (frame["timestamp"] as string) : new Date().toISOString();
  const name = (snapshot?.["name"] as string | null | undefined) ?? known?.name ?? null;
  const email = (snapshot?.["email"] as string | null | undefined) ?? known?.email ?? null;
  const task = snapshot?.["current_task"] ?? known?.current_task ?? null;
  const title = task && typeof task === "object" ? ((task as Record<string, unknown>)["title"] as string | undefined) : undefined;
  const summary =
    event === "agent.activity" && title
      ? `${event.replace("agent.", "")}: ${title}`
      : `${event.replace("agent.", "")}${name || email ? ` — ${name || email}` : ""}`;
  return {
    id: `${event}:${agentId}:${at}`,
    at,
    agent_id: agentId,
    email,
    name,
    kind: event,
    summary,
  };
}

/** Prepend new feed rows, drop duplicates and keep the newest FEED_LIMIT entries. */
export function prependFeed(existing: FeedEvent[], incoming: FeedEvent[]): FeedEvent[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(incoming.map((event) => event.id));
  const merged = [...incoming, ...existing.filter((event) => !seen.has(event.id))];
  return merged
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, FEED_LIMIT);
}
