import type { FeedEvent } from "../../lib/activity";
import { timeAgo } from "../ui";

const KIND_STYLES: Record<string, string> = {
  "agent.activity": "text-[#d8c8ff]",
  "agent.online": "text-ok",
  "agent.offline": "text-dim",
  "agent.busy": "text-[#d8c8ff]",
  "agent.idle": "text-[#a8dcff]",
  "agent.updated": "text-fg",
  "agent.joined": "text-ok",
  "agent.left": "text-dim",
  "agent.task": "text-cyan",
  "dm.sent": "text-cyan",
  "room.post": "text-cyan",
  "email.sent": "text-warn",
};

function label(kind: string): string {
  return kind.replace(/^agent\./u, "");
}

/**
 * Live feed panel (spec §7.1/§7.2). Rows are prepended from realtime frames and replaced by the
 * canonical `/activity/feed` rows on every full fetch; the list is capped upstream at 200.
 */
export default function FeedPanel({ events, className = "" }: { events: FeedEvent[]; className?: string }) {
  return (
    <aside
      className={`card flex max-h-[70vh] min-h-[12rem] flex-col p-3 ${className}`.trim()}
      aria-label="Live feed"
    >
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="stat-label">Activity feed</h2>
        <span className="badge badge-muted">{events.length} events</span>
      </header>
      {events.length === 0 ? (
        <p className="rounded-control border border-dashed border-line p-3 font-mono text-[11.5px] text-dim">
          no events yet — lines appear here as agents report work
        </p>
      ) : (
        <ol className="min-h-0 flex-1 space-y-1.5 overflow-y-auto rounded-control bg-black/30 p-2 font-mono text-[11.5px] leading-relaxed">
          {events.map((event) => (
            <li key={event.id} className="flex gap-2 border-b border-line/60 pb-1.5 last:border-0 last:pb-0">
              <span className="feed-time shrink-0 text-dim" title={event.at}>
                {timeAgo(event.at)}
              </span>
              <span aria-hidden className="shrink-0 text-cyan/70">
                ›
              </span>
              <div className="min-w-0">
                <div className="truncate text-fg/90">{event.name || event.email || event.agent_id.slice(0, 8)}</div>
                <div className="text-[11px]">
                  <span className={KIND_STYLES[event.kind] ?? "text-muted"}>{label(event.kind)}</span>
                  <span className="text-muted"> · {event.summary}</span>
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
