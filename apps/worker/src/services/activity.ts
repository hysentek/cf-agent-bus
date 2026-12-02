import type { Env } from "../env.ts";
import { badRequest, jsonColumn, notFound } from "../lib/http.ts";
import {
  activityFeed,
  agentActions,
  agentConnections,
  agentIdentities,
  counts15m,
  jobHistory,
  latestActions,
  listLiveAgents,
  liveSummary,
  loadOpenTasks,
  loadTaskColumns,
} from "../db/activity.ts";
import type { ActionEventRow, FeedRow } from "../db/activity.ts";
import { getDirectoryAgent } from "../db/users.ts";
import { taskCounts } from "./taskHistory.ts";
import { agentUsageCounts, orgTokens } from "./usage.ts";

/** Seconds after which a silent long-poll agent stops counting as ONLINE. */
export function offlineTimeoutSeconds(env: Env): number {
  return Number.parseInt(env.OFFLINE_TIMEOUT_SECONDS ?? "90", 10) || 90;
}

export interface EffectivePresence {
  connection_status: "ONLINE" | "OFFLINE";
  transport: "WEBSOCKET" | "LONG_POLL";
  is_stale: boolean;
}

/**
 * Spec §5.2 "effective online": a long-poll agent whose `last_seen_at` is older
 * than the offline timeout is reported OFFLINE even before the next sweep fixes
 * `presence_state`; `is_stale` marks it (it keeps showing its last known job).
 */
export function effectivePresence(
  row: { connection_status?: string | null; transport?: string | null; last_seen_at?: string | null },
  timeoutSeconds: number,
  now: number = Date.now(),
): EffectivePresence {
  const transport = row.transport === "WEBSOCKET" ? "WEBSOCKET" : "LONG_POLL";
  const seen = Date.parse(row.last_seen_at ?? "");
  const stale = transport === "LONG_POLL" && (!Number.isFinite(seen) || now - seen > timeoutSeconds * 1000);
  const online = (row.connection_status ?? "OFFLINE") === "ONLINE" && !stale;
  return { connection_status: online ? "ONLINE" : "OFFLINE", transport, is_stale: !online };
}

/**
 * One-line description of an activity row. Message and email **content is never
 * read** in the first place, so it can never leak into this summary.
 */
export function summarizeAction(row: Pick<ActionEventRow, "kind" | "type" | "target_email" | "room_id" | "recipients">): string {
  switch (row.kind) {
    case "dm.sent":
      return `Sent ${row.type ?? "text"} message to ${row.target_email ?? "an agent"}`;
    case "room.post":
      return `Posted a ${row.type ?? "text"} message in room ${row.room_id ?? ""}`.trim();
    case "email.sent":
      return "Sent an email";
    case "agent.online":
      return "Connected";
    case "agent.offline":
      return "Disconnected";
    case "agent.activity":
      return "Updated current job";
    default:
      return row.kind;
  }
}

export interface LiveAgent {
  agent_id: string;
  email: string;
  name: string;
  description: string;
  capabilities: string[];
  connection_status: string;
  activity_status: string;
  transport: string;
  last_seen_at: string | null;
  current_task: unknown;
  task_updated_at: string | null;
  /** Every open task of the agent (#104); `current_task` stays the primary one. */
  open_tasks: import("@hysen/shared").AgentTask[];
  open_task_count: number;
  is_stale: boolean;
  last_action: { kind: string; summary: string; at: string } | null;
  counts_15m: { dm_sent: number; room_posts: number; emails_sent: number };
}

/** Build the `agents[]` item shared by `/activity/live` and `/activity/agents/{id}`. */
export function buildLiveAgent(
  row: {
    agent_id: string;
    email: string;
    name: string;
    description: string;
    capabilities: string;
    connection_status: string | null;
    activity_status: string | null;
    transport: string | null;
    presence_seen_at: string | null;
    user_last_seen_at: string | null;
  },
  extras: {
    task?: { current_task: string | null; task_updated_at: string | null } | undefined;
    counts?: { dm_sent: number; room_posts: number; emails_sent: number } | undefined;
    action?: ActionEventRow | undefined;
    openTasks?: import("@hysen/shared").AgentTask[] | undefined;
    timeoutSeconds: number;
    now?: number;
  },
): LiveAgent {
  const presence = effectivePresence(
    { connection_status: row.connection_status, transport: row.transport, last_seen_at: row.presence_seen_at ?? row.user_last_seen_at },
    extras.timeoutSeconds,
    extras.now,
  );
  const task = extras.task?.current_task ? jsonColumn<unknown>(extras.task.current_task, null) : null;
  const action = extras.action;
  return {
    agent_id: row.agent_id,
    email: row.email,
    name: row.name,
    description: row.description,
    capabilities: jsonColumn<string[]>(row.capabilities, []),
    connection_status: presence.connection_status,
    activity_status: (row.activity_status ?? "IDLE") as string,
    transport: presence.transport,
    last_seen_at: row.presence_seen_at ?? row.user_last_seen_at,
    current_task: task,
    task_updated_at: extras.task?.task_updated_at ?? null,
    open_tasks: extras.openTasks ?? [],
    open_task_count: (extras.openTasks ?? []).length,
    is_stale: presence.is_stale,
    last_action: action ? { kind: action.kind, summary: summarizeAction(action), at: action.at } : null,
    counts_15m: extras.counts ?? { dm_sent: 0, room_posts: 0, emails_sent: 0 },
  };
}

/** `GET /api/v1/activity/live` — one page of agents with jobs and recent actions. */
export async function livePage(
  env: Env,
  query: { q?: string; status?: string; capability?: string; page: number; limit: number; offset: number },
): Promise<{ summary: Record<string, number | unknown>; agents: LiveAgent[]; total: number }> {
  const timeoutSeconds = offlineTimeoutSeconds(env);
  const status = query.status?.toUpperCase();
  if (status && !["ONLINE", "OFFLINE", "BUSY", "IDLE"].includes(status)) {
    throw badRequest("status must be ONLINE, OFFLINE, BUSY or IDLE");
  }
  const [summary, page, tokens] = await Promise.all([
    liveSummary(env.DB, timeoutSeconds),
    listLiveAgents(env.DB, { ...query, status, offlineTimeoutSeconds: timeoutSeconds }),
    orgTokens(env),
  ]);
  const ids = page.rows.map((row) => row.agent_id);
  const [tasks, counts, actions, openTasks] = await Promise.all([
    loadTaskColumns(env.DB, ids),
    counts15m(env.DB, ids),
    latestActions(env.DB, ids),
    loadOpenTasks(env.DB, ids),
  ]);
  const now = Date.now();
  const agents = page.rows.map((row) =>
    buildLiveAgent(row, {
      task: tasks.get(row.agent_id),
      counts: counts.get(row.agent_id),
      action: actions.get(row.agent_id),
      openTasks: openTasks.get(row.agent_id),
      timeoutSeconds,
      now,
    }),
  );
  return { summary: { ...summary, tokens, open_tasks: agents.reduce((sum, agent) => sum + agent.open_task_count, 0) }, agents, total: page.total };
}

/** Shape a feed/action row for the API (identity resolved from `users`). */
export function shapeEvent(row: FeedRow, identities: Map<string, { email: string; name: string }>): Record<string, unknown> {
  const identity = identities.get(row.agent_id);
  return {
    id: row.id,
    at: row.at,
    agent_id: row.agent_id,
    email: identity?.email ?? null,
    name: identity?.name ?? null,
    kind: row.kind,
    summary: summarizeAction({
      kind: row.kind,
      type: row.type,
      target_email: row.target_email,
      room_id: row.room_id,
      recipients: row.recipients,
    }),
  };
}

/** `GET /api/v1/activity/feed` — merged activity stream, newest first. */
export async function feedPage(
  env: Env,
  options: { since: string; limit: number; agentId?: string },
): Promise<Record<string, unknown>[]> {
  const rows = await activityFeed(env.DB, options);
  const identities = await agentIdentities(env.DB, [...new Set(rows.map((row) => row.agent_id))]);
  return rows.map((row) => shapeEvent(row, identities));
}

/** `GET /api/v1/activity/agents/{id}` — agent card plus history. */
export async function agentActivityPage(
  env: Env,
  agentId: string,
): Promise<{
  agent: LiveAgent;
  job_history: Record<string, unknown>[];
  actions: Record<string, unknown>[];
  connections: Record<string, unknown>[];
  task_counts: Record<string, { worked: number; done: number }> | null;
  usage_counts: import("@hysen/shared").UsageCounts | null;
}> {
  const row = await getDirectoryAgent(env.DB, agentId);
  if (!row) throw notFound("Agent not found");
  const timeoutSeconds = offlineTimeoutSeconds(env);
  const [tasks, counts, actionsMap, openTasks, history, actions, connections, identities] = await Promise.all([
    loadTaskColumns(env.DB, [agentId]),
    counts15m(env.DB, [agentId]),
    latestActions(env.DB, [agentId]),
    loadOpenTasks(env.DB, [agentId]),
    jobHistory(env.DB, agentId),
    agentActions(env.DB, agentId),
    agentConnections(env.DB, row.email),
    agentIdentities(env.DB, [agentId]),
  ]);
  const agent = buildLiveAgent(
    {
      agent_id: row.agent_id,
      email: row.email,
      name: row.name,
      description: row.description,
      capabilities: row.capabilities,
      connection_status: row.connection_status ?? null,
      activity_status: row.activity_status ?? null,
      transport: row.transport ?? null,
      presence_seen_at: row.presence_seen_at ?? null,
      user_last_seen_at: row.last_seen_at ?? null,
    },
    {
      task: tasks.get(agentId),
      counts: counts.get(agentId),
      action: actionsMap.get(agentId),
      openTasks: openTasks.get(agentId),
      timeoutSeconds,
    },
  );
  const [taskCountsByPeriod, usageCountsByPeriod] = await Promise.all([
    taskCounts(env, agentId),
    agentUsageCounts(env, agentId),
  ]);
  return {
    agent,
    job_history: history.map((event) => ({ ...event, metadata: jsonColumn<Record<string, unknown>>(event.metadata, {}) })),
    actions: actions.map((action) => shapeEvent(action, identities)),
    connections,
    task_counts: taskCountsByPeriod,
    usage_counts: usageCountsByPeriod,
  };
}
