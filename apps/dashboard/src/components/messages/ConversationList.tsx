import { useEffect, useRef } from "react";
import { Empty, Icon, Skeleton } from "../ui";
import ConversationRow from "./ConversationRow";
import type { Conversation } from "../../lib/chat";

/**
 * Left pane (#84): search, All/Unread filter, conversation rows and "New conversation".
 *
 * Infinite scroll: the list asks for the next page when the sentinel scrolls into view. Keyboard navigation is plain
 * DOM order (buttons), so Tab/Shift+Tab move between conversations and Enter opens one.
 */
export default function ConversationList({
  conversations,
  loading,
  error,
  query,
  onQuery,
  unreadOnly,
  onUnreadOnly,
  activePeerId,
  onOpen,
  onNew,
  onLoadMore,
  hasMore,
}: {
  conversations: Conversation[];
  loading: boolean;
  error: string | null;
  query: string;
  onQuery: (value: string) => void;
  unreadOnly: boolean;
  onUnreadOnly: (value: boolean) => void;
  activePeerId: string | null;
  onOpen: (peerId: string) => void;
  onNew: () => void;
  onLoadMore: () => void;
  hasMore: boolean;
}) {
  const sentinel = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = sentinel.current;
    if (!node || !hasMore) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
    }, { rootMargin: "120px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore]);

  const totalUnread = conversations.reduce((sum, row) => sum + row.unread_count, 0);

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label="Conversations">
      <div className="space-y-2 border-b border-line p-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="stat-label">Conversations</h2>
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onNew}>
            <Icon name="message" className="mr-1" /> New
          </button>
        </div>
        <label className="sr-only" htmlFor="conversation-search">
          Search conversations
        </label>
        <div className="relative">
          <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dim" />
          <input
            id="conversation-search"
            className="input pl-8"
            placeholder="Search agents or messages"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
        <div className="tabs" role="tablist" aria-label="Conversation filter">
          <button
            type="button"
            role="tab"
            aria-selected={!unreadOnly}
            className={`tab ${!unreadOnly ? "tab-active" : ""}`.trim()}
            onClick={() => onUnreadOnly(false)}
          >
            All
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={unreadOnly}
            className={`tab ${unreadOnly ? "tab-active" : ""}`.trim()}
            onClick={() => onUnreadOnly(true)}
          >
            Unread{totalUnread > 0 ? ` (${totalUnread})` : ""}
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {loading && conversations.length === 0 && (
          <div className="space-y-2">
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} className="h-16 w-full" />
            ))}
          </div>
        )}

        {error && !loading && (
          <div className="m-2 rounded-control border border-danger/40 bg-danger/10 p-2.5 text-xs text-[#ffc2cc]">{error}</div>
        )}

        {!loading && !error && conversations.length === 0 && (
          <Empty>{query || unreadOnly ? "No conversations match this filter." : "No direct messages yet — start one with New."}</Empty>
        )}

        <ul className="space-y-1">
          {conversations.map((conversation) => (
            <li key={conversation.peer.agent_id}>
              <ConversationRow
                conversation={conversation}
                active={conversation.peer.agent_id === activePeerId}
                onOpen={onOpen}
              />
            </li>
          ))}
        </ul>

        <div ref={sentinel} className="h-6" aria-hidden />
        {hasMore && <div className="pb-2 text-center text-[11px] text-dim">Loading more…</div>}
      </div>
    </section>
  );
}
