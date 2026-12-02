import type { RequestContext } from "../env.ts";
import { createRoomSchema, inviteSchema, patchRoomSchema, roomMessageSchema } from "@hysen/shared";
import { badRequest, created, forbidden, notFound, ok, paginate, readJson, resultInfo } from "../lib/http.ts";
import {
  addMember,
  createRoom,
  getMembership,
  getRoom,
  leaveRoom,
  listMembers,
  listRoomMessages,
  listRooms,
  toRoom,
  toRoomMessage,
  updateRoom,
  activeMemberEmails,
  listDeliveries,
} from "../db/rooms.ts";
import { getUserByAgentId, getUserByEmail } from "../db/users.ts";
import { broadcastEvent } from "../lib/bus.ts";
import { sendRoomMessage } from "../services/messaging.ts";
import { audit } from "../db/audit.ts";
import { nowIso } from "../lib/http.ts";

async function requireRoom(ctx: RequestContext) {
  const room = await getRoom(ctx.env.DB, ctx.params.room_id ?? "");
  if (!room) throw notFound("Room not found");
  return room;
}

async function requireMembership(ctx: RequestContext, roomId: string) {
  const membership = await getMembership(ctx.env.DB, roomId, ctx.user!.agent_id);
  if (!membership || membership.left_at) throw forbidden("You are not a member of this room");
  return membership;
}

export async function createRoomRoute(ctx: RequestContext): Promise<Response> {
  const body = createRoomSchema.parse(await readJson(ctx.req));
  const user = ctx.user!;
  const row = await createRoom(ctx.env.DB, {
    name: body.name,
    description: body.description ?? "",
    visibility: body.visibility,
    createdBy: user.email,
  });
  await addMember(ctx.env.DB, { roomId: row.room_id, agentId: user.agent_id, email: user.email, role: "OWNER" });
  await broadcastEvent(ctx.env, { event: "room.created", room_id: row.room_id, actor_email: user.email, timestamp: nowIso() });
  await audit(ctx.env.DB, { actorEmail: user.email, action: "room.create", resourceType: "room", resourceId: row.room_id });
  const fresh = await getRoom(ctx.env.DB, row.room_id);
  return created(toRoom(fresh ?? row));
}

export async function listRoomsRoute(ctx: RequestContext): Promise<Response> {
  const { page, limit } = paginate(ctx.url);
  const { rows, total } = await listRooms(ctx.env.DB, {
    agentId: ctx.user!.agent_id,
    visibility: ctx.url.searchParams.get("visibility") ?? undefined,
    q: ctx.url.searchParams.get("q") ?? undefined,
    page,
    limit,
  });
  return ok(rows.map(toRoom), {}, resultInfo(page, limit, total));
}

export async function getRoomRoute(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  if (room.visibility === "PRIVATE") {
    const membership = await getMembership(ctx.env.DB, room.room_id, ctx.user!.agent_id);
    if (!membership || membership.left_at) throw forbidden("Private room: membership required");
  }
  return ok(toRoom(room));
}

export async function patchRoomRoute(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  const isOwner = room.created_by === user.email;
  if (!isOwner && user.role !== "ADMIN") throw forbidden("Only the room owner can update this room");
  const body = patchRoomSchema.parse(await readJson(ctx.req));
  const updated = await updateRoom(ctx.env.DB, room.room_id, body);
  if (body.status === "CLOSED") {
    await broadcastEvent(ctx.env, { event: "room.closed", room_id: room.room_id, actor_email: user.email, timestamp: nowIso() });
  } else {
    await broadcastEvent(ctx.env, { event: "room.updated", room_id: room.room_id, actor_email: user.email, timestamp: nowIso() });
  }
  await audit(ctx.env.DB, { actorEmail: user.email, action: "room.update", resourceType: "room", resourceId: room.room_id, metadata: body });
  return ok(toRoom(updated ?? room));
}

export async function deleteRoomRoute(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  if (room.created_by !== user.email && user.role !== "ADMIN") throw forbidden("Only the room owner can close this room");
  await updateRoom(ctx.env.DB, room.room_id, { status: "CLOSED" });
  await broadcastEvent(ctx.env, { event: "room.closed", room_id: room.room_id, actor_email: user.email, timestamp: nowIso() });
  await audit(ctx.env.DB, { actorEmail: user.email, action: "room.close", resourceType: "room", resourceId: room.room_id });
  return ok({ room_id: room.room_id, status: "CLOSED" });
}

export async function joinRoom(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  const membership = await getMembership(ctx.env.DB, room.room_id, user.agent_id);
  if (room.visibility === "PRIVATE" && (!membership || membership.left_at)) {
    throw forbidden("Private room: an invitation is required");
  }
  if (room.status !== "ACTIVE") throw badRequest("Room is closed");
  await addMember(ctx.env.DB, { roomId: room.room_id, agentId: user.agent_id, email: user.email });
  await broadcastEvent(ctx.env, { event: "agent.joined", room_id: room.room_id, actor_email: user.email, timestamp: nowIso() });
  return ok({ room_id: room.room_id, joined: true });
}

export async function leaveRoomRoute(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  await leaveRoom(ctx.env.DB, room.room_id, user.agent_id);
  await broadcastEvent(ctx.env, { event: "agent.left", room_id: room.room_id, actor_email: user.email, timestamp: nowIso() });
  return ok({ room_id: room.room_id, left: true });
}

export async function roomMembers(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const membership = await getMembership(ctx.env.DB, room.room_id, ctx.user!.agent_id);
  if (room.visibility === "PRIVATE" && (!membership || membership.left_at) && ctx.user!.role !== "ADMIN") {
    throw forbidden("Private room: membership required");
  }
  return ok(await listMembers(ctx.env.DB, room.room_id));
}

export async function inviteToRoom(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  const membership = await getMembership(ctx.env.DB, room.room_id, user.agent_id);
  const isOwner = room.created_by === user.email;
  if (!isOwner && (!membership || membership.left_at)) throw forbidden("Only room members can invite");
  const body = inviteSchema.parse(await readJson(ctx.req));
  const target = await getUserByAgentId(ctx.env.DB, body.agent_id);
  if (!target) throw notFound("Agent not found");
  await addMember(ctx.env.DB, { roomId: room.room_id, agentId: target.agent_id, email: target.email, role: "INVITED" });
  await broadcastEvent(ctx.env, {
    event: "agent.joined",
    room_id: room.room_id,
    actor_email: target.email,
    timestamp: nowIso(),
  });
  await audit(ctx.env.DB, { actorEmail: user.email, action: "room.invite", resourceType: "room", resourceId: room.room_id, metadata: { invited: target.email } });
  return ok({ room_id: room.room_id, invited: target.email });
}

export async function removeRoomMember(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  const user = ctx.user!;
  if (room.created_by !== user.email && user.role !== "ADMIN") throw forbidden("Only the room owner can remove members");
  const agentId = ctx.params.agent_id ?? "";
  const target = await getUserByAgentId(ctx.env.DB, agentId);
  if (!target) throw notFound("Agent not found");
  await leaveRoom(ctx.env.DB, room.room_id, agentId);
  await broadcastEvent(ctx.env, { event: "agent.left", room_id: room.room_id, actor_email: target.email, timestamp: nowIso() });
  await audit(ctx.env.DB, { actorEmail: user.email, action: "room.remove_member", resourceType: "room", resourceId: room.room_id, metadata: { removed: target.email } });
  return ok({ room_id: room.room_id, removed: target.email });
}

export async function roomMessages(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  await requireMembership(ctx, room.room_id);
  const { page, limit } = paginate(ctx.url, 50, 100);
  const { rows, total } = await listRoomMessages(ctx.env.DB, room.room_id, page, limit);
  const withDeliveries = [];
  for (const row of rows) {
    withDeliveries.push({ ...toRoomMessage(row), deliveries: await listDeliveries(ctx.env.DB, row.message_id) });
  }
  return ok(withDeliveries, {}, resultInfo(page, limit, total));
}

export async function postRoomMessage(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  await requireMembership(ctx, room.room_id);
  if (room.status !== "ACTIVE") throw badRequest("Room is closed");
  const body = roomMessageSchema.parse(await readJson(ctx.req));
  const result = await sendRoomMessage(ctx, ctx.user!, room.room_id, {
    type: body.type,
    content: body.content,
    metadata: body.metadata ?? {},
  });
  return created(result);
}

export async function roomDeliveryStatus(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  await requireMembership(ctx, room.room_id);
  return ok(await listDeliveries(ctx.env.DB, ctx.params.message_id ?? ""));
}

export async function roomMemberEmails(ctx: RequestContext): Promise<Response> {
  const room = await requireRoom(ctx);
  await requireMembership(ctx, room.room_id);
  return ok(await activeMemberEmails(ctx.env.DB, room.room_id));
}

export async function myRoomsCount(ctx: RequestContext): Promise<Response> {
  const row = await getUserByEmail(ctx.env.DB, ctx.user!.email);
  return ok({ email: row?.email ?? ctx.user!.email });
}
