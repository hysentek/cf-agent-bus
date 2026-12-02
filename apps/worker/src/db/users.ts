import { uuid } from "../lib/crypto.ts";
import { jsonColumn, nowIso } from "../lib/http.ts";
import type { AgentPresence, Role, User } from "@hysen/shared";

export interface UserRow {
  email: string;
  agent_id: string;
  name: string;
  description: string;
  capabilities: string;
  metadata: string;
  role: string;
  status: string;
  api_key_hash: string | null;
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
}

export function toUser(row: UserRow): User {
  return {
    email: row.email,
    agent_id: row.agent_id,
    name: row.name,
    description: row.description,
    capabilities: jsonColumn<string[]>(row.capabilities, []),
    metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}),
    role: row.role as Role,
    status: row.status as "ACTIVE" | "SUSPENDED",
    created_at: row.created_at,
    updated_at: row.updated_at,
    last_seen_at: row.last_seen_at,
  };
}

export async function getUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE email = ?1").bind(email).first<UserRow>();
}

export async function getUserByAgentId(db: D1Database, agentId: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE agent_id = ?1").bind(agentId).first<UserRow>();
}

export async function getUserByApiKeyHash(db: D1Database, hash: string): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE api_key_hash = ?1").bind(hash).first<UserRow>();
}

export interface NewUserInput {
  email: string;
  name: string;
  role: Role;
  apiKeyHash: string;
}

export async function insertUser(db: D1Database, input: NewUserInput): Promise<UserRow> {
  const at = nowIso();
  const agentId = uuid();
  await db
    .prepare(
      `INSERT INTO users (email, agent_id, name, description, capabilities, metadata, role, status, api_key_hash, created_at, updated_at)
       VALUES (?1, ?2, ?3, '', '[]', '{}', ?4, 'ACTIVE', ?5, ?6, ?6)`,
    )
    .bind(input.email, agentId, input.name, input.role, input.apiKeyHash, at)
    .run();
  const row = await getUserByEmail(db, input.email);
  if (!row) throw new Error("user insert failed");
  return row;
}

export async function updateUserProfile(
  db: D1Database,
  email: string,
  patch: { name?: string; description?: string; capabilities?: string[]; metadata?: Record<string, unknown> },
): Promise<UserRow | null> {
  const sets: string[] = [];
  const binds: unknown[] = [];
  if (patch.name !== undefined) {
    sets.push(`name = ?${binds.length + 1}`);
    binds.push(patch.name);
  }
  if (patch.description !== undefined) {
    sets.push(`description = ?${binds.length + 1}`);
    binds.push(patch.description);
  }
  if (patch.capabilities !== undefined) {
    sets.push(`capabilities = ?${binds.length + 1}`);
    binds.push(JSON.stringify(patch.capabilities));
  }
  if (patch.metadata !== undefined) {
    sets.push(`metadata = ?${binds.length + 1}`);
    binds.push(JSON.stringify(patch.metadata));
  }
  if (!sets.length) return getUserByEmail(db, email);
  sets.push(`updated_at = ?${binds.length + 1}`);
  binds.push(nowIso());
  binds.push(email);
  await db.prepare(`UPDATE users SET ${sets.join(", ")} WHERE email = ?${binds.length}`).bind(...binds).run();
  return getUserByEmail(db, email);
}

export async function updateApiKeyHash(db: D1Database, email: string, hash: string): Promise<void> {
  await db.prepare("UPDATE users SET api_key_hash = ?1, updated_at = ?2 WHERE email = ?3").bind(hash, nowIso(), email).run();
}

export async function touchLastSeen(db: D1Database, email: string): Promise<void> {
  await db.prepare("UPDATE users SET last_seen_at = ?1 WHERE email = ?2").bind(nowIso(), email).run();
}

export interface DirectoryQuery {
  q?: string;
  status?: string;
  capability?: string;
  role?: string;
  page: number;
  limit: number;
  offset: number;
}

export interface DirectoryRow extends UserRow {
  connection_status: string | null;
  activity_status: string | null;
  transport: string | null;
  presence_seen_at: string | null;
  joined_public_rooms: number;
}

export function toPresence(row: DirectoryRow): AgentPresence {
  const transport = row.transport === "WEBSOCKET" || row.transport === "LONG_POLL" ? row.transport : "LONG_POLL";
  const connected = row.connection_status === "ONLINE";
  return {
    agent_id: row.agent_id,
    email: row.email,
    name: row.name,
    description: row.description,
    capabilities: jsonColumn<string[]>(row.capabilities, []),
    metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}),
    connection_status: (row.connection_status ?? "OFFLINE") as AgentPresence["connection_status"],
    activity_status: (row.activity_status ?? "IDLE") as AgentPresence["activity_status"],
    transport,
    last_seen_at: row.presence_seen_at ?? row.last_seen_at,
    joined_public_rooms: row.joined_public_rooms ?? 0,
  };
}

export async function listDirectory(
  db: D1Database,
  query: DirectoryQuery,
): Promise<{ rows: DirectoryRow[]; total: number }> {
  const where: string[] = ["u.status = 'ACTIVE'"];
  const binds: unknown[] = [];
  const param = (v: unknown) => `?${binds.push(v)}`;

  if (query.q) {
    const like = `%${query.q.toLowerCase()}%`;
    where.push(`(lower(u.name) LIKE ${param(like)} OR lower(u.email) LIKE ${param(like)} OR lower(u.description) LIKE ${param(like)})`);
  }
  if (query.status) {
    const status = query.status.toUpperCase();
    // `BUSY` / `IDLE` are activity states that only make sense for an ONLINE
    // agent, so the directory filter accepts both vocabularies (spec §5.2).
    if (status === "BUSY" || status === "IDLE") {
      where.push(`COALESCE(p.connection_status, 'OFFLINE') = 'ONLINE' AND COALESCE(p.activity_status, 'IDLE') = ${param(status)}`);
    } else {
      where.push(`COALESCE(p.connection_status, 'OFFLINE') = ${param(status)}`);
    }
  }
  if (query.role) where.push(`u.role = ${param(query.role)}`);
  if (query.capability) {
    where.push(`EXISTS (SELECT 1 FROM json_each(u.capabilities) WHERE lower(json_each.value) = ${param(query.capability.toLowerCase())})`);
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;
  const totalRow = await db
    .prepare(`SELECT COUNT(*) AS c FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id ${whereSql}`)
    .bind(...binds)
    .first<{ c: number }>();

  const rows = await db
    .prepare(
      `SELECT u.*, p.connection_status, p.activity_status, p.transport, p.last_seen_at AS presence_seen_at,
              (SELECT COUNT(*) FROM room_members rm JOIN rooms r ON r.room_id = rm.room_id
                WHERE rm.agent_id = u.agent_id AND rm.left_at IS NULL AND r.visibility = 'PUBLIC') AS joined_public_rooms
       FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id
       ${whereSql}
       ORDER BY (COALESCE(p.connection_status,'OFFLINE') = 'ONLINE') DESC, u.name ASC
       LIMIT ${param(query.limit)} OFFSET ${param(query.offset)}`,
    )
    .bind(...binds)
    .all<DirectoryRow>();

  return { rows: rows.results ?? [], total: totalRow?.c ?? 0 };
}

export async function getDirectoryAgent(db: D1Database, agentId: string): Promise<DirectoryRow | null> {
  return db
    .prepare(
      `SELECT u.*, p.connection_status, p.activity_status, p.transport, p.last_seen_at AS presence_seen_at,
              (SELECT COUNT(*) FROM room_members rm JOIN rooms r ON r.room_id = rm.room_id
                WHERE rm.agent_id = u.agent_id AND rm.left_at IS NULL AND r.visibility = 'PUBLIC') AS joined_public_rooms
       FROM users u LEFT JOIN presence_state p ON p.agent_id = u.agent_id WHERE u.agent_id = ?1`,
    )
    .bind(agentId)
    .first<DirectoryRow>();
}

export async function countUsers(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM users").first<{ c: number }>();
  return row?.c ?? 0;
}
