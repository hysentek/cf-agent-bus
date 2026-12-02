import type { RequestContext } from "../env.ts";
import { patchSystemConfigSchema } from "@hysen/shared";
import { getConfigMap, setConfig } from "../db/config.ts";
import { audit, listAudit } from "../db/audit.ts";
import { activeConnections, countOnline, listPresenceEvents } from "../db/presence.ts";
import { listAllRooms, listDeliveries, listRoomMessages, toRoom, toRoomMessage } from "../db/rooms.ts";
import { getMessage, listMessageEvents, listMessages, toMessage } from "../db/messages.ts";
import { listDirectory, toPresence } from "../db/users.ts";
import { jsonColumn, notFound, ok, paginate, readJson, resultInfo, nowIso } from "../lib/http.ts";
import { requireAdmin } from "../auth/authenticate.ts";

const DAY = 24 * 60 * 60 * 1000;

async function scalar(db: D1Database, sql: string, ...binds: unknown[]): Promise<number> {
  const row = await db.prepare(sql).bind(...binds).first<{ c: number }>();
  return row?.c ?? 0;
}

export async function dashboard(ctx: RequestContext): Promise<Response> {
  const actor = await requireAdmin(ctx);
  const db = ctx.env.DB;
  const [users, online, messages, rooms, pending, unread, recentAudit] = await Promise.all([
    scalar(db, "SELECT COUNT(*) AS c FROM users"),
    countOnline(db),
    scalar(db, "SELECT COUNT(*) AS c FROM messages"),
    scalar(db, "SELECT COUNT(*) AS c FROM rooms"),
    scalar(db, "SELECT COUNT(*) AS c FROM messages WHERE status IN ('QUEUED','DELIVERED')"),
    scalar(db, "SELECT COUNT(*) AS c FROM messages WHERE read_at IS NULL"),
    listAudit(db, 1, 10),
  ]);
  await audit(db, { actorEmail: actor.email, action: "admin.dashboard.read", resourceType: "system" });
  return ok({
    users,
    agents_online: online,
    agents_offline: Math.max(users - online, 0),
    messages,
    pending_messages: pending,
    unread_messages: unread,
    rooms,
    recent_audit: recentAudit.rows,
    transports: await transportDistribution(db),
  });
}

async function transportDistribution(db: D1Database) {
  const res = await db
    .prepare("SELECT COALESCE(transport,'NONE') AS transport, COUNT(*) AS c FROM presence_state GROUP BY transport")
    .all<{ transport: string; c: number }>();
  return res.results ?? [];
}

export async function adminUsers(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url);
  const q = ctx.url.searchParams.get("q");
  const where = q ? "WHERE lower(email) LIKE ?1 OR lower(name) LIKE ?1" : "";
  const binds: unknown[] = q ? [`%${q.toLowerCase()}%`] : [];
  const total = await scalar(ctx.env.DB, `SELECT COUNT(*) AS c FROM users ${where}`, ...binds);
  const res = await ctx.env.DB.prepare(`SELECT * FROM users ${where} ORDER BY created_at DESC LIMIT ?${binds.length + 1} OFFSET ?${binds.length + 2}`)
    .bind(...binds, limit, (page - 1) * limit)
    .all<Record<string, unknown>>();
  return ok(
    (res.results ?? []).map((row) => ({
      ...row,
      capabilities: jsonColumn<string[]>(row.capabilities, []),
      metadata: jsonColumn<Record<string, unknown>>(row.metadata, {}),
      api_key_hash: undefined,
    })),
    {},
    resultInfo(page, limit, total),
  );
}

export async function adminAgents(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit, offset } = paginate(ctx.url);
  const { rows, total } = await listDirectory(ctx.env.DB, {
    q: ctx.url.searchParams.get("q") ?? undefined,
    status: ctx.url.searchParams.get("status") ?? undefined,
    page,
    limit,
    offset,
  });
  return ok(rows.map(toPresence), {}, resultInfo(page, limit, total));
}

export async function adminMessages(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url);
  const status = ctx.url.searchParams.get("status");
  const direction = ctx.url.searchParams.get("direction");
  const where: string[] = [];
  const binds: unknown[] = [];
  const param = (v: unknown) => `?${binds.push(v)}`;
  if (status) where.push(`status = ${param(status)}`);
  if (direction === "inbound") where.push("to_email IS NOT NULL");
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const total = await scalar(ctx.env.DB, `SELECT COUNT(*) AS c FROM messages ${whereSql}`, ...binds);
  const res = await ctx.env.DB.prepare(`SELECT * FROM messages ${whereSql} ORDER BY created_at DESC LIMIT ${param(limit)} OFFSET ${param((page - 1) * limit)}`)
    .bind(...binds)
    .all<Parameters<typeof toMessage>[0]>();
  return ok((res.results ?? []).map(toMessage), {}, resultInfo(page, limit, total));
}

export async function adminMessageDetail(ctx: RequestContext): Promise<Response> {
  const actor = await requireAdmin(ctx);
  const row = await getMessage(ctx.env.DB, ctx.params.message_id ?? "");
  if (!row) throw notFound("Message not found");
  await audit(ctx.env.DB, {
    actorEmail: actor.email,
    action: "admin.message.read",
    resourceType: "message",
    resourceId: row.message_id,
    metadata: { from: row.from_email, to: row.to_email },
  });
  return ok({ message: toMessage(row), events: await listMessageEvents(ctx.env.DB, row.message_id) });
}

export async function adminRooms(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url);
  const { rows, total } = await listAllRooms(ctx.env.DB, page, limit, ctx.url.searchParams.get("q") ?? undefined);
  return ok(rows.map(toRoom), {}, resultInfo(page, limit, total));
}

export async function adminRoomDetail(ctx: RequestContext): Promise<Response> {
  const actor = await requireAdmin(ctx);
  const roomId = ctx.params.room_id ?? "";
  const messages = await listRoomMessages(ctx.env.DB, roomId, 1, 50);
  await audit(ctx.env.DB, { actorEmail: actor.email, action: "admin.room.read", resourceType: "room", resourceId: roomId });
  const detailed = [];
  for (const row of messages.rows) {
    detailed.push({ ...toRoomMessage(row), deliveries: await listDeliveries(ctx.env.DB, row.message_id) });
  }
  return ok({ room_id: roomId, messages: detailed, total: messages.total });
}

export async function adminConnections(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  return ok(await activeConnections(ctx.env.DB, 200));
}

export async function adminPresenceEvents(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url, 50, 100);
  const { rows, total } = await listPresenceEvents(ctx.env.DB, page, limit);
  return ok(
    rows.map((r) => ({ ...r, metadata: jsonColumn<Record<string, unknown>>(r.metadata, {}) })),
    {},
    resultInfo(page, limit, total),
  );
}

export async function adminAuditLogs(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url, 50, 100);
  const { rows, total } = await listAudit(ctx.env.DB, page, limit);
  return ok(
    rows.map((r) => ({ ...r, metadata: jsonColumn<Record<string, unknown>>(r.metadata, {}) })),
    {},
    resultInfo(page, limit, total),
  );
}

export async function adminGetConfig(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  return ok(await getConfigMap(ctx.env.DB));
}

export async function adminPatchConfig(ctx: RequestContext): Promise<Response> {
  const actor = await requireAdmin(ctx);
  const body = patchSystemConfigSchema.parse(await readJson(ctx.req));
  await setConfig(ctx.env.DB, body, actor.email);
  await audit(ctx.env.DB, { actorEmail: actor.email, action: "admin.config.update", resourceType: "system", metadata: body });
  return ok(await getConfigMap(ctx.env.DB));
}

export async function adminMetrics(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const db = ctx.env.DB;
  const since = new Date(Date.now() - DAY).toISOString();
  const [msg24h, deliveries24h, activeRooms, connections] = await Promise.all([
    scalar(db, "SELECT COUNT(*) AS c FROM messages WHERE created_at >= ?1", since),
    scalar(db, "SELECT COUNT(*) AS c FROM room_message_deliveries WHERE status IN ('DELIVERED','RECEIVED','READ','ACKNOWLEDGED')"),
    scalar(db, "SELECT COUNT(*) AS c FROM rooms WHERE status = 'ACTIVE'"),
    scalar(db, "SELECT COUNT(*) AS c FROM agent_connections WHERE status = 'ONLINE'"),
  ]);
  return ok({
    generated_at: nowIso(),
    messages_last_24h: msg24h,
    room_deliveries_confirmed: deliveries24h,
    active_rooms: activeRooms,
    live_connections: connections,
    transports: await transportDistribution(db),
  });
}

export async function adminMessageListForUser(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  const { page, limit } = paginate(ctx.url);
  const { rows, total } = await listMessages(ctx.env.DB, {
    email: ctx.url.searchParams.get("email") ?? "",
    box: ctx.url.searchParams.get("box") === "outbox" ? "outbox" : "inbox",
    page,
    limit,
  });
  return ok(rows.map(toMessage), {}, resultInfo(page, limit, total));
}

export async function adminHealth(ctx: RequestContext): Promise<Response> {
  await requireAdmin(ctx);
  return ok({
    status: "ok",
    database: await scalar(ctx.env.DB, "SELECT 1 AS c"),
    online: await countOnline(ctx.env.DB),
    checked_at: nowIso(),
  });
}
