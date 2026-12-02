/**
 * Conversation reads for Direct Messages (epic #81 §82): one row per counterpart (both
 * directions merged), unread counts, and the two-way thread with a peer.
 *
 * Every query filters on the caller, so an agent can only ever read its own conversations.
 */
import type { MessageRow } from "./messages.ts";
import { toMessage } from "./messages.ts";

export interface ConversationDbRow {
  peer_email: string;
  last_message_id: string;
  last_direction: "in" | "out";
  last_type: string;
  last_status: string;
  last_created_at: string;
  last_content: string;
  total: number;
  unread: number;
}

export interface PeerRow {
  agent_id: string;
  email: string;
  name: string;
  connection_status: string | null;
  activity_status: string | null;
  transport: string | null;
  last_seen_at: string | null;
}

export interface Peer {
  agent_id: string;
  email: string;
  name: string;
}

export interface ConversationCursor {
  lastAt: string;
  peerEmail: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `agent_id` or email → the peer identity; null when unknown. */
export async function resolvePeer(db: D1Database, idOrEmail: string): Promise<Peer | null> {
  const value = idOrEmail.trim();
  if (!value) return null;
  const row = UUID.test(value)
    ? await db
        .prepare("SELECT agent_id, email, name FROM users WHERE agent_id = ?1")
        .bind(value)
        .first<{ agent_id: string; email: string; name: string }>()
    : await db
        .prepare("SELECT agent_id, email, name FROM users WHERE lower(email) = ?1")
        .bind(value.toLowerCase())
        .first<{ agent_id: string; email: string; name: string }>();
  if (!row) return null;
  return { agent_id: row.agent_id, email: row.email, name: row.name || row.email };
}

/**
 * One row per peer with the newest message in either direction. A single statement: the two
 * directions are unioned, ranked per peer (window functions), and filtered by cursor/search.
 */
export async function listConversations(
  db: D1Database,
  meEmail: string,
  query: { q?: string; unreadOnly?: boolean; limit: number; cursor?: ConversationCursor },
): Promise<{ rows: ConversationDbRow[]; hasMore: boolean }> {
  const binds: unknown[] = [meEmail];
  const param = (value: unknown) => `?${binds.push(value)}`;
  const where: string[] = ["rn = 1"];

  if (query.q) {
    const like = param(`%${query.q.toLowerCase()}%`);
    where.push(
      `(lower(peer_email) LIKE ${like} OR EXISTS (
          SELECT 1 FROM messages m
           WHERE ((m.from_email = ?1 AND m.to_email = ranked.peer_email) OR (m.to_email = ?1 AND m.from_email = ranked.peer_email))
             AND lower(m.content) LIKE ${like}))`,
    );
  }
  if (query.unreadOnly) where.push("unread > 0");
  if (query.cursor) {
    where.push(`(last_created_at < ${param(query.cursor.lastAt)} OR (last_created_at = ${param(query.cursor.lastAt)} AND peer_email < ${param(query.cursor.peerEmail)}))`);
  }
  const limit = param(query.limit + 1);

  const res = await db
    .prepare(
      `WITH all_msgs AS (
         SELECT message_id, type, status, created_at, content, to_email AS peer_email, 'out' AS direction
           FROM messages WHERE from_email = ?1
         UNION ALL
         SELECT message_id, type, status, created_at, content, from_email AS peer_email, 'in' AS direction
           FROM messages WHERE to_email = ?1
       ), ranked AS (
         SELECT peer_email, message_id, type, status, created_at, content, direction,
                ROW_NUMBER() OVER (PARTITION BY peer_email ORDER BY created_at DESC, message_id DESC) AS rn,
                COUNT(*) OVER (PARTITION BY peer_email) AS total,
                SUM(CASE WHEN direction = 'in' AND status NOT IN ('READ', 'ACKNOWLEDGED') THEN 1 ELSE 0 END)
                  OVER (PARTITION BY peer_email) AS unread
           FROM all_msgs
       )
       SELECT peer_email,
              message_id AS last_message_id,
              direction  AS last_direction,
              type       AS last_type,
              status     AS last_status,
              created_at AS last_created_at,
              content    AS last_content,
              total, unread
         FROM ranked WHERE ${where.join(" AND ")}
        ORDER BY last_created_at DESC, peer_email DESC LIMIT ${limit}`,
    )
    .bind(...binds)
    .all<ConversationDbRow>();

  const rows = res.results ?? [];
  return { rows: rows.slice(0, query.limit), hasMore: rows.length > query.limit };
}

/** Identity + raw presence for a page of peers (one query, no N+1). */
export async function peersFor(db: D1Database, emails: string[]): Promise<Map<string, PeerRow>> {
  const map = new Map<string, PeerRow>();
  if (emails.length === 0) return map;
  const placeholders = emails.map((_, index) => `?${index + 1}`).join(", ");
  const res = await db
    .prepare(
      `SELECT u.agent_id, u.email, u.name,
              p.connection_status, p.activity_status, p.transport, p.last_seen_at
         FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id
        WHERE lower(u.email) IN (${placeholders})`,
    )
    .bind(...emails.map((email) => email.toLowerCase()))
    .all<PeerRow>();
  for (const row of res.results ?? []) map.set(row.email.toLowerCase(), row);
  return map;
}

/**
 * Two-way thread, oldest → newest within the page. `before` pages backwards (SQL selects
 * newest-first and the caller reverses), `after` catches up with new messages.
 */
export async function threadMessages(
  db: D1Database,
  meEmail: string,
  peerEmail: string,
  query: { before?: { at: string; id: string }; after?: string; limit: number },
): Promise<{ rows: MessageRow[]; hasMore: boolean }> {
  const binds: unknown[] = [meEmail, peerEmail];
  const param = (value: unknown) => `?${binds.push(value)}`;
  const where = ["((from_email = ?1 AND to_email = ?2) OR (from_email = ?2 AND to_email = ?1))"];
  // Default loads the newest page (SQL DESC) and returns it oldest→newest; `after` is a
  // forward catch-up (ASC, no reverse).
  let order = "DESC";
  if (query.before) {
    // Keyset on (created_at, message_id) so messages sharing a millisecond are not skipped.
    const at = param(query.before.at);
    const id = param(query.before.id);
    where.push(`(created_at < ${at} OR (created_at = ${at} AND message_id < ${id}))`);
    order = "DESC";
  }
  if (query.after) {
    where.push(`created_at > ${param(query.after)}`);
    order = "ASC";
  }
  const limit = param(query.limit + 1);
  const res = await db
    .prepare(
      `SELECT * FROM messages WHERE ${where.join(" AND ")}
        ORDER BY created_at ${order}, message_id ${order} LIMIT ${limit}`,
    )
    .bind(...binds)
    .all<MessageRow>();
  const rows = res.results ?? [];
  const page = rows.slice(0, query.limit);
  return { rows: order === "DESC" ? page.reverse() : page, hasMore: rows.length > query.limit };
}

export function encodeConversationCursor(row: { last_created_at: string; peer_email: string }): string {
  return Buffer.from(`${row.last_created_at}|${row.peer_email}`, "utf8").toString("base64url");
}

export function decodeConversationCursor(value: string | undefined): ConversationCursor | undefined {
  if (!value) return undefined;
  const decoded = Buffer.from(value, "base64url").toString("utf8");
  const index = decoded.lastIndexOf("|");
  if (index <= 0) return undefined;
  const lastAt = decoded.slice(0, index);
  const peerEmail = decoded.slice(index + 1);
  if (Number.isNaN(Date.parse(lastAt)) || peerEmail === "") return undefined;
  return { lastAt, peerEmail };
}

/** Re-export so services can shape rows without importing the whole messages module. */
export { toMessage };
