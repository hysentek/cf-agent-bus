import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiList, apiPaths } from "../lib/api";
import { mockEnabled } from "../lib/mockActivity";
import { mockConversations, mockMarkRead, mockSend, mockThread } from "../lib/mockChat";
import {
  chatPaths,
  previewOf,
  threadHash,
  type ChatMessage,
  type ChatPeer,
  type Conversation,
  type MessageStatus,
} from "../lib/chat";
import type { RealtimeStatus } from "../lib/realtime";
import { useBusFrames } from "../lib/busEvents";
import { Icon, PageHeader, Toast } from "../components/ui";
import ConversationList from "../components/messages/ConversationList";
import Thread from "../components/messages/Thread";
import Composer from "../components/messages/Composer";
import MessageDetailsDrawer from "../components/messages/MessageDetailsDrawer";
import NewConversationDialog from "../components/messages/NewConversationDialog";

/**
 * Direct Messages as a chat (issue #84, epic #81).
 *
 * Left: conversations with one row per agent (unread aware). Centre: the two-way thread. Bottom: composer.
 * Details drawer per message. Everything is typed from the #82/#83 contract (`lib/chat.ts`), so the mock fixtures and
 * the real API cannot drift apart — the failure mode #64 taught us to avoid.
 *
 * Routing: `#/messages/<agent_id>` and the older `#/messages?to=<agent_id>` both open that thread, and that is what the
 * Message buttons on Live Activity / agent detail produce.
 */
export default function DirectMessages({
  me,
  tick,
  status = "offline",
  composeTo = null,
  peerId = null,
  onOpenLive,
  onMessageRead,
  onUnreadChange,
}: {
  me: User;
  tick: number;
  status?: RealtimeStatus;
  composeTo?: string | null;
  /** `#/messages/<agent_id>` deep link (new in #84). */
  peerId?: string | null;
  onOpenLive?: () => void;
  onMessageRead: () => void;
  /** Lifts the total unread count to the sidebar badge. */
  onUnreadChange?: (count: number) => void;
}) {
  const mock = mockEnabled();

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [unreadOnly, setUnreadOnly] = useState(false);

  const [activePeerId, setActivePeerId] = useState<string | null>(peerId ?? composeTo ?? null);
  const [peer, setPeer] = useState<ChatPeer | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState<Record<string, string>>({});
  const [flash, setFlash] = useState<string | null>(null);

  const [details, setDetails] = useState<ChatMessage | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [mobileThread, setMobileThread] = useState(false);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingSend = useRef<Map<string, { text: string; type: string; priority: number; in_reply_to: string | null }>>(new Map());
  const idemKey = useRef<string>("");

  const flashFor = (text: string) => {
    setFlash(text);
    window.setTimeout(() => setFlash(null), 3200);
  };

  // ---------------------------------------------------------------- conversation list
  const loadConversations = useCallback(
    async (append = false, nextCursor: string | null = null) => {
      if (append) setListLoading(true);
      else setListLoading(conversations.length === 0);
      try {
        if (mock) {
          if (mockConversations({}).conversations.length === 0) {
            setConversations([]);
            setCursor(null);
          } else {
            const data = mockConversations({ q: debounced, unreadOnly, cursor: nextCursor });
            setConversations((previous) => (append ? [...previous, ...data.conversations] : data.conversations));
            setCursor(data.next_cursor);
          }
        } else {
          const params = new URLSearchParams({ limit: "30" });
          if (debounced) params.set("q", debounced);
          if (unreadOnly) params.set("unread_only", "true");
          if (nextCursor) params.set("cursor", nextCursor);
          const data = await api<{ conversations: Conversation[]; next_cursor: string | null }>(
            chatPaths.conversations(`?${params.toString()}`),
          );
          setConversations((previous) => (append ? [...previous, ...data.conversations] : data.conversations));
          setCursor(data.next_cursor);
        }
        setListError(null);
      } catch (err) {
        setListError(err instanceof Error ? err.message : "Could not load conversations");
      } finally {
        setListLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [debounced, mock, unreadOnly],
  );

  useEffect(() => {
    void loadConversations(false, null);
    // `tick` forces a refresh when another page marks something read.
  }, [loadConversations, tick]);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  const totalUnread = useMemo(() => conversations.reduce((sum, row) => sum + row.unread_count, 0), [conversations]);
  useEffect(() => {
    onUnreadChange?.(totalUnread);
  }, [onUnreadChange, totalUnread]);

  // ---------------------------------------------------------------- thread
  const loadThread = useCallback(
    async (peerKey: string, mode: "initial" | "older" | "newer" = "initial", cursorValue: string | null = null) => {
      setThreadLoading(true);
      try {
        if (mock) {
          const data = mockThread(
            peerKey,
            mode === "older" ? { before: cursorValue, limit: 50 } : mode === "newer" ? { after: cursorValue } : { limit: 50 },
          );
          setPeer(data.peer);
          setMessages((previous) =>
            mode === "older" ? [...data.messages, ...previous] : mode === "newer" ? [...previous, ...data.messages] : data.messages,
          );
          setHasMore(data.has_more);
        } else {
          const params = new URLSearchParams({ limit: "50" });
          if (mode === "older" && cursorValue) params.set("before", cursorValue);
          if (mode === "newer" && cursorValue) params.set("after", cursorValue);
          const data = await api<{
            peer: ChatPeer;
            messages: ChatMessage[];
            next_before: string | null;
            has_more: boolean;
          }>(chatPaths.thread(peerKey, `?${params.toString()}`));
          setPeer(data.peer);
          setMessages((previous) =>
            mode === "older" ? [...data.messages, ...previous] : mode === "newer" ? [...previous, ...data.messages] : data.messages,
          );
          setHasMore(data.has_more);
        }
        setThreadError(null);
      } catch (err) {
        setThreadError(err instanceof Error ? err.message : "Could not load this conversation");
      } finally {
        setThreadLoading(false);
      }
    },
    [mock],
  );

  /** Open a thread: reset, load, mark read, deep-link, focus the composer. */
  const openThread = useCallback(
    async (peerKey: string) => {
      setActivePeerId(peerKey);
      setMobileThread(true);
      setMessages([]);
      setReplyingTo(null);
      setFailed({});
      history.replaceState(null, "", threadHash(peerKey));
      await loadThread(peerKey, "initial");
      composerRef.current?.focus();
    },
    [loadThread],
  );

  // Opening a thread marks inbound messages READ (bulk in #83); Acknowledge stays manual.
  const markRead = useCallback(
    async (peerKey: string) => {
      try {
        if (mock) mockMarkRead(peerKey);
        else {
          // #83 accepts `up_to` (the newest message in the thread) and is idempotent.
          const upTo = [...messages].reverse().find((message) => message.direction === "in")?.message_id;
          await api(chatPaths.read(peerKey), {
            method: "POST",
            body: JSON.stringify(upTo ? { up_to: upTo } : {}),
          });
        }
        setConversations((previous) =>
          previous.map((row) => (row.peer.agent_id === peerKey ? { ...row, unread_count: 0 } : row)),
        );
        onMessageRead();
      } catch {
        // #83 may not be deployed yet: fall back to acknowledging the visible inbound messages one by one.
        const unreadInbound = messages.filter((message) => message.direction === "in" && !["READ", "ACKNOWLEDGED"].includes(message.status));
        for (const message of unreadInbound) {
          await api(chatPaths.ack(message.message_id), { method: "POST", body: JSON.stringify({ status: "READ" }) }).catch(() => undefined);
        }
        if (unreadInbound.length > 0) onMessageRead();
      }
    },
    [messages, mock, onMessageRead],
  );

  // Deep link / Message button: open the requested thread once.
  useEffect(() => {
    const target = peerId ?? composeTo;
    if (!target) return;
    if (target === activePeerId && messages.length > 0) return;
    void openThread(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peerId, composeTo]);

  // Read state: only when the thread is visible and the window is focused.
  useEffect(() => {
    if (!activePeerId || !peer) return;
    if (document.visibilityState !== "visible") return;
    void markRead(activePeerId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePeerId, peer?.agent_id, messages.length]);

  // ---------------------------------------------------------------- send (optimistic)
  const send = async (payload: { text: string; type: string; priority: number; in_reply_to: string | null }) => {
    if (!activePeerId) return;
    const localId = `local-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const key = `${activePeerId}-${localId}`;
    idemKey.current = `dsh-${activePeerId}-${localId}`;
    pendingSend.current.set(localId, payload);

    const optimistic: ChatMessage = {
      message_id: localId,
      from_email: me.email,
      to_email: peer?.email ?? "",
      from_agent_id: me.agent_id,
      to_agent_id: peer?.agent_id ?? activePeerId,
      type: payload.type,
      content: { text: payload.text },
      metadata: payload.in_reply_to ? { in_reply_to: payload.in_reply_to } : {},
      status: "QUEUED",
      priority: payload.priority,
      created_at: new Date().toISOString(),
      delivered_at: null,
      received_at: null,
      read_at: null,
      ack_at: null,
      expires_at: null,
      failure_reason: null,
      direction: "out",
    };
    setMessages((previous) => [...previous, optimistic]);
    setReplyingTo(null);

    try {
      if (mock) {
        const confirmed = mockSend(activePeerId, payload.text, payload);
        setMessages((previous) => previous.map((message) => (message.message_id === localId ? confirmed : message)));
      } else {
        const sent = await api<{ message?: { message_id: string; status?: string } }>(chatPaths.send, {
          method: "POST",
          headers: { "Idempotency-Key": idemKey.current },
          body: JSON.stringify({
            to: peer?.email ?? activePeerId,
            type: payload.type,
            content: payload.type === "text" ? { text: payload.text } : { text: payload.text },
            priority: payload.priority,
            metadata: payload.in_reply_to ? { in_reply_to: payload.in_reply_to } : undefined,
          }),
        });
        const id = sent.message?.message_id;
        setMessages((previous) => {
          // The optimistic bubble becomes the server row — and the `message.sent` echo can land first with the real
          // id, which would leave two bubbles for one message. Dedupe by message_id after the swap.
          const swapped = previous.map((message) =>
            message.message_id === localId
              ? { ...message, message_id: id ?? localId, status: (sent.message?.status ?? "QUEUED") as MessageStatus }
              : message,
          );
          const seen = new Set<string>();
          return swapped.filter((message) => {
            if (seen.has(message.message_id)) return false;
            seen.add(message.message_id);
            return true;
          });
        });
        pendingSend.current.delete(localId);
        void loadConversations(false, null);
      }
      setFailed((previous) => {
        const next = { ...previous };
        delete next[key];
        return next;
      });
    } catch (err) {
      const text = err instanceof Error ? err.message : "send failed";
      setFailed((previous) => ({ ...previous, [key]: text }));
      flashFor(`Send failed: ${text}`);
    }
  };

  const retry = (message: ChatMessage) => {
    const payload = pendingSend.current.get(message.message_id);
    if (!payload) return;
    setMessages((previous) => previous.filter((row) => row.message_id !== message.message_id));
    void send(payload);
  };

  const acknowledge = async (message: ChatMessage, next: "RECEIVED" | "READ" | "ACKNOWLEDGED") => {
    try {
      if (!mock) await api(chatPaths.ack(message.message_id), { method: "POST", body: JSON.stringify({ status: next }) });
      setMessages((previous) => previous.map((row) => (row.message_id === message.message_id ? { ...row, status: next } : row)));
      setDetails((previous) => (previous && previous.message_id === message.message_id ? { ...previous, status: next } : previous));
      flashFor(`Marked ${next.toLowerCase()}`);
      onMessageRead();
    } catch (err) {
      flashFor(err instanceof Error ? err.message : "Acknowledge failed");
    }
  };

  // ---------------------------------------------------------------- realtime
  useBusFrames((frame) => {
    const name = frame["event"];
    if (typeof name !== "string") return;
    const frameMessage = (frame["message"] ?? frame["event_data"]) as ChatMessage | undefined;

    if (name === "message" || name === "message.sent") {
      if (!frameMessage) return;
      const peerMatches =
        frameMessage.from_email === peer?.email ||
        frameMessage.to_email === peer?.email ||
        frameMessage.from_agent_id === activePeerId ||
        frameMessage.to_agent_id === activePeerId;
      if (peerMatches && activePeerId) {
        setMessages((previous) =>
          previous.some((row) => row.message_id === frameMessage.message_id) ? previous : [...previous, frameMessage],
        );
      }
      void loadConversations(false, null);
      return;
    }

    if (name === "message.status") {
      // Documented shape (AGENTS.md §4 / #83): { event, message_id, status, peer, timestamp } — no nested message.
      const id = (frame["message_id"] as string | undefined) ?? frameMessage?.message_id;
      const nextStatus = (frame["status"] as string | undefined) ?? frameMessage?.status;
      if (!id || !nextStatus) return;
      setMessages((previous) =>
        previous.map((row) => (row.message_id === id ? { ...row, status: nextStatus as MessageStatus } : row)),
      );
    }
  });

  const activeConversation = conversations.find((row) => row.peer.agent_id === activePeerId) ?? null;

  return (
    <div className="flex h-[calc(100vh-8.5rem)] min-h-[34rem] flex-col gap-3">
      <PageHeader
        title="Direct Messages"
        subtitle="One conversation per agent — read the whole back-and-forth and reply without leaving the thread."
        action={
          <>
            {mock && <span className="badge badge-warn">mock data (?mock=1)</span>}
            {onOpenLive && (
              <button type="button" className="btn-ghost" onClick={onOpenLive}>
                <Icon name="activity" className="mr-1" /> Live Activity
              </button>
            )}
          </>
        }
      />

      {flash && <Toast onDismiss={() => setFlash(null)}>{flash}</Toast>}

      <div className="card grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-hidden p-0 lg:grid-cols-[minmax(16rem,20rem)_1fr]">
        {/* Left pane: hidden on mobile while a thread is open */}
        <div className={`min-h-0 border-line lg:border-r ${mobileThread ? "hidden lg:block" : "block"}`}>
          <ConversationList
            conversations={conversations}
            loading={listLoading}
            error={listError}
            query={query}
            onQuery={setQuery}
            unreadOnly={unreadOnly}
            onUnreadOnly={setUnreadOnly}
            activePeerId={activePeerId}
            onOpen={(id) => void openThread(id)}
            onNew={() => setNewOpen(true)}
            onLoadMore={() => cursor && void loadConversations(true, cursor)}
            hasMore={Boolean(cursor)}
          />
        </div>

        {/* Right pane: thread + composer */}
        <div className={`flex min-h-0 flex-col ${mobileThread ? "flex" : "hidden lg:flex"}`}>
          <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 lg:hidden">
            <button
              type="button"
              className="btn-ghost px-2 py-1 text-xs"
              onClick={() => {
                setMobileThread(false);
                history.replaceState(null, "", "#/messages");
              }}
            >
              <Icon name="chevronLeft" /> Conversations
            </button>
            {activeConversation && <span className="truncate text-[12px] text-muted">{activeConversation.peer.name}</span>}
          </div>

          {threadError && (
            <div className="m-3 rounded-control border border-danger/40 bg-danger/10 p-2.5 text-xs text-[#ffc2cc]">
              {threadError} · #83 may not be deployed yet, so the thread endpoint can answer 404.
            </div>
          )}

          <Thread
            peer={peer}
            messages={messages}
            loading={threadLoading}
            hasMore={hasMore}
            onLoadOlder={() => {
              const oldest = messages[0];
              if (activePeerId && oldest) void loadThread(activePeerId, "older", oldest.message_id);
            }}
            onReply={(message) => {
              setReplyingTo(message);
              composerRef.current?.focus();
            }}
            onDetails={(message) => setDetails(message)}
            onRetry={retry}
            failed={failed}
          />

          <Composer
            ref={composerRef}
            disabled={!activePeerId}
            replyingTo={replyingTo}
            onCancelReply={() => setReplyingTo(null)}
            onSend={(payload) => void send(payload)}
          />
        </div>
      </div>

      {details && (
        <MessageDetailsDrawer message={details} onClose={() => setDetails(null)} onAck={(message, next) => void acknowledge(message, next)} mock={mock} />
      )}
      {newOpen && (
        <NewConversationDialog
          onClose={() => setNewOpen(false)}
          onPick={(id) => {
            setNewOpen(false);
            void openThread(id);
          }}
          mock={mock}
          currentAgentId={me.agent_id}
        />
      )}
    </div>
  );
}

/** Kept for callers that link to a DM without an agent id (#41 uses `?to=`). */
export const messagesQueryFor = (agentId: string): string => threadHash(agentId);
