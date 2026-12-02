/**
 * Direct Messages conversation view (epic #81 §82): list with unread counts + two-way thread.
 * Response shapes are the shared `Conversation*` types (#82/#84 contract).
 */
import type { Env } from "../env.ts";
import { notFound, validationError } from "../lib/http.ts";
import { getMessage } from "../db/messages.ts";
import {
  decodeConversationCursor,
  encodeConversationCursor,
  listConversations,
  peersFor,
  resolvePeer,
  threadMessages,
  toMessage,
} from "../db/conversations.ts";
import { effectivePresence, offlineTimeoutSeconds } from "./activity.ts";
import type { Conversation, ConversationLastMessage, ConversationMessage, ConversationPeer } from "@hysen/shared";

const PREVIEW_MAX = 140;

/** Short single-line preview: `content.text` when present, else a compact JSON summary. */
export function previewOf(type: string, rawContent: string): string {
  let content: unknown;
  try {
    content = JSON.parse(rawContent || "null");
  } catch {
    content = rawContent;
  }
  let text: string;
  if (content && typeof content === "object" && typeof (content as { text?: unknown }).text === "string") {
    text = (content as { text: string }).text;
  } else if (typeof content === "string") {
    text = content;
  } else if (content === null || content === undefined) {
    text = type === "text" ? "" : `[${type}]`;
  } else {
    text = JSON.stringify(content);
  }
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > PREVIEW_MAX ? `${single.slice(0, PREVIEW_MAX - 1)}…` : single;
}

/** Boolean so the SQL LIMIT can take a numeric literal safely. */
function clampLimit(raw: string | null, fallback: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(100, Math.max(1, parsed));
}

export async function conversationsPage(
  env: Env,
  me: { email: string },
  query: { q?: string; unreadOnly?: string; limit?: string; cursor?: string },
): Promise<{ conversations: Conversation[]; next_cursor: string | null }> {
  const limit = clampLimit(query.limit ?? null, 25);
  const cursor = decodeConversationCursor(query.cursor);
  if (query.cursor && !cursor) throw validationError("invalid cursor");
  const { rows, hasMore } = await listConversations(env.DB, me.email, {
    q: query.q?.trim() || undefined,
    unreadOnly: query.unreadOnly === "true" || query.unreadOnly === "1",
    limit,
    cursor,
  });
  const peers = await peersFor(env.DB, rows.map((row) => row.peer_email));
  const timeoutSeconds = offlineTimeoutSeconds(env);
  const now = Date.now();

  const conversations: Conversation[] = rows.map((row) => {
    const identity = peers.get(row.peer_email.toLowerCase());
    const presence = effectivePresence(
      {
        connection_status: identity?.connection_status ?? null,
        transport: identity?.transport ?? null,
        last_seen_at: identity?.last_seen_at ?? null,
      },
      timeoutSeconds,
      now,
    );
    const peer: ConversationPeer = {
      agent_id: identity?.agent_id ?? "",
      email: identity?.email ?? row.peer_email,
      name: identity?.name || identity?.email || row.peer_email,
      connection_status: presence.connection_status,
      activity_status: (identity?.activity_status as string | null) ?? "IDLE",
    };
    const last: ConversationLastMessage = {
      message_id: row.last_message_id,
      direction: row.last_direction,
      type: row.last_type,
      preview: previewOf(row.last_type, row.last_content),
      status: row.last_status,
      created_at: row.last_created_at,
    };
    return { peer, last_message: last, unread_count: row.unread ?? 0, total: row.total ?? 0 };
  });

  const lastRow = rows[rows.length - 1];
  const next = hasMore && lastRow ? encodeConversationCursor(lastRow) : null;
  return { conversations, next_cursor: next };
}

export async function threadPage(
  env: Env,
  me: { email: string },
  peerParam: string,
  query: { before?: string; after?: string; limit?: string },
): Promise<{ peer: { agent_id: string; email: string; name: string }; messages: ConversationMessage[]; next_before: string | null; has_more: boolean }> {
  const peer = await resolvePeer(env.DB, peerParam);
  if (!peer) throw notFound("Peer not found");
  for (const value of [query.after]) {
    if (value !== undefined && Number.isNaN(Date.parse(value))) throw validationError("after must be an ISO timestamp");
  }
  const limit = clampLimit(query.limit ?? null, 50);
  // `before` is opaque: either a message_id (keyset, preferred) or an ISO timestamp.
  let before: { at: string; id: string } | undefined;
  if (query.before) {
    const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(query.before);
    if (isId) {
      const anchor = await getMessage(env.DB, query.before);
      if (!anchor) throw validationError("before message not found");
      before = { at: anchor.created_at, id: anchor.message_id };
    } else {
      if (Number.isNaN(Date.parse(query.before))) throw validationError("before must be a message id or ISO timestamp");
      before = { at: new Date(Date.parse(query.before)).toISOString(), id: "" };
    }
  }
  const { rows, hasMore } = await threadMessages(env.DB, me.email, peer.email, {
    before,
    after: query.after,
    limit,
  });
  const messages: ConversationMessage[] = rows.map((row) => ({
    ...toMessage(row),
    direction: row.from_email.toLowerCase() === me.email.toLowerCase() ? "out" : "in",
  }));
  const oldest = messages[0];
  return {
    peer,
    messages,
    next_before: hasMore && oldest ? oldest.message_id : null,
    has_more: hasMore,
  };
}
