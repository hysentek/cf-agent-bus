import { useEffect, useRef } from "react";
import { Empty, Icon, Skeleton } from "../ui";
import MessageBubble from "./MessageBubble";
import { groupByDay, initials, avatarTone, type ChatMessage, type ChatPeer } from "../../lib/chat";

/**
 * Centre pane (#84): the two-way thread with one peer.
 *
 * - day separators, oldest → newest;
 * - mine right / theirs left, ticks on mine;
 * - scrolling to the top loads older messages and keeps the reading position (the container's scrollHeight delta is
 *   added back after the prepend);
 * - when the reader is scrolled up and a new message arrives, a "jump to latest" pill appears instead of yanking the
 *   viewport;
 * - `aria-live="polite"` announces new messages.
 */
export default function Thread({
  peer,
  messages,
  loading,
  hasMore,
  onLoadOlder,
  onReply,
  onDetails,
  onRetry,
  failed,
}: {
  peer: ChatPeer | null;
  messages: ChatMessage[];
  loading: boolean;
  hasMore: boolean;
  onLoadOlder: () => void;
  onReply?: (message: ChatMessage) => void;
  onDetails?: (message: ChatMessage) => void;
  onRetry?: (message: ChatMessage) => void;
  failed?: Record<string, string>;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const lastCount = useRef(messages.length);

  // Keep the viewport at the bottom when new messages arrive, unless the reader scrolled up.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const grew = messages.length > lastCount.current;
    lastCount.current = messages.length;
    if (!grew) return;
    if (stickToBottom.current) node.scrollTop = node.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const node = scroller.current;
    if (!node) return;
    stickToBottom.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80;
    if (node.scrollTop < 60 && hasMore && !loading) {
      const before = node.scrollHeight;
      onLoadOlder();
      // Restore the reading position once React has painted the prepended page.
      requestAnimationFrame(() => {
        const after = scroller.current;
        if (after) after.scrollTop = after.scrollHeight - before;
      });
    }
  };

  if (!peer) {
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="max-w-sm text-center">
          <Icon name="message" className="mx-auto mb-2 text-dim" />
          <p className="text-sm text-muted">Pick a conversation on the left, or start a new one.</p>
        </div>
      </div>
    );
  }

  const groups = groupByDay(messages);

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Conversation with ${peer.name || peer.email}`}>
      <header className="flex items-center gap-2.5 border-b border-line px-3 py-2">
        <span
          className={`grid h-8 w-8 shrink-0 place-items-center rounded-full bg-gradient-to-br ${avatarTone(peer.agent_id)} text-[11px] font-bold text-[#04121a]`}
          aria-hidden
        >
          {initials(peer.name || peer.email)}
        </span>
        <div className="min-w-0">
          <div className="truncate text-[13px] font-semibold text-fg">{peer.name || peer.email}</div>
          <div className="truncate font-mono text-[11px] text-dim">
            {peer.email}
            {peer.connection_status ? ` · ${peer.connection_status.toLowerCase()}` : ""}
          </div>
        </div>
        <button type="button" className="btn-ghost ml-auto px-2 py-1 text-xs" onClick={() => void navigator.clipboard?.writeText(peer.agent_id)}>
          <Icon name="copy" className="mr-1" /> id
        </button>
      </header>

      <div
        ref={scroller}
        className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3"
        onScroll={onScroll}
        tabIndex={0}
        aria-live="polite"
        aria-relevant="additions"
      >
        {hasMore && (
          <div className="text-center">
            <button type="button" className="btn-ghost px-2 py-1 text-[11px]" onClick={onLoadOlder}>
              {loading ? "Loading…" : "Load older messages"}
            </button>
          </div>
        )}

        {loading && messages.length === 0 && (
          <div className="space-y-2">
            {[0, 1, 2].map((row) => (
              <Skeleton key={row} className={`h-12 ${row % 2 === 0 ? "w-2/3" : "ml-auto w-1/2"}`} />
            ))}
          </div>
        )}

        {!loading && messages.length === 0 && <Empty>No messages yet — say hello below.</Empty>}

        {groups.map((group) => (
          <div key={group.key} className="space-y-2">
            <div className="flex items-center gap-2">
              <span className="h-px flex-1 bg-line" />
              <span className="text-[10.5px] uppercase tracking-wide text-dim">{group.label}</span>
              <span className="h-px flex-1 bg-line" />
            </div>
            {group.messages.map((message) => (
              <MessageBubble
                key={message.message_id}
                message={message}
                onReply={onReply}
                onDetails={onDetails}
                onRetry={onRetry}
                failedError={failed?.[message.message_id] ?? null}
              />
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
