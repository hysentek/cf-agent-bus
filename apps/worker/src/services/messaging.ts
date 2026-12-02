import type { RequestContext, AuthUser } from "../env.ts";
import type { Message, MessageStatus } from "@hysen/shared";
import { randomToken, uuid } from "../lib/crypto.ts";
import { HttpError, badRequest, forbidden, notFound, nowIso } from "../lib/http.ts";
import { deliverMany, deliverToAgent } from "../lib/bus.ts";
import { log } from "../lib/log.ts";
import { getUserByAgentId, getUserByEmail } from "../db/users.ts";
import { resolvePeer } from "../db/conversations.ts";
import {
  expireMessages,
  findIdempotent,
  getMessage,
  insertMessage,
  insertMessageEvent,
  listUnreadInbound,
  pendingForAgent,
  toMessage,
  updateMessageStatus,
} from "../db/messages.ts";
import { activeMemberEmails, getRoomMessage, insertDelivery, insertRoomMessage, listDeliveries, markDelivery, pendingDeliveriesForAgent, toRoomMessage } from "../db/rooms.ts";
import { markActive } from "./presence.ts";

export async function resolveRecipient(ctx: RequestContext, to: string) {
  const target = to.includes("@")
    ? await getUserByEmail(ctx.env.DB, to.toLowerCase())
    : await getUserByAgentId(ctx.env.DB, to);
  if (!target) throw notFound("Recipient not found in the agent directory");
  if (target.status !== "ACTIVE") throw badRequest("Recipient account is not active");
  return target;
}

/**
 * Optional `metadata.in_reply_to` (epic #81 §83): must be a message in this exact conversation,
 * so a reply can never point across agents.
 */
export async function validateInReplyTo(
  ctx: RequestContext,
  from: { email: string },
  to: { email: string },
  metadata: Record<string, unknown>,
): Promise<void> {
  const value = metadata?.in_reply_to;
  if (value === undefined) return;
  if (typeof value !== "string" || !value.trim()) {
    throw new HttpError(422, "validation_error", "metadata.in_reply_to must be a message id");
  }
  const row = await getMessage(ctx.env.DB, value.trim());
  if (!row) throw new HttpError(422, "validation_error", "metadata.in_reply_to message not found");
  const sameConversation =
    (row.from_email === from.email && row.to_email === to.email) ||
    (row.from_email === to.email && row.to_email === from.email);
  if (!sameConversation) {
    throw new HttpError(422, "validation_error", "metadata.in_reply_to must reference a message in this conversation");
  }
}

/** Notify the sender when someone else (recipient/admin) changes delivery state (epic #81 §83). */
async function notifySenderStatus(
  ctx: RequestContext,
  row: { message_id: string; from_agent_id: string; from_email: string },
  status: MessageStatus,
  actor: { agent_id: string; email: string },
  timestamp: string,
): Promise<void> {
  if (actor.email === row.from_email) return;
  await deliverToAgent(ctx.env, row.from_agent_id, {
    event: "message.status",
    message_id: row.message_id,
    status,
    peer: { agent_id: actor.agent_id, email: actor.email },
    timestamp,
  }).catch(() => undefined);
}

function sameConversation(
  row: { from_email: string; to_email: string },
  user: { email: string },
  peer: { email: string },
): boolean {
  return (
    (row.from_email === user.email && row.to_email === peer.email) ||
    (row.from_email === peer.email && row.to_email === user.email)
  );
}

export async function sendDirectMessage(
  ctx: RequestContext,
  user: AuthUser,
  input: {
    to: string;
    type: string;
    content: unknown;
    metadata: Record<string, unknown>;
    priority?: number;
    expires_in?: number;
  },
  idempotencyKey: string | null,
) {
  const ttl = Number.parseInt(ctx.env.MESSAGE_TTL_SECONDS ?? "604800", 10);
  if (idempotencyKey) {
    const existing = await findIdempotent(ctx.env.DB, user.email, idempotencyKey);
    if (existing) return { message: toMessage(existing), replayed: true as const };
  }

  const recipient = await resolveRecipient(ctx, input.to);
  await validateInReplyTo(ctx, user, recipient, input.metadata);
  const messageId = uuid();
  const expiresAt = input.expires_in ? new Date(Date.now() + input.expires_in * 1000).toISOString() : new Date(Date.now() + ttl * 1000).toISOString();

  const row = await insertMessage(ctx.env.DB, {
    messageId,
    fromEmail: user.email,
    toEmail: recipient.email,
    fromAgentId: user.agent_id,
    toAgentId: recipient.agent_id,
    type: input.type,
    content: input.content,
    metadata: input.metadata,
    priority: input.priority ?? 0,
    idempotencyKey,
    expiresAt,
  });

  await insertMessageEvent(ctx.env.DB, { messageId, eventType: "CREATED", actorEmail: user.email });
  await insertMessageEvent(ctx.env.DB, { messageId, eventType: "PERSISTED", actorEmail: user.email });
  await insertMessageEvent(ctx.env.DB, { messageId, eventType: "QUEUED", actorEmail: user.email });

  const message = toMessage(row);
  // Echo to the sender's other connections so a second tab/device shows the outgoing bubble.
  await deliverToAgent(ctx.env, user.agent_id, {
    event: "message.sent",
    message,
    timestamp: nowIso(),
  }).catch(() => undefined);
  const delivery = await deliverToAgent(ctx.env, recipient.agent_id, { event: "message", message, timestamp: nowIso() }).catch(
    (err: unknown) => {
      log({ event: "delivery_failed", level: "WARN", message_id: messageId, reason: err instanceof Error ? err.message : String(err) });
      return { delivered: false, transport: null };
    },
  );

  if (delivery.delivered) {
    await updateMessageStatus(ctx.env.DB, messageId, "DELIVERED");
    await insertMessageEvent(ctx.env.DB, { messageId, eventType: "DELIVERED", actorEmail: recipient.email, transport: delivery.transport });
    await notifySenderStatus(
      ctx,
      row,
      "DELIVERED",
      { agent_id: recipient.agent_id, email: recipient.email },
      nowIso(),
    );
  }

  const fresh = await getMessage(ctx.env.DB, messageId);
  return { message: toMessage(fresh ?? row), replayed: false as const };
}

export async function ackMessage(ctx: RequestContext, user: AuthUser, messageId: string, status: Extract<MessageStatus, "RECEIVED" | "READ" | "ACKNOWLEDGED">, metadata: Record<string, unknown>) {
  const row = await getMessage(ctx.env.DB, messageId);
  if (!row) throw notFound("Message not found");
  const isRecipient = row.to_email === user.email;
  const isSender = row.from_email === user.email;
  const isAdmin = user.role === "ADMIN";
  if (!isRecipient && !isSender && !isAdmin) throw forbidden("You cannot acknowledge this message");
  if (isSender && !isRecipient && !isAdmin) throw forbidden("Only the recipient can acknowledge a message");

  const order: MessageStatus[] = ["CREATED", "QUEUED", "DELIVERED", "RECEIVED", "READ", "ACKNOWLEDGED"];
  const currentIndex = order.indexOf(row.status as MessageStatus);
  const nextIndex = order.indexOf(status);
  if (currentIndex < 0) throw badRequest(`Cannot acknowledge a ${row.status} message`);
  if (nextIndex <= currentIndex) {
    const fresh = await getMessage(ctx.env.DB, messageId);
    return { message: toMessage(fresh ?? row), changed: false };
  }

  await updateMessageStatus(ctx.env.DB, messageId, status);
  await insertMessageEvent(ctx.env.DB, { messageId, eventType: status, actorEmail: user.email, metadata });

  // Bug #83: the actor is normally the recipient, so notifying only `if (isSender)` meant the
  // sender never learned about RECEIVED/READ/ACKNOWLEDGED. Notify the sender whenever someone
  // else changed the status.
  await notifySenderStatus(ctx, row, status, { agent_id: user.agent_id, email: user.email }, nowIso());

  const fresh = await getMessage(ctx.env.DB, messageId);
  return { message: toMessage(fresh ?? row), changed: true };
}

export async function pollForAgent(ctx: RequestContext, user: AuthUser, timeoutSeconds: number) {
  await markActive(ctx, user, "LONG_POLL").catch(() => undefined);
  await expireMessages(ctx.env.DB).catch(() => 0);
  const limit = Math.min(Math.max(timeoutSeconds, 1), Number.parseInt(ctx.env.POLL_MAX_TIMEOUT_SECONDS ?? "30", 10));

  let pending = await pendingForAgent(ctx.env.DB, user.agent_id);
  let waited: unknown = null;
  if (pending.length === 0) {
    waited = await waitFor(ctx, user, limit);
    pending = await pendingForAgent(ctx.env.DB, user.agent_id);
  }

  const messages = [];
  for (const row of pending) {
    if (row.status === "QUEUED") {
      await updateMessageStatus(ctx.env.DB, row.message_id, "DELIVERED");
      await insertMessageEvent(ctx.env.DB, { messageId: row.message_id, eventType: "DELIVERED", actorEmail: user.email, transport: "LONG_POLL" });
      await notifySenderStatus(
        ctx,
        row,
        "DELIVERED",
        { agent_id: user.agent_id, email: user.email },
        nowIso(),
      );
    }
    const fresh = await getMessage(ctx.env.DB, row.message_id);
    messages.push(toMessage(fresh ?? row));
  }

  const roomRows = await pendingDeliveriesForAgent(ctx.env.DB, user.agent_id);
  const roomMessages = [];
  for (const d of roomRows) {
    const messageId = String(d.message_id);
    if (d.status === "QUEUED") await markDelivery(ctx.env.DB, { messageId, agentId: user.agent_id, status: "DELIVERED" });
    roomMessages.push({
      message_id: messageId,
      room_id: d.room_id,
      room_name: d.room_name,
      from_email: d.from_email,
      from_agent_id: d.from_agent_id,
      type: d.type,
      content: safeJson(d.content),
      metadata: safeJson(d.metadata),
      created_at: d.message_created_at,
      status: "DELIVERED",
    });
  }

  // Realtime frames (message.status / message.sent) wake long-poll clients for one frame; the
  // messages themselves are still fetched from D1 above. (#84 forwards these frames.)
  return { messages, room_messages: roomMessages, events: waited ? [waited] : [] };
}

/**
 * POST /messages/conversations/{peer}/read (epic #81 §83): marks inbound messages from `peer`
 * below READ, up to `up_to` (inclusive, default all), records one message_event per message and
 * sends one message.status(READ) per message to the peer. Idempotent: second call → {updated:0}.
 */
export async function readConversation(
  ctx: RequestContext,
  user: AuthUser,
  peerInput: string,
  upToId: string | undefined,
): Promise<{ updated: number }> {
  const peer = await resolvePeer(ctx.env.DB, decodeURIComponent(peerInput));
  if (!peer) throw notFound("Peer not found");
  let upTo: { created_at: string; message_id: string } | null = null;
  if (upToId) {
    const row = await getMessage(ctx.env.DB, upToId);
    if (!row || !sameConversation(row, user, peer)) {
      throw notFound("up_to message not found in this conversation");
    }
    upTo = { created_at: row.created_at, message_id: row.message_id };
  }
  const rows = await listUnreadInbound(ctx.env.DB, {
    toEmail: user.email,
    fromEmail: peer.email,
    upToCreatedAt: upTo?.created_at ?? null,
    upToId: upTo?.message_id ?? null,
  });
  if (rows.length === 0) return { updated: 0 };

  const at = nowIso();
  const statements: D1PreparedStatement[] = [];
  for (const row of rows) {
    statements.push(
      ctx.env.DB.prepare(
        "UPDATE messages SET status = 'READ', read_at = ?1 WHERE message_id = ?2 AND status IN ('QUEUED','DELIVERED','RECEIVED')",
      ).bind(at, row.message_id),
    );
    statements.push(
      ctx.env.DB.prepare(
        "INSERT INTO message_events (event_id, message_id, event_type, actor_email, transport, metadata, created_at) VALUES (?1, ?2, 'READ', ?3, NULL, ?4, ?5)",
      ).bind(uuid(), row.message_id, user.email, JSON.stringify({ via: "conversation" }), at),
    );
  }
  const results = await ctx.env.DB.batch(statements);
  const changed: Message[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    if ((results[index * 2]?.meta?.changes ?? 0) > 0) changed.push(toMessage(rows[index]!));
  }
  if (changed.length > 0) {
    await deliverMany(
      ctx.env,
      peer.agent_id,
      changed.map((message) => ({
        event: "message.status",
        message_id: message.message_id,
        status: "READ",
        peer: { agent_id: user.agent_id, email: user.email },
        timestamp: at,
      })),
    ).catch(() => undefined);
  }
  return { updated: changed.length };
}

async function waitFor(ctx: RequestContext, user: AuthUser, timeoutSeconds: number): Promise<unknown> {
  try {
    const stub = getBusStub(ctx);
    const res = await stub.fetch(`https://bus/poll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId: user.agent_id, email: user.email, timeoutSeconds }),
    });
    const body = (await res.json()) as { event?: unknown; timeout?: boolean };
    return body.event ?? null;
  } catch {
    await new Promise((r) => setTimeout(r, 250));
    return null;
  }
}

function getBusStub(ctx: RequestContext): DurableObjectStub {
  return ctx.env.BUS.get(ctx.env.BUS.idFromName("global"));
}

function safeJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export async function sendRoomMessage(
  ctx: RequestContext,
  user: AuthUser,
  roomId: string,
  input: { type: string; content: unknown; metadata: Record<string, unknown> },
) {
  const row = await insertRoomMessage(ctx.env.DB, {
    roomId,
    fromAgentId: user.agent_id,
    fromEmail: user.email,
    type: input.type,
    content: input.content,
    metadata: input.metadata,
  });
  const message = toRoomMessage(row);
  const members = await activeMemberEmails(ctx.env.DB, roomId);
  const recipients = members.filter((m) => m.agent_id !== user.agent_id);

  for (const member of recipients) {
    await insertDelivery(ctx.env.DB, {
      messageId: row.message_id,
      roomId,
      recipientAgentId: member.agent_id,
      recipientEmail: member.user_email,
    });
    const delivery = await deliverToAgent(ctx.env, member.agent_id, { event: "room.message", message, timestamp: nowIso() }).catch(() => ({
      delivered: false,
      transport: null,
    }));
    if (delivery.delivered) {
      await markDelivery(ctx.env.DB, { messageId: row.message_id, agentId: member.agent_id, status: "DELIVERED" });
    }
  }

  const deliveries = await listDeliveries(ctx.env.DB, row.message_id);
  return { message, deliveries };
}

export async function getRoomMessageById(ctx: RequestContext, messageId: string) {
  const row = await getRoomMessage(ctx.env.DB, messageId);
  if (!row) throw notFound("Room message not found");
  return toRoomMessage(row);
}

export function idempotencyKeyFrom(req: Request): string | null {
  const key = req.headers.get("idempotency-key");
  if (!key) return null;
  return key.length > 128 ? key.slice(0, 128) : key;
}

export function newRequestId(): string {
  return randomToken(8);
}
