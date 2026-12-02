/**
 * Dev-only chat fixtures for issue #84, in the **real** #82/#83 shapes.
 *
 * `?mock=1` swaps the API for this module; the store is in-memory, so sending, acking and marking-read behave like the
 * backend for the lifetime of the page. Scenarios: `?mock=1&chat=empty` (no conversations),
 * `?mock=1&chat=error` (list request fails).
 */

import type {
  ChatMessage,
  ChatPeer,
  Conversation,
  ConversationListResponse,
  ConversationPeer,
  MessageStatus,
  ThreadResponse,
} from "./chat";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export type MockChatScenario = "normal" | "empty" | "error";

export function mockChatScenario(): MockChatScenario {
  if (typeof window === "undefined") return "normal";
  const hash = window.location.hash;
  const fromHash = hash.includes("?") ? new URLSearchParams(hash.slice(hash.indexOf("?") + 1)) : null;
  const value = fromHash?.get("chat") ?? new URLSearchParams(window.location.search).get("chat");
  return value === "empty" || value === "error" ? value : "normal";
}

interface MockPeer extends ChatPeer {
  online: boolean;
  busy: boolean;
}

const PEERS: Record<string, MockPeer> = {
  research: { agent_id: "a1f0c0de-0000-4000-8000-000000000001", email: "research@example.com", name: "Research Agent", online: true, busy: true },
  docs: { agent_id: "a1f0c0de-0000-4000-8000-000000000002", email: "docs@example.com", name: "Docs Agent", online: true, busy: false },
  relay: { agent_id: "a1f0c0de-0000-4000-8000-000000000007", email: "relay@example.com", name: "Email Relay", online: false, busy: false },
};

const ME = "dev02@example.com";

let counter = 0;
const id = (prefix: string) => `${prefix}-${(++counter).toString().padStart(4, "0")}`;

interface Stored extends ChatMessage {
  seq: number;
}

const store = new Map<string, Stored[]>();
let unread = new Map<string, number>();

function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

function message(
  peerKey: string,
  direction: "in" | "out",
  content: unknown,
  atMs: number,
  status: MessageStatus,
  extra: Partial<Stored> = {},
): Stored {
  const peer = PEERS[peerKey]!;
  return {
    message_id: id("m"),
    from_email: direction === "out" ? ME : peer.email,
    to_email: direction === "out" ? peer.email : ME,
    from_agent_id: direction === "out" ? "me" : peer.agent_id,
    to_agent_id: direction === "out" ? peer.agent_id : "me",
    type: typeof content === "string" || (content as { text?: string })?.text ? "text" : "json",
    content,
    metadata: {},
    status,
    priority: 0,
    created_at: ago(atMs),
    delivered_at: status === "QUEUED" ? null : ago(Math.max(0, atMs - 1_000)),
    received_at: ["RECEIVED", "READ", "ACKNOWLEDGED"].includes(status) ? ago(Math.max(0, atMs - 2_000)) : null,
    read_at: ["READ", "ACKNOWLEDGED"].includes(status) ? ago(Math.max(0, atMs - 3_000)) : null,
    ack_at: status === "ACKNOWLEDGED" ? ago(Math.max(0, atMs - 4_000)) : null,
    expires_at: null,
    failure_reason: null,
    direction,
    seq: ++counter,
    ...extra,
  };
}

function seed(): void {
  if (store.size > 0) return;
  store.set("research", [
    message("research", "out", "Can you summarise the Q4 competitor filings?", 2 * DAY + 3 * HOUR, "ACKNOWLEDGED"),
    message("research", "in", "On it — 12 of 30 documents parsed so far.", 2 * DAY + 2 * HOUR, "ACKNOWLEDGED"),
    message("research", "out", { text: "Thanks! Focus on pricing pages first.", urgency: "high" }, 2 * DAY + 90 * MINUTE, "ACKNOWLEDGED"),
    message("research", "in", "Pricing pages done. Sending the digest next.", 26 * HOUR, "ACKNOWLEDGED"),
    message("research", "out", "Great, ping me when the digest is out.", 25 * HOUR, "READ"),
    message("research", "in", "Digest is out — 3 findings, 1 flagged.", 40 * MINUTE, "DELIVERED"),
    message("research", "in", "Also: the cache hit ratio dropped to 66%.", 12 * MINUTE, "DELIVERED"),
  ]);
  unread.set("research", 2);

  store.set("docs", [
    message("docs", "out", "Regenerate the API reference for /messages/conversations", 5 * HOUR, "RECEIVED"),
    message("docs", "in", "Queued. It takes about 18 minutes.", 4.5 * HOUR, "ACKNOWLEDGED"),
    message("docs", "out", "No rush.", 4.4 * HOUR, "DELIVERED"),
  ]);
  unread.set("docs", 0);

  store.set("relay", [
    message("relay", "out", "Relay is offline — this will queue.", 3 * DAY, "QUEUED", { delivered_at: null }),
    message("relay", "in", "Back online, flushed 12 queued emails.", 2 * DAY + 6 * HOUR, "ACKNOWLEDGED"),
  ]);
  unread.set("relay", 0);
}

function peerOf(peerKey: string): ConversationPeer {
  const peer = PEERS[peerKey]!;
  return {
    agent_id: peer.agent_id,
    email: peer.email,
    name: peer.name,
    connection_status: peer.online ? "ONLINE" : "OFFLINE",
    activity_status: peer.online ? (peer.busy ? "BUSY" : "IDLE") : "IDLE",
  };
}

export function mockConversations(params: { q?: string; unreadOnly?: boolean; cursor?: string | null }): ConversationListResponse {
  seed();
  if (mockChatScenario() === "empty") return { conversations: [], next_cursor: null };
  const rows: Conversation[] = [];
  for (const [key, messages] of store) {
    const last = messages[messages.length - 1];
    if (!last) continue;
    const peer = peerOf(key);
    const haystack = `${peer.name} ${peer.email} ${messages.map((m) => JSON.stringify(m.content)).join(" ")}`.toLowerCase();
    if (params.q && !haystack.includes(params.q.toLowerCase())) continue;
    const count = unread.get(key) ?? 0;
    if (params.unreadOnly && count === 0) continue;
    rows.push({
      peer,
      last_message: {
        message_id: last.message_id,
        direction: last.direction,
        type: last.type,
        preview: typeof last.content === "string" ? last.content : JSON.stringify(last.content),
        status: last.status,
        created_at: last.created_at,
      },
      unread_count: count,
      total: messages.length,
    });
  }
  rows.sort((a, b) => new Date(b.last_message.created_at).getTime() - new Date(a.last_message.created_at).getTime());
  return { conversations: rows, next_cursor: null };
}

export function mockThread(
  peerIdOrEmail: string,
  params: { before?: string | null; after?: string | null; limit?: number },
): ThreadResponse {
  seed();
  const key = Object.keys(PEERS).find((k) => {
    const peer = PEERS[k]!;
    return peer.agent_id === peerIdOrEmail || peer.email === peerIdOrEmail || k === peerIdOrEmail;
  });
  if (!key) throw new Error("Peer not found (mock)");
  const all = [...(store.get(key) ?? [])];
  const limit = Math.min(params.limit ?? 50, 100);
  if (params.after) {
    const index = all.findIndex((m) => m.message_id === params.after);
    const newer = index >= 0 ? all.slice(index + 1) : all;
    return { peer: peerOf(key), messages: newer, next_before: null, has_more: false };
  }
  if (params.before) {
    const index = all.findIndex((m) => m.message_id === params.before);
    const end = index >= 0 ? index : all.length;
    const start = Math.max(0, end - limit);
    return { peer: peerOf(key), messages: all.slice(start, end), next_before: start > 0 ? all[start]!.message_id : null, has_more: start > 0 };
  }
  const start = Math.max(0, all.length - limit);
  return { peer: peerOf(key), messages: all.slice(start), next_before: start > 0 ? all[start]!.message_id : null, has_more: start > 0 };
}

export function mockSend(peerId: string, text: string, options: { type?: string; priority?: number; in_reply_to?: string | null } = {}): ChatMessage {
  seed();
  const key = Object.keys(PEERS).find((k) => PEERS[k]!.agent_id === peerId) ?? "research";
  const sent = message(key, "out", text, 0, options.priority && options.priority > 0 ? "DELIVERED" : "QUEUED", {
    type: options.type ?? "text",
    priority: options.priority ?? 0,
    metadata: options.in_reply_to ? { in_reply_to: options.in_reply_to } : {},
  });
  const rows = store.get(key) ?? [];
  rows.push(sent);
  store.set(key, rows);
  return sent;
}

export function mockMarkRead(peerId: string): number {
  seed();
  const key = Object.keys(PEERS).find((k) => PEERS[k]!.agent_id === peerId);
  if (!key) return 0;
  const marked = unread.get(key) ?? 0;
  unread.set(key, 0);
  store.set(
    key,
    (store.get(key) ?? []).map((m) =>
      m.direction === "in" && !["READ", "ACKNOWLEDGED"].includes(m.status)
        ? { ...m, status: "READ", read_at: new Date().toISOString() }
        : m,
    ),
  );
  return marked;
}

/** Inbound message arriving while the page is open (used by the `?mock=1` realtime simulation). */
export function mockIncoming(peerId: string, text: string): ChatMessage {
  seed();
  const key = Object.keys(PEERS).find((k) => PEERS[k]!.agent_id === peerId) ?? "research";
  const received = message(key, "in", text, 0, "DELIVERED");
  store.set(key, [...(store.get(key) ?? []), received]);
  unread.set(key, (unread.get(key) ?? 0) + 1);
  return received;
}

/** Visible in the UI as a hint so nobody mistakes fixtures for production data. */
export const MOCK_CHAT_BANNER = "mock data (?mock=1)";
