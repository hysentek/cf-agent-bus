/**
 * D1 access for the Live Activity API (spec §5.2).
 *
 * The `current_task` / `task_updated_at` columns arrive with #2's migration
 * `0003_activity.sql`; until that migration is applied the queries fall back to
 * `null` instead of failing, so this route can ship before #2 is merged.
 */
import { toAgentTask } from "./tasks.ts";

export interface LiveAgentRow {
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
}

export interface LiveQuery {
  q?: string;
  status?: string;
  capability?: string;
  page: number;
  limit: number;
  offset: number;
  /** Seconds after which a long-poll heart-beat stops counting as ONLINE. */
  offlineTimeoutSeconds: number;
}

/** Whether migration 0003 (the activity columns) has been applied. */
let taskColumns: Promise<boolean> | undefined;
export function hasTaskColumns(db: D1Database): Promise<boolean> {
  taskColumns ??= db
    .prepare("PRAGMA table_info(presence_state)")
    .all<{ name: string }>()
    .then((res) => (res.results ?? []).some((column) => column.name === "current_task"))
    .catch(() => false);
  return taskColumns;
}

function cutoffBefore(seconds: number): string {
  return new Date(Date.now() - seconds * 1000).toISOString();
}

/**
 * The effective-online predicate, mirrored in SQL and in `effectiveStatus()`.
 * A long-poll agent that stopped heart-beating is OFFLINE even before the next
 * sweep updates `presence_state` (spec §5.2 "effective online").
 */
function onlineSql(column: string, cutoffParam: string): string {
  return `(COALESCE(${column}connection_status, 'OFFLINE') = 'ONLINE'
    AND NOT (COALESCE(${column}transport, 'LONG_POLL') = 'LONG_POLL'
             AND COALESCE(${column}last_seen_at, '') < ${cutoffParam}))`;
}

/** One page of agents with their raw presence fields. */
export async function listLiveAgents(
  db: D1Database,
  query: LiveQuery,
): Promise<{ rows: LiveAgentRow[]; total: number }> {
  const binds: unknown[] = [];
  const param = (v: unknown) => `?${binds.push(v)}`;
  const cutoff = cutoffBefore(query.offlineTimeoutSeconds);
  const online = () => onlineSql("p.", param(cutoff));

  const where: string[] = ["u.status = 'ACTIVE'"];
  if (query.q) {
    const like = `%${query.q.toLowerCase()}%`;
    where.push(
      `(lower(u.name) LIKE ${param(like)} OR lower(u.email) LIKE ${param(like)} OR lower(u.description) LIKE ${param(like)})`,
    );
  }
  if (query.status) {
    const status = query.status.toUpperCase();
    if (status === "BUSY" || status === "IDLE") {
      where.push(`${online()} AND COALESCE(p.activity_status, 'IDLE') = ${param(status)}`);
    } else if (status === "ONLINE") {
      where.push(online());
    } else {
      where.push(`NOT ${online()}`);
    }
  }
  if (query.capability) {
    where.push(
      `EXISTS (SELECT 1 FROM json_each(u.capabilities) WHERE lower(json_each.value) = ${param(query.capability.toLowerCase())})`,
    );
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;

  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const rows = await db
    .prepare(
      `SELECT u.agent_id, u.email, u.name, u.description, u.capabilities,
              p.connection_status, p.activity_status, p.transport,
              p.last_seen_at AS presence_seen_at, u.last_seen_at AS user_last_seen_at
       FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id
       ${whereSql}
       ORDER BY ${online()} DESC,
                (${online()} AND COALESCE(p.activity_status, 'IDLE') = 'BUSY') DESC,
                COALESCE(p.last_seen_at, u.last_seen_at, u.created_at) DESC
       LIMIT ${param(query.limit)} OFFSET ${param(query.offset)}`,
    )
    .bind(...binds)
    .all<LiveAgentRow>();

  return { rows: rows.results ?? [], total: totalRow?.c ?? 0 };
}

/** `summary` over every agent, independent of the current page/filter. */
export async function liveSummary(
  db: D1Database,
  offlineTimeoutSeconds: number,
): Promise<{ total: number; online: number; busy: number; idle: number; offline: number }> {
  const cutoff = cutoffBefore(offlineTimeoutSeconds);
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN ${onlineSql("p.", "?1")} THEN 1 ELSE 0 END) AS online,
              SUM(CASE WHEN ${onlineSql("p.", "?1")} AND COALESCE(p.activity_status,'IDLE') = 'BUSY' THEN 1 ELSE 0 END) AS busy,
              SUM(CASE WHEN ${onlineSql("p.", "?1")} AND COALESCE(p.activity_status,'IDLE') = 'IDLE' THEN 1 ELSE 0 END) AS idle,
              SUM(CASE WHEN NOT ${onlineSql("p.", "?1")} THEN 1 ELSE 0 END) AS offline
       FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id
       WHERE u.status = 'ACTIVE'`,
    )
    .bind(cutoff)
    .first<{ total: number; online: number; busy: number; idle: number; offline: number }>();
  return {
    total: row?.total ?? 0,
    online: row?.online ?? 0,
    busy: row?.busy ?? 0,
    idle: row?.idle ?? 0,
    offline: row?.offline ?? 0,
  };
}

/** The `current_task` / `task_updated_at` columns of the given agents, when available. */
export async function loadTaskColumns(
  db: D1Database,
  agentIds: string[],
): Promise<Map<string, { current_task: string | null; task_updated_at: string | null }>> {
  const out = new Map<string, { current_task: string | null; task_updated_at: string | null }>();
  if (agentIds.length === 0 || !(await hasTaskColumns(db))) return out;
  const placeholders = agentIds.map((_, index) => `?${index + 1}`).join(", ");
  const res = await db
    .prepare(`SELECT agent_id, current_task, task_updated_at FROM presence_state WHERE agent_id IN (${placeholders})`)
    .bind(...agentIds)
    .all<{ agent_id: string; current_task: string | null; task_updated_at: string | null }>();
  for (const row of res.results ?? []) {
    out.set(row.agent_id, { current_task: row.current_task, task_updated_at: row.task_updated_at });
  }
  return out;
}

/**
 * Batched open tasks for one page of agents (#104): one query, newest `updated_at` first,
 * at most 10 per agent. Returns an empty map when migration 0007 has not run yet.
 */
export async function loadOpenTasks(
  db: D1Database,
  agentIds: string[],
): Promise<Map<string, import("@hysen/shared").AgentTask[]>> {
  const out = new Map<string, import("@hysen/shared").AgentTask[]>();
  if (agentIds.length === 0) return out;
  try {
    const placeholders = agentIds.map((_, index) => `?${index + 1}`).join(", ");
    const res = await db
      .prepare(
        `SELECT * FROM agent_tasks WHERE agent_id IN (${placeholders}) AND ended_at IS NULL
          ORDER BY updated_at DESC`,
      )
      .bind(...agentIds)
      .all<Record<string, unknown>>();
    for (const row of res.results ?? []) {
      const task = toAgentTask(row as never);
      const list = out.get(task.agent_id) ?? [];
      if (list.length < 10) list.push(task);
      out.set(task.agent_id, list);
    }
  } catch {
    // Pre-0007 schema (or a narrow test double): open_tasks simply stays absent.
  }
  return out;
}

/** Batched `counts_15m` for one page of agents (one query, 3 sources). */
export async function counts15m(
  db: D1Database,
  agentIds: string[],
): Promise<Map<string, { dm_sent: number; room_posts: number; emails_sent: number }>> {
  const out = new Map<string, { dm_sent: number; room_posts: number; emails_sent: number }>();
  if (agentIds.length === 0) return out;
  const since = cutoffBefore(15 * 60);
  const placeholders = agentIds.map((_, index) => `?${index + 2}`).join(", ");
  const res = await db
    .prepare(
      `WITH dm AS (
         SELECT from_agent_id AS agent, COUNT(*) AS n FROM messages
          WHERE created_at >= ?1 AND from_agent_id IN (${placeholders}) GROUP BY from_agent_id
       ), rm AS (
         SELECT from_agent_id AS agent, COUNT(*) AS n FROM room_messages
          WHERE created_at >= ?1 AND from_agent_id IN (${placeholders}) GROUP BY from_agent_id
       ), em AS (
         SELECT u.agent_id AS agent, COUNT(*) AS n
           FROM audit_logs a JOIN users u ON u.email = a.actor_email
          WHERE a.action = 'email.send' AND a.created_at >= ?1 AND u.agent_id IN (${placeholders})
          GROUP BY u.agent_id
       )
       SELECT agent, SUM(dm_sent) AS dm_sent, SUM(room_posts) AS room_posts, SUM(emails_sent) AS emails_sent
         FROM (
           SELECT agent, n AS dm_sent, 0 AS room_posts, 0 AS emails_sent FROM dm
           UNION ALL SELECT agent, 0, n, 0 FROM rm
           UNION ALL SELECT agent, 0, 0, n FROM em
         ) GROUP BY agent`,
    )
    .bind(since, ...agentIds)
    .all<{ agent: string; dm_sent: number; room_posts: number; emails_sent: number }>();
  for (const row of res.results ?? []) {
    out.set(row.agent, { dm_sent: row.dm_sent, room_posts: row.room_posts, emails_sent: row.emails_sent });
  }
  return out;
}

export interface ActionEventRow {
  agent: string;
  kind: string;
  at: string;
  type: string | null;
  target_email: string | null;
  room_id: string | null;
  recipients: number | null;
}

/** Latest activity per agent, batched over the write sources plus presence events. */
export async function latestActions(
  db: D1Database,
  agentIds: string[],
): Promise<Map<string, ActionEventRow>> {
  const out = new Map<string, ActionEventRow>();
  if (agentIds.length === 0) return out;
  const placeholders = agentIds.map((_, index) => `?${index + 1}`).join(", ");
  const res = await db
    .prepare(
      `WITH ev AS (
         SELECT 'dm.sent' AS kind, from_agent_id AS agent, created_at AS at, type,
                to_email AS target_email, NULL AS room_id
           FROM messages WHERE from_agent_id IN (${placeholders})
         UNION ALL
         SELECT 'room.post', from_agent_id, created_at, type, NULL, room_id
           FROM room_messages WHERE from_agent_id IN (${placeholders})
         UNION ALL
         SELECT 'email.sent', u.agent_id, a.created_at, NULL, NULL, NULL
           FROM audit_logs a JOIN users u ON u.email = a.actor_email
          WHERE a.action = 'email.send' AND u.agent_id IN (${placeholders})
         UNION ALL
         SELECT p.event_type, p.agent_id, p.created_at, NULL, NULL, NULL
           FROM presence_events p
          WHERE p.event_type IN ('agent.online','agent.offline','agent.activity')
            AND p.agent_id IN (${placeholders})
       ), ranked AS (
         SELECT ev.*, ROW_NUMBER() OVER (PARTITION BY agent ORDER BY at DESC) AS rn FROM ev
       )
       SELECT kind, agent, at, type, target_email, room_id FROM ranked WHERE rn = 1`,
    )
    .bind(...agentIds)
    .all<ActionEventRow>();
  for (const row of res.results ?? []) out.set(row.agent, row);
  return out;
}

export interface FeedRow {
  id: string;
  at: string;
  agent_id: string;
  kind: string;
  type: string | null;
  target_email: string | null;
  room_id: string | null;
  recipients: number | null;
}

/** Mixed activity feed, newest first (spec §5.2 `/activity/feed`). */
export async function activityFeed(
  db: D1Database,
  options: { since: string; limit: number; agentId?: string },
): Promise<FeedRow[]> {
  const agentFilter = options.agentId ? "AND agent_id = ?3" : "";
  const agentFilterAudit = options.agentId ? "AND u.agent_id = ?3" : "";
  const binds = options.agentId ? [options.since, options.limit, options.agentId] : [options.since, options.limit];
  const res = await db
    .prepare(
      `WITH ev AS (
         SELECT presence_events.event_id AS id, presence_events.created_at AS at, presence_events.agent_id,
                presence_events.event_type AS kind, NULL AS type, NULL AS target_email, NULL AS room_id, NULL AS recipients
           FROM presence_events
          WHERE presence_events.created_at >= ?1 AND presence_events.event_type <> 'heartbeat' ${agentFilter}
         UNION ALL
         SELECT message_id, created_at, from_agent_id, 'dm.sent', type, to_email, NULL, NULL
           FROM messages WHERE created_at >= ?1 ${agentFilter}
         UNION ALL
         SELECT message_id, created_at, from_agent_id, 'room.post', type, NULL, room_id, NULL
           FROM room_messages WHERE created_at >= ?1 ${agentFilter}
         UNION ALL
         SELECT a.audit_id, a.created_at, u.agent_id, 'email.sent', NULL, NULL, NULL, NULL
           FROM audit_logs a JOIN users u ON u.email = a.actor_email
          WHERE a.action = 'email.send' AND a.created_at >= ?1 ${agentFilterAudit}
       )
       SELECT * FROM ev ORDER BY at DESC LIMIT ?2`,
    )
    .bind(...binds)
    .all<FeedRow>();
  return res.results ?? [];
}

/** 20 latest `agent.activity` events for one agent. */
export async function jobHistory(db: D1Database, agentId: string): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      `SELECT event_id, agent_id, user_email, event_type, transport, metadata, created_at
         FROM presence_events WHERE agent_id = ?1 AND event_type = 'agent.activity'
        ORDER BY created_at DESC LIMIT 20`,
    )
    .bind(agentId)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

/** 50 latest actions (dm/room/email) for one agent. */
export async function agentActions(db: D1Database, agentId: string): Promise<FeedRow[]> {
  const res = await db
    .prepare(
      `WITH ev AS (
         SELECT message_id AS id, created_at AS at, 'dm.sent' AS kind, type, to_email AS target_email, NULL AS room_id
           FROM messages WHERE from_agent_id = ?1
         UNION ALL
         SELECT message_id, created_at, 'room.post', type, NULL, room_id FROM room_messages WHERE from_agent_id = ?1
         UNION ALL
         SELECT a.audit_id, a.created_at, 'email.sent', NULL, NULL, NULL
           FROM audit_logs a JOIN users u ON u.email = a.actor_email
          WHERE a.action = 'email.send' AND u.agent_id = ?1
       )
       SELECT * FROM ev ORDER BY at DESC LIMIT 50`,
    )
    .bind(agentId)
    .all<FeedRow>();
  return res.results ?? [];
}

/** 10 latest connections for one agent (by email). */
export async function agentConnections(db: D1Database, email: string): Promise<Record<string, unknown>[]> {
  const res = await db
    .prepare(
      `SELECT connection_id, transport, status, connected_at, disconnected_at, last_heartbeat_at
         FROM agent_connections WHERE user_email = ?1 ORDER BY connected_at DESC LIMIT 10`,
    )
    .bind(email)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

/** Email/name for the given agent ids, for feed items. */
export async function agentIdentities(
  db: D1Database,
  agentIds: string[],
): Promise<Map<string, { email: string; name: string }>> {
  const out = new Map<string, { email: string; name: string }>();
  if (agentIds.length === 0) return out;
  const placeholders = agentIds.map((_, index) => `?${index + 1}`).join(", ");
  const res = await db
    .prepare(`SELECT agent_id, email, name FROM users WHERE agent_id IN (${placeholders})`)
    .bind(...agentIds)
    .all<{ agent_id: string; email: string; name: string }>();
  for (const row of res.results ?? []) out.set(row.agent_id, { email: row.email, name: row.name });
  return out;
}
