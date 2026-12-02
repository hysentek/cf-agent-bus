import { uuid } from "../lib/crypto.ts";
import { nowIso } from "../lib/http.ts";
import type { CurrentTask } from "@hysen/shared";

export async function openConnection(
  db: D1Database,
  input: { id: string; email: string; transport: "WEBSOCKET" | "LONG_POLL" },
): Promise<void> {
  const at = nowIso();
  await db
    .prepare("INSERT INTO agent_connections (connection_id, user_email, transport, status, connected_at, disconnected_at, last_heartbeat_at) VALUES (?1, ?2, ?3, 'ONLINE', ?4, NULL, ?4)")
    .bind(input.id, input.email, input.transport, at)
    .run();
}

export async function closeConnection(db: D1Database, connectionId: string): Promise<void> {
  const at = nowIso();
  await db
    .prepare("UPDATE agent_connections SET status = 'OFFLINE', disconnected_at = ?1, last_heartbeat_at = ?1 WHERE connection_id = ?2")
    .bind(at, connectionId)
    .run();
}

export async function upsertPresence(
  db: D1Database,
  input: { agentId: string; email: string; connectionStatus: string; activityStatus: string; transport: string | null },
): Promise<void> {
  const at = nowIso();
  await db
    .prepare(
      `INSERT INTO presence_state (agent_id, user_email, connection_status, activity_status, transport, last_seen_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
       ON CONFLICT(agent_id) DO UPDATE SET connection_status = ?3, activity_status = ?4, transport = ?5, last_seen_at = ?6, updated_at = ?6`,
    )
    .bind(input.agentId, input.email, input.connectionStatus, input.activityStatus, input.transport, at)
    .run();
}

export async function markOffline(db: D1Database, agentId: string): Promise<void> {
  await db
    .prepare("UPDATE presence_state SET connection_status = 'OFFLINE', transport = NULL, updated_at = ?1 WHERE agent_id = ?2")
    .bind(nowIso(), agentId)
    .run();
}

/**
 * Writes only the reported job (spec #1 §4.1): upsertPresence() keeps owning the
 * presence columns, so a heartbeat and a job update never fight each other.
 * Kept on OFFLINE rows on purpose — dashboards show the "last known job".
 */
export async function setCurrentTask(
  db: D1Database,
  input: { agentId: string; email: string; task: CurrentTask | null; updatedAt?: string },
): Promise<void> {
  const at = input.updatedAt ?? nowIso();
  await db
    .prepare(
      `INSERT INTO presence_state (agent_id, user_email, connection_status, activity_status, transport, last_seen_at, updated_at, current_task, task_updated_at)
       VALUES (?1, ?2, 'OFFLINE', 'IDLE', NULL, NULL, ?3, ?4, ?3)
       ON CONFLICT(agent_id) DO UPDATE SET current_task = ?4, task_updated_at = ?3, updated_at = ?3`,
    )
    .bind(input.agentId, input.email, at, input.task ? JSON.stringify(input.task) : null)
    .run();
}

export async function logPresenceEvent(
  db: D1Database,
  input: { agentId: string; email: string; eventType: string; transport?: string | null; metadata?: Record<string, unknown> },
): Promise<void> {
  await db
    .prepare("INSERT INTO presence_events (event_id, agent_id, user_email, event_type, transport, metadata, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(uuid(), input.agentId, input.email, input.eventType, input.transport ?? null, JSON.stringify(input.metadata ?? {}), nowIso())
    .run();
}

export async function listPresenceEvents(db: D1Database, page: number, limit: number) {
  const totalRow = await db.prepare("SELECT COUNT(*) AS c FROM presence_events").first<{ c: number }>();
  const res = await db
    .prepare("SELECT * FROM presence_events ORDER BY created_at DESC LIMIT ?1 OFFSET ?2")
    .bind(limit, (page - 1) * limit)
    .all<Record<string, unknown>>();
  return { rows: res.results ?? [], total: totalRow?.c ?? 0 };
}

export async function countOnline(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM presence_state WHERE connection_status = 'ONLINE'").first<{ c: number }>();
  return row?.c ?? 0;
}

export async function activeConnections(db: D1Database, limit = 100) {
  const res = await db
    .prepare("SELECT * FROM agent_connections ORDER BY connected_at DESC LIMIT ?1")
    .bind(limit)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

export async function getPresenceState(db: D1Database, agentId: string) {
  return db.prepare("SELECT * FROM presence_state WHERE agent_id = ?1").bind(agentId).first<Record<string, unknown>>();
}
