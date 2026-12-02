import { uuid } from "../lib/crypto.ts";
import { jsonColumn, nowIso } from "../lib/http.ts";
import type { Message, MessageStatus } from "@hysen/shared";

export interface MessageRow {
  message_id: string;
  from_email: string;
  to_email: string;
  from_agent_id: string;
  to_agent_id: string;
  type: string;
  content: string;
  metadata: string;
  status: string;
  priority: number;
  idempotency_key: string | null;
  created_at: string;
  delivered_at: string | null;
  received_at: string | null;
  read_at: string | null;
  ack_at: string | null;
  expires_at: string | null;
  failure_reason: string | null;
}

export function toMessage(row: MessageRow): Message {
  return {
    message_id: row.message_id,
    from_email: row.from_email,
    to_email: row.to_email,
    from_agent_id: row.from_agent_id,
    to_agent_id: row.to_agent_id,
    type: row.type,
    content: jsonColumn<unknown>(row.content, null),
    metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}),
    status: row.status as MessageStatus,
    priority: row.priority,
    created_at: row.created_at,
    delivered_at: row.delivered_at,
    received_at: row.received_at,
    read_at: row.read_at,
    ack_at: row.ack_at,
    expires_at: row.expires_at,
    failure_reason: row.failure_reason,
  };
}

export async function insertMessage(
  db: D1Database,
  input: {
    messageId: string;
    fromEmail: string;
    toEmail: string;
    fromAgentId: string;
    toAgentId: string;
    type: string;
    content: unknown;
    metadata: Record<string, unknown>;
    priority: number;
    idempotencyKey: string | null;
    expiresAt: string | null;
  },
): Promise<MessageRow> {
  const at = nowIso();
  await db
    .prepare(
      `INSERT INTO messages (message_id, from_email, to_email, from_agent_id, to_agent_id, type, content, metadata, status, priority, idempotency_key, created_at, expires_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'QUEUED', ?9, ?10, ?11, ?12)`,
    )
    .bind(
      input.messageId,
      input.fromEmail,
      input.toEmail,
      input.fromAgentId,
      input.toAgentId,
      input.type,
      JSON.stringify(input.content ?? null),
      JSON.stringify(input.metadata ?? {}),
      input.priority,
      input.idempotencyKey,
      at,
      input.expiresAt,
    )
    .run();
  const row = await getMessage(db, input.messageId);
  if (!row) throw new Error("message insert failed");
  return row;
}

export async function getMessage(db: D1Database, messageId: string): Promise<MessageRow | null> {
  return db.prepare("SELECT * FROM messages WHERE message_id = ?1").bind(messageId).first<MessageRow>();
}

export async function findIdempotent(db: D1Database, fromEmail: string, key: string): Promise<MessageRow | null> {
  return db.prepare("SELECT * FROM messages WHERE from_email = ?1 AND idempotency_key = ?2").bind(fromEmail, key).first<MessageRow>();
}

export async function listMessages(
  db: D1Database,
  query: { email: string; box: "inbox" | "outbox"; status?: string; q?: string; page: number; limit: number },
): Promise<{ rows: MessageRow[]; total: number }> {
  const column = query.box === "inbox" ? "to_email" : "from_email";
  const where = [`${column} = ?1`];
  const binds: unknown[] = [query.email];
  const param = (v: unknown) => `?${binds.push(v)}`;
  if (query.status) where.push(`status = ${param(query.status)}`);
  if (query.q) {
    const like = `%${query.q.toLowerCase()}%`;
    where.push(`(lower(content) LIKE ${param(like)} OR lower(COALESCE(metadata,'')) LIKE ${param(like)})`);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const totalRow = await db.prepare(`SELECT COUNT(*) AS c FROM messages ${whereSql}`).bind(...binds).first<{ c: number }>();
  const rows = await db
    .prepare(`SELECT * FROM messages ${whereSql} ORDER BY priority DESC, created_at DESC LIMIT ${param(query.limit)} OFFSET ${param((query.page - 1) * query.limit)}`)
    .bind(...binds)
    .all<MessageRow>();
  return { rows: rows.results ?? [], total: totalRow?.c ?? 0 };
}

export async function updateMessageStatus(
  db: D1Database,
  messageId: string,
  status: MessageStatus,
  patch: { reason?: string | null } = {},
): Promise<MessageRow | null> {
  const at = nowIso();
  const column =
    status === "DELIVERED" ? "delivered_at" : status === "RECEIVED" ? "received_at" : status === "READ" ? "read_at" : status === "ACKNOWLEDGED" ? "ack_at" : null;
  const sets = ["status = ?1"];
  const binds: unknown[] = [status];
  if (column) {
    sets.push(`${column} = ${at_set(binds, at)}`);
  }
  if (patch.reason !== undefined) sets.push(`failure_reason = ${at_set(binds, patch.reason)}`);
  binds.push(messageId);
  await db.prepare(`UPDATE messages SET ${sets.join(", ")} WHERE message_id = ?${binds.length}`).bind(...binds).run();
  return getMessage(db, messageId);
}

function at_set(binds: unknown[], value: unknown): string {
  binds.push(value);
  return `?${binds.length}`;
}

export async function pendingForAgent(db: D1Database, agentId: string, limit = 50): Promise<MessageRow[]> {
  const res = await db
    .prepare(
      "SELECT * FROM messages WHERE to_agent_id = ?1 AND status IN ('QUEUED','DELIVERED') ORDER BY priority DESC, created_at ASC LIMIT ?2",
    )
    .bind(agentId, limit)
    .all<MessageRow>();
  return res.results ?? [];
}

/**
 * Inbound messages from one peer that are below READ (epic #81 §83), oldest first.
 * `up_to` is the conversation's last message the caller has seen (inclusive).
 */
export async function listUnreadInbound(
  db: D1Database,
  input: { toEmail: string; fromEmail: string; upToCreatedAt?: string | null; upToId?: string | null },
): Promise<MessageRow[]> {
  const upTo = input.upToCreatedAt && input.upToId ? "AND (created_at < ?3 OR (created_at = ?3 AND message_id <= ?4))" : "";
  const binds: unknown[] = [input.toEmail, input.fromEmail];
  if (upTo) binds.push(input.upToCreatedAt, input.upToId);
  const res = await db
    .prepare(
      `SELECT * FROM messages
        WHERE to_email = ?1 AND from_email = ?2 AND status IN ('QUEUED','DELIVERED','RECEIVED') ${upTo}
        ORDER BY created_at ASC, message_id ASC LIMIT 500`,
    )
    .bind(...binds)
    .all<MessageRow>();
  return res.results ?? [];
}

export async function insertMessageEvent(
  db: D1Database,
  input: { messageId: string; eventType: string; actorEmail?: string | null; transport?: string | null; metadata?: Record<string, unknown> },
): Promise<void> {
  await db
    .prepare("INSERT INTO message_events (event_id, message_id, event_type, actor_email, transport, metadata, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(uuid(), input.messageId, input.eventType, input.actorEmail ?? null, input.transport ?? null, JSON.stringify(input.metadata ?? {}), nowIso())
    .run();
}

export async function listMessageEvents(db: D1Database, messageId: string) {
  const res = await db
    .prepare("SELECT * FROM message_events WHERE message_id = ?1 ORDER BY created_at ASC")
    .bind(messageId)
    .all<{ event_id: string; message_id: string; event_type: string; actor_email: string | null; transport: string | null; metadata: string; created_at: string }>();
  return (res.results ?? []).map((r) => ({ ...r, metadata: jsonColumn<Record<string, unknown>>(r.metadata, {}) }));
}

export async function expireMessages(db: D1Database): Promise<number> {
  const at = nowIso();
  const res = await db
    .prepare("UPDATE messages SET status = 'EXPIRED', failure_reason = 'message expired before delivery' WHERE expires_at IS NOT NULL AND expires_at < ?1 AND status IN ('CREATED','QUEUED','DELIVERED')")
    .bind(at)
    .run();
  return res.meta?.changes ?? 0;
}

export async function countMessagesFor(db: D1Database, email: string): Promise<{ sent: number; received: number; unread: number }> {
  const row = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN from_email = ?1 THEN 1 ELSE 0 END) AS sent,
         SUM(CASE WHEN to_email = ?1 THEN 1 ELSE 0 END) AS received,
         SUM(CASE WHEN to_email = ?1 AND read_at IS NULL THEN 1 ELSE 0 END) AS unread
       FROM messages`,
    )
    .bind(email)
    .first<{ sent: number | null; received: number | null; unread: number | null }>();
  return { sent: row?.sent ?? 0, received: row?.received ?? 0, unread: row?.unread ?? 0 };
}
