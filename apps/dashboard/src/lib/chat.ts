/**
 * Direct-message chat contract (epic #81, issue #84).
 *
 * The API types come from `@hysen/shared` — #82 shipped `Conversation` / `ConversationPeer` / `ConversationLastMessage`
 * / `ConversationMessage`, so this module only re-exports them and keeps the presentation helpers. The thread's `peer`
 * carries no presence (only the list rows do), which is why `ChatPeer` keeps those two fields optional.
 *
 * #83 will add the bulk-read route and the `message.status` / `message.sent` frames; the UI already handles them.
 */

import type { Conversation, ConversationMessage, ConversationPeer, MessageStatus } from "@hysen/shared";

export type { Conversation, ConversationMessage, ConversationPeer, MessageStatus };

export type MessageDirection = ConversationMessage["direction"];

/** Peer as the UI needs it: list rows have presence, the thread endpoint returns id/email/name only. */
export type ChatPeer = Pick<ConversationPeer, "agent_id" | "email" | "name"> &
  Partial<Pick<ConversationPeer, "connection_status" | "activity_status">>;

/** One DM in a thread. */
export type ChatMessage = ConversationMessage;

export interface ConversationListResponse {
  conversations: Conversation[];
  /** Opaque `(last_at, peer_email)` cursor, `null` when this is the last page. */
  next_cursor: string | null;
}

export interface ThreadResponse {
  peer: ChatPeer;
  /** Oldest → newest within the page. */
  messages: ChatMessage[];
  next_before: string | null;
  has_more: boolean;
}


/**
 * Lifecycle order (spec §4.3), mirroring `@hysen/shared`'s `MESSAGE_STATUS`.
 *
 * Declared locally as a *value* on purpose: importing the shared constant would pull the zod schemas — and the whole
 * runtime of `@hysen/shared` — into the dashboard bundle (+59 kB). Type-only imports stay free.
 */
export const MESSAGE_STATUSES = ["QUEUED", "DELIVERED", "RECEIVED", "READ", "ACKNOWLEDGED"] as const satisfies readonly MessageStatus[];

/** An optimistic bubble that has not been confirmed by the API yet (issue #84 composer). */
export interface PendingMessage {
  local_id: string;
  idempotency_key: string;
  text: string;
  type: string;
  priority: number;
  in_reply_to?: string | null;
  created_at: string;
  state: "sending" | "failed";
  error?: string;
}

/** API paths from #82/#83; kept here so the whole feature is obvious in one place. */
export const chatPaths = {
  conversations: (params: string) => `/api/v1/messages/conversations${params}`,
  thread: (peer: string, params: string) =>
    `/api/v1/messages/conversations/${encodeURIComponent(peer)}/messages${params}`,
  /** #83: bulk "conversation seen" — the UI degrades to per-message acks when it is not deployed yet. */
  read: (peer: string) => `/api/v1/messages/conversations/${encodeURIComponent(peer)}/read`,
  send: "/api/v1/messages",
  ack: (id: string) => `/api/v1/messages/${id}/ack`,
  events: (id: string) => `/api/v1/messages/${id}/events`,
} as const;

/** Preview text for a message payload: `content.text` when present, else a short JSON summary (contract §#82). */
export function previewOf(content: unknown, type: string, max = 140): string {
  if (typeof content === "string") return truncate(content, max);
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    const text = record["text"];
    if (typeof text === "string" && text.trim() !== "") return truncate(text.trim(), max);
    try {
      return truncate(JSON.stringify(content), max);
    } catch {
      return `(${type})`;
    }
  }
  return content === null || content === undefined ? `(${type})` : truncate(String(content), max);
}

function truncate(value: string, max: number): string {
  const flat = value.replace(/\s+/gu, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** Human label for the text inside a bubble (JSON payloads are shown collapsed in the component). */
export function bubbleText(message: Pick<ChatMessage, "content" | "type">): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (content && typeof content === "object") {
    const text = (content as Record<string, unknown>)["text"];
    if (typeof text === "string") return text;
  }
  return "";
}

/** True when the bubble should be rendered as collapsible JSON rather than prose. */
export function isStructured(message: Pick<ChatMessage, "content" | "type">): boolean {
  if (message.type !== "text" && message.type !== "payload") return true;
  if (message.type === "payload") return true;
  const content = message.content;
  if (!content || typeof content !== "object") return false;
  return typeof (content as Record<string, unknown>)["text"] !== "string";
}

const STATUS_INDEX: Record<string, number> = {
  QUEUED: 0,
  DELIVERED: 1,
  RECEIVED: 2,
  READ: 3,
  ACKNOWLEDGED: 4,
};

/** Tick level 0–4 for one of my messages; `null` once it is acknowledged (show a double check). */
export function tickLevel(status: string): number {
  return STATUS_INDEX[status] ?? 0;
}

export const TICK_LABEL: Record<number, string> = {
  0: "Queued — waiting for the bus",
  1: "Delivered to the recipient's queue",
  2: "Received by the agent",
  3: "Read by the agent",
  4: "Acknowledged by the agent",
};

/** `YYYY-MM-DD` in local time, used for day separators. */
export function dayKey(iso: string): string {
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "Today" / "Yesterday" / "Monday, 24 Nov" for a day separator. */
export function dayLabel(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const sameDay = (a: Date, b: Date) => dayKey(a.toISOString()) === dayKey(b.toISOString());
  if (sameDay(date, now)) return "Today";
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (sameDay(date, yesterday)) return "Yesterday";
  return date.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "short" });
}

/** Group a thread into `[{ key, label, messages }]`, preserving order. */
export function groupByDay(messages: ChatMessage[], now = new Date()): { key: string; label: string; messages: ChatMessage[] }[] {
  const groups: { key: string; label: string; messages: ChatMessage[] }[] = [];
  for (const message of messages) {
    const key = dayKey(message.created_at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.messages.push(message);
    else groups.push({ key, label: dayLabel(message.created_at, now), messages: [message] });
  }
  return groups;
}

/** Initials for an avatar: "Deploy Bot" → "DB", "relay@example.com" → "RE". */
export function initials(name: string): string {
  const words = name.replace(/@.*/u, "").split(/[.\s_-]+/u).filter(Boolean);
  const letters = words.slice(0, 2).map((word) => word[0] ?? "");
  return (letters.join("") || name.slice(0, 2)).toUpperCase();
}

/** Stable, non-cryptographic colour for an avatar (same peer ⇒ same gradient). */
export function avatarTone(seed: string): string {
  const tones = [
    "from-cyan-400/80 to-sky-500/80",
    "from-violet-400/80 to-fuchsia-500/80",
    "from-emerald-400/80 to-teal-500/80",
    "from-amber-400/80 to-orange-500/80",
    "from-rose-400/80 to-pink-500/80",
  ];
  let hash = 0;
  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) % 997;
  return tones[hash % tones.length]!;
}

/** `#/messages/<agent_id>` (deep link) or `#/messages?to=<agent_id>` (#41) both open one thread. */
export function threadHash(agentId: string): string {
  return `#/messages/${encodeURIComponent(agentId)}`;
}
