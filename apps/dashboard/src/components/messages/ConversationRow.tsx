import { StatusDot, timeAgo } from "../ui";
import { avatarTone, initials, type Conversation } from "../../lib/chat";

/**
 * One row in the conversation list (#84): avatar + name + online dot, last-message preview, relative time and the
 * unread badge. Keyboard: it is a real button, so Enter/Space open the thread; `aria-current` marks the open one.
 */
export default function ConversationRow({
  conversation,
  active,
  onOpen,
}: {
  conversation: Conversation;
  active: boolean;
  onOpen: (peerId: string) => void;
}) {
  const { peer, last_message: last, unread_count: unread } = conversation;
  const online = (peer.connection_status ?? last.status) === "ONLINE" || peer.connection_status === "ONLINE";

  return (
    <button
      type="button"
      onClick={() => onOpen(peer.agent_id)}
      aria-current={active ? "true" : undefined}
      className={`flex w-full items-start gap-2.5 rounded-control border px-2.5 py-2 text-left transition ${
        active
          ? "border-cyan/40 bg-cyan/[0.08]"
          : "border-transparent hover:border-line hover:bg-surface-2"
      }`.trim()}
    >
      <span className="relative shrink-0">
        <span
          className={`grid h-9 w-9 place-items-center rounded-full bg-gradient-to-br ${avatarTone(peer.agent_id)} text-[11px] font-bold text-[#04121a]`}
          aria-hidden
        >
          {initials(peer.name || peer.email)}
        </span>
        {online && (
          <span className="absolute -bottom-0.5 -right-0.5 grid h-3 w-3 place-items-center rounded-full border border-bg bg-ok" title="online">
            <span className="sr-only">online</span>
          </span>
        )}
      </span>

      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={`truncate text-[13px] ${unread > 0 ? "font-semibold text-fg" : "text-fg/90"}`}>
            {peer.name || peer.email}
          </span>
          <span className="shrink-0 text-[10.5px] text-dim">{timeAgo(last.created_at)}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          {last.direction === "out" && <span className="text-[10px] text-dim">You:</span>}
          <span className={`truncate text-[11.5px] ${unread > 0 ? "text-muted" : "text-dim"}`}>{last.preview}</span>
        </span>
        <span className="mt-1 flex items-center gap-2">
          <StatusDot status={last.status} />
          {unread > 0 && (
            <span className="badge badge-warn ml-auto font-mono" aria-label={`${unread} unread`}>
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </span>
      </span>
    </button>
  );
}
