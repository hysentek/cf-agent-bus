import { uuid } from "../lib/crypto.ts";
import { jsonColumn, nowIso } from "../lib/http.ts";
import type { Room, RoomVisibility } from "@hysen/shared";

export interface RoomRow {
  room_id: string;
  name: string;
  description: string;
  visibility: string;
  status: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  members_count?: number;
}

export interface RoomMemberRow {
  room_id: string;
  agent_id: string;
  user_email: string;
  role: string;
  joined_at: string;
  left_at: string | null;
}

export interface RoomMessageRow {
  message_id: string;
  room_id: string;
  from_agent_id: string;
  from_email: string;
  type: string;
  content: string;
  metadata: string;
  created_at: string;
}

export interface DeliveryRow {
  id: string;
  message_id: string;
  room_id: string;
  recipient_agent_id: string;
  recipient_email: string;
  status: string;
  delivered_at: string | null;
  received_at: string | null;
  read_at: string | null;
  ack_at: string | null;
}

export function toRoom(row: RoomRow): Room {
  return {
    room_id: row.room_id,
    name: row.name,
    description: row.description,
    visibility: row.visibility as RoomVisibility,
    status: row.status as "ACTIVE" | "CLOSED",
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    members_count: row.members_count ?? 0,
  };
}

export async function createRoom(
  db: D1Database,
  input: { name: string; description: string; visibility: RoomVisibility; createdBy: string },
): Promise<RoomRow> {
  const at = nowIso();
  const id = uuid();
  await db
    .prepare("INSERT INTO rooms (room_id, name, description, visibility, status, created_by, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 'ACTIVE', ?5, ?6, ?6)")
    .bind(id, input.name, input.description, input.visibility, input.createdBy, at)
    .run();
  const row = await getRoom(db, id);
  if (!row) throw new Error("room insert failed");
  return row;
}

export async function getRoom(db: D1Database, roomId: string): Promise<RoomRow | null> {
  return db
    .prepare(
      `SELECT r.*, (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.room_id AND m.left_at IS NULL) AS members_count
       FROM rooms r WHERE r.room_id = ?1`,
    )
    .bind(roomId)
    .first<RoomRow>();
}

export async function listRooms(
  db: D1Database,
  query: { agentId: string; visibility?: string; q?: string; page: number; limit: number },
): Promise<{ rows: RoomRow[]; total: number }> {
  const where = ["r.status = 'ACTIVE'", "(r.visibility = 'PUBLIC' OR EXISTS (SELECT 1 FROM room_members m WHERE m.room_id = r.room_id AND m.agent_id = ?1 AND m.left_at IS NULL))"];
  const binds: unknown[] = [query.agentId];
  const param = (v: unknown) => `?${binds.push(v)}`;
  if (query.visibility) where.push(`r.visibility = ${param(query.visibility)}`);
  if (query.q) {
    const like = `%${query.q.toLowerCase()}%`;
    where.push(`(lower(r.name) LIKE ${param(like)} OR lower(r.description) LIKE ${param(like)})`);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const totalRow = await db.prepare(`SELECT COUNT(*) AS c FROM rooms r ${whereSql}`).bind(...binds).first<{ c: number }>();
  const rows = await db
    .prepare(
      `SELECT r.*, (SELECT COUNT(*) FROM room_members m2 WHERE m2.room_id = r.room_id AND m2.left_at IS NULL) AS members_count
       FROM rooms r ${whereSql} ORDER BY r.created_at DESC LIMIT ${param(query.limit)} OFFSET ${param((query.page - 1) * query.limit)}`,
    )
    .bind(...binds)
    .all<RoomRow>();
  return { rows: rows.results ?? [], total: totalRow?.c ?? 0 };
}

export async function updateRoom(
  db: D1Database,
  roomId: string,
  patch: { name?: string; description?: string; visibility?: RoomVisibility; status?: "ACTIVE" | "CLOSED" },
): Promise<RoomRow | null> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  const set = (column: string, value: unknown) => {
    binds.push(value);
    sets.push(`${column} = ?${binds.length}`);
  };
  if (patch.name !== undefined) set("name", patch.name);
  if (patch.description !== undefined) set("description", patch.description);
  if (patch.visibility !== undefined) set("visibility", patch.visibility);
  if (patch.status !== undefined) set("status", patch.status);
  if (!sets.length) return getRoom(db, roomId);
  set("updated_at", nowIso());
  binds.push(roomId);
  await db.prepare(`UPDATE rooms SET ${sets.join(", ")} WHERE room_id = ?${binds.length}`).bind(...binds).run();
  return getRoom(db, roomId);
}

export async function getMembership(db: D1Database, roomId: string, agentId: string): Promise<RoomMemberRow | null> {
  return db
    .prepare("SELECT * FROM room_members WHERE room_id = ?1 AND agent_id = ?2")
    .bind(roomId, agentId)
    .first<RoomMemberRow>();
}

export async function addMember(
  db: D1Database,
  input: { roomId: string; agentId: string; email: string; role?: string },
): Promise<void> {
  const at = nowIso();
  await db
    .prepare(
      `INSERT INTO room_members (room_id, agent_id, user_email, role, joined_at, left_at) VALUES (?1, ?2, ?3, ?4, ?5, NULL)
       ON CONFLICT(room_id, agent_id) DO UPDATE SET left_at = NULL, joined_at = ?5, role = ?4`,
    )
    .bind(input.roomId, input.agentId, input.email, input.role ?? "MEMBER", at)
    .run();
}

export async function leaveRoom(db: D1Database, roomId: string, agentId: string): Promise<void> {
  await db.prepare("UPDATE room_members SET left_at = ?1 WHERE room_id = ?2 AND agent_id = ?3 AND left_at IS NULL").bind(nowIso(), roomId, agentId).run();
}

export async function listMembers(db: D1Database, roomId: string) {
  const res = await db
    .prepare(
      `SELECT m.agent_id, m.user_email, m.role, m.joined_at, u.name, u.capabilities,
              COALESCE(p.connection_status,'OFFLINE') AS connection_status,
              COALESCE(p.activity_status,'IDLE') AS activity_status,
              COALESCE(p.transport,'LONG_POLL') AS transport,
              p.last_seen_at
       FROM room_members m
       JOIN users u ON u.agent_id = m.agent_id
       LEFT JOIN presence_state p ON p.agent_id = m.agent_id
       WHERE m.room_id = ?1 AND m.left_at IS NULL
       ORDER BY m.joined_at ASC`,
    )
    .bind(roomId)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

export async function activeMemberEmails(db: D1Database, roomId: string): Promise<{ agent_id: string; user_email: string }[]> {
  const res = await db
    .prepare("SELECT agent_id, user_email FROM room_members WHERE room_id = ?1 AND left_at IS NULL")
    .bind(roomId)
    .all<{ agent_id: string; user_email: string }>();
  return res.results ?? [];
}

export async function insertRoomMessage(
  db: D1Database,
  input: { roomId: string; fromAgentId: string; fromEmail: string; type: string; content: unknown; metadata: Record<string, unknown> },
): Promise<RoomMessageRow> {
  const id = uuid();
  await db
    .prepare("INSERT INTO room_messages (message_id, room_id, from_agent_id, from_email, type, content, metadata, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)")
    .bind(id, input.roomId, input.fromAgentId, input.fromEmail, input.type, JSON.stringify(input.content ?? null), JSON.stringify(input.metadata ?? {}), nowIso())
    .run();
  const row = await getRoomMessage(db, id);
  if (!row) throw new Error("room message insert failed");
  return row;
}

export function toRoomMessage(row: RoomMessageRow) {
  return { ...row, content: jsonColumn<unknown>(row.content, null), metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}) };
}

export async function getRoomMessage(db: D1Database, messageId: string): Promise<RoomMessageRow | null> {
  return db.prepare("SELECT * FROM room_messages WHERE message_id = ?1").bind(messageId).first<RoomMessageRow>();
}

export async function listRoomMessages(
  db: D1Database,
  roomId: string,
  page: number,
  limit: number,
): Promise<{ rows: RoomMessageRow[]; total: number }> {
  const totalRow = await db.prepare("SELECT COUNT(*) AS c FROM room_messages WHERE room_id = ?1").bind(roomId).first<{ c: number }>();
  const res = await db
    .prepare("SELECT * FROM room_messages WHERE room_id = ?1 ORDER BY created_at DESC LIMIT ?2 OFFSET ?3")
    .bind(roomId, limit, (page - 1) * limit)
    .all<RoomMessageRow>();
  return { rows: res.results ?? [], total: totalRow?.c ?? 0 };
}

export async function insertDelivery(
  db: D1Database,
  input: { messageId: string; roomId: string; recipientAgentId: string; recipientEmail: string },
): Promise<void> {
  await db
    .prepare(
      "INSERT OR IGNORE INTO room_message_deliveries (id, message_id, room_id, recipient_agent_id, recipient_email, status) VALUES (?1, ?2, ?3, ?4, ?5, 'QUEUED')",
    )
    .bind(uuid(), input.messageId, input.roomId, input.recipientAgentId, input.recipientEmail)
    .run();
}

export async function listDeliveries(db: D1Database, messageId: string): Promise<DeliveryRow[]> {
  const res = await db
    .prepare("SELECT * FROM room_message_deliveries WHERE message_id = ?1 ORDER BY recipient_email ASC")
    .bind(messageId)
    .all<DeliveryRow>();
  return res.results ?? [];
}

export async function markDelivery(
  db: D1Database,
  input: { messageId: string; agentId: string; status: "DELIVERED" | "RECEIVED" | "READ" | "ACKNOWLEDGED" },
): Promise<void> {
  const at = nowIso();
  const column =
    input.status === "DELIVERED" ? "delivered_at" : input.status === "RECEIVED" ? "received_at" : input.status === "READ" ? "read_at" : "ack_at";
  await db
    .prepare(`UPDATE room_message_deliveries SET status = ?1, ${column} = ?2 WHERE message_id = ?3 AND recipient_agent_id = ?4`)
    .bind(input.status, at, input.messageId, input.agentId)
    .run();
}

export async function pendingDeliveriesForAgent(db: D1Database, agentId: string, limit = 50) {
  const res = await db
    .prepare(
      `SELECT d.*, m.from_email, m.from_agent_id, m.type, m.content, m.metadata, m.created_at AS message_created_at, r.name AS room_name
       FROM room_message_deliveries d
       JOIN room_messages m ON m.message_id = d.message_id
       JOIN rooms r ON r.room_id = d.room_id
       WHERE d.recipient_agent_id = ?1 AND d.status IN ('QUEUED','DELIVERED')
       ORDER BY m.created_at ASC LIMIT ?2`,
    )
    .bind(agentId, limit)
    .all<Record<string, unknown>>();
  return res.results ?? [];
}

export async function countRoomsForAgent(db: D1Database, agentId: string): Promise<number> {
  const row = await db
    .prepare("SELECT COUNT(*) AS c FROM room_members WHERE agent_id = ?1 AND left_at IS NULL")
    .bind(agentId)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

export async function listAllRooms(db: D1Database, page: number, limit: number, q?: string) {
  const where = q ? "WHERE lower(r.name) LIKE ?1 OR lower(r.description) LIKE ?1" : "";
  const binds: unknown[] = q ? [`%${q.toLowerCase()}%`] : [];
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM rooms r ${where}`)
    .bind(...binds)
    .first<{ c: number }>();
  const res = await db
    .prepare(
      `SELECT r.*, (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.room_id AND m.left_at IS NULL) AS members_count
       FROM rooms r ${where} ORDER BY r.created_at DESC LIMIT ?${binds.length + 1} OFFSET ?${binds.length + 2}`,
    )
    .bind(...binds, limit, (page - 1) * limit)
    .all<RoomRow>();
  return { rows: res.results ?? [], total: totalRow?.c ?? 0 };
}
