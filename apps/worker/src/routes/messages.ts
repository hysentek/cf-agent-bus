import type { RequestContext } from "../env.ts";
import { ackSchema, conversationReadSchema, sendMessageSchema } from "@hysen/shared";
import { created, notFound, ok, paginate, readJson, resultInfo } from "../lib/http.ts";
import { ackMessage, idempotencyKeyFrom, pollForAgent, readConversation, sendDirectMessage } from "../services/messaging.ts";
import { getMessage, insertMessageEvent, listMessageEvents, listMessages, toMessage } from "../db/messages.ts";
import { audit } from "../db/audit.ts";
import { forbidden } from "../lib/http.ts";
import { getUserByEmail } from "../db/users.ts";
import { conversationsPage, threadPage } from "../services/conversations.ts";

export async function sendMessage(ctx: RequestContext): Promise<Response> {
  const body = sendMessageSchema.parse(await readJson(ctx.req));
  const result = await sendDirectMessage(
    ctx,
    ctx.user!,
    { ...body, content: body.content ?? null, metadata: body.metadata ?? {} },
    idempotencyKeyFrom(ctx.req),
  );
  return created({ message: result.message, replayed: result.replayed });
}

export async function listMyMessages(ctx: RequestContext): Promise<Response> {
  const { page, limit } = paginate(ctx.url);
  const box = ctx.url.searchParams.get("box") === "outbox" ? "outbox" : "inbox";
  const { rows, total } = await listMessages(ctx.env.DB, {
    email: ctx.user!.email,
    box,
    status: ctx.url.searchParams.get("status") ?? undefined,
    q: ctx.url.searchParams.get("q") ?? undefined,
    page,
    limit,
  });
  return ok(rows.map(toMessage), {}, resultInfo(page, limit, total));
}

export async function getMessageById(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const row = await getMessage(ctx.env.DB, ctx.params.message_id ?? "");
  if (!row) throw notFound("Message not found");
  const isParticipant = row.from_email === user.email || row.to_email === user.email;
  if (!isParticipant && user.role !== "ADMIN") throw forbidden("You can only read your own messages");
  if (!isParticipant && user.role === "ADMIN") {
    await audit(ctx.env.DB, {
      actorEmail: user.email,
      action: "admin.message.read",
      resourceType: "message",
      resourceId: row.message_id,
    });
  }
  return ok(toMessage(row));
}

export async function getMessageTimeline(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const row = await getMessage(ctx.env.DB, ctx.params.message_id ?? "");
  if (!row) throw notFound("Message not found");
  const isParticipant = row.from_email === user.email || row.to_email === user.email;
  if (!isParticipant && user.role !== "ADMIN") throw forbidden("You can only read your own messages");
  const events = await listMessageEvents(ctx.env.DB, row.message_id);
  return ok({ message_id: row.message_id, status: row.status, events });
}

export async function ackMessageRoute(ctx: RequestContext): Promise<Response> {
  const body = ackSchema.parse(await readJson(ctx.req));
  const result = await ackMessage(ctx, ctx.user!, ctx.params.message_id ?? "", body.status, body.metadata ?? {});
  return ok(result);
}

export async function pollMessages(ctx: RequestContext): Promise<Response> {
  const timeoutParam = ctx.url.searchParams.get("timeout");
  const timeout = Math.min(Math.max(Number.parseInt(timeoutParam ?? "0", 10) || 0, 0), 30);
  const result = await pollForAgent(ctx, ctx.user!, timeout);
  return ok(result);
}

export async function markDelivered(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const row = await getMessage(ctx.env.DB, ctx.params.message_id ?? "");
  if (!row) throw notFound("Message not found");
  if (row.to_email !== user.email) throw forbidden("Only the recipient can mark delivery");
  await insertMessageEvent(ctx.env.DB, { messageId: row.message_id, eventType: "DELIVERED", actorEmail: user.email });
  return ok({ message_id: row.message_id, status: row.status });
}

export async function countForAgent(ctx: RequestContext): Promise<Response> {
  const row = await getUserByEmail(ctx.env.DB, ctx.user!.email);
  return ok({ email: row?.email ?? ctx.user!.email, agent_id: row?.agent_id ?? ctx.user!.agent_id });
}

/** `GET /api/v1/messages/conversations` — one row per peer, newest first (epic #81 §82). */
export async function listConversationsRoute(ctx: RequestContext): Promise<Response> {
  const result = await conversationsPage(ctx.env, ctx.user!, {
    q: ctx.url.searchParams.get("q") ?? undefined,
    unreadOnly: ctx.url.searchParams.get("unread_only") ?? undefined,
    limit: ctx.url.searchParams.get("limit") ?? undefined,
    cursor: ctx.url.searchParams.get("cursor") ?? undefined,
  });
  return ok(result);
}

/** `GET /api/v1/messages/conversations/{peer}/messages` — two-way thread with one peer. */
export async function conversationThreadRoute(ctx: RequestContext): Promise<Response> {
  const result = await threadPage(ctx.env, ctx.user!, ctx.params.peer ?? "", {
    before: ctx.url.searchParams.get("before") ?? undefined,
    after: ctx.url.searchParams.get("after") ?? undefined,
    limit: ctx.url.searchParams.get("limit") ?? undefined,
  });
  return ok(result);
}

/** POST /messages/conversations/{peer}/read — bulk mark inbound messages READ (epic #81 §83). */
export async function readConversationRoute(ctx: RequestContext): Promise<Response> {
  const body = conversationReadSchema.parse(await readJson(ctx.req));
  const result = await readConversation(ctx, ctx.user!, ctx.params.peer ?? "", body.up_to);
  return ok(result);
}
