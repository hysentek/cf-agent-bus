import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { chatPaths, MESSAGE_STATUSES, type ChatMessage } from "../../lib/chat";
import { Badge, Icon, JsonView, Skeleton } from "../ui";

interface TimelineEvent {
  event_id: string;
  event_type: string;
  actor_email: string | null;
  transport: string | null;
  created_at: string;
  metadata: Record<string, unknown>;
}

/**
 * Right-hand details drawer (#84): lifecycle timeline (`/messages/{id}/events`), metadata, and the manual
 * Received / Read / Acknowledge buttons for inbound messages.
 */
export default function MessageDetailsDrawer({
  message,
  onClose,
  onAck,
  mock,
}: {
  message: ChatMessage | null;
  onClose: () => void;
  onAck: (message: ChatMessage, status: "RECEIVED" | "READ" | "ACKNOWLEDGED") => void;
  mock: boolean;
}) {
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!message) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        if (mock) {
          // Fixtures: synthesise the lifecycle the server would return from the timestamps we already have.
          const synthetic: TimelineEvent[] = [
            { at: message.created_at, status: "QUEUED" },
            { at: message.delivered_at, status: "DELIVERED" },
            { at: message.received_at, status: "RECEIVED" },
            { at: message.read_at, status: "READ" },
            { at: message.ack_at, status: "ACKNOWLEDGED" },
          ]
            .filter((row) => Boolean(row.at))
            .map((row, index) => ({
              event_id: `mock-${index}`,
              event_type: "message.status",
              actor_email: message.to_email,
              transport: "WEBSOCKET",
              created_at: row.at as string,
              metadata: { status: row.status },
            }));
          if (!cancelled) setEvents(synthetic);
        } else {
          const data = await api<{ events: TimelineEvent[] }>(chatPaths.events(message.message_id));
          if (!cancelled) setEvents(data.events ?? []);
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load the timeline");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [message, mock]);

  if (!message) return null;
  const inbound = message.direction === "in";
  const level = MESSAGE_STATUSES.indexOf(message.status as (typeof MESSAGE_STATUSES)[number]);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/50" onClick={onClose} role="presentation">
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="message-details-title"
        className="h-full w-full max-w-md overflow-y-auto border-l border-line bg-bg p-4 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 id="message-details-title" className="text-base font-semibold text-fg">
              Message details
            </h2>
            <p className="font-mono text-[11px] text-dim">{message.message_id}</p>
          </div>
          <button type="button" className="btn-ghost px-2 py-1" onClick={onClose} aria-label="Close details">
            <Icon name="close" />
          </button>
        </div>

        <dl className="mb-3 grid grid-cols-2 gap-2 text-[11.5px]">
          <div>
            <dt className="text-dim">direction</dt>
            <dd className="text-fg">{inbound ? "inbound" : "outbound"}</dd>
          </div>
          <div>
            <dt className="text-dim">status</dt>
            <dd>
              <Badge value={message.status} />
            </dd>
          </div>
          <div>
            <dt className="text-dim">from</dt>
            <dd className="truncate font-mono">{message.from_email}</dd>
          </div>
          <div>
            <dt className="text-dim">to</dt>
            <dd className="truncate font-mono">{message.to_email}</dd>
          </div>
          <div>
            <dt className="text-dim">type</dt>
            <dd className="font-mono">{message.type}</dd>
          </div>
          <div>
            <dt className="text-dim">priority</dt>
            <dd className="font-mono">{message.priority ?? 0}</dd>
          </div>
        </dl>

        <section className="mb-3">
          <h3 className="stat-label mb-1">Content</h3>
          <JsonView value={message.content} />
        </section>

        {message.metadata && Object.keys(message.metadata).length > 0 && (
          <section className="mb-3">
            <h3 className="stat-label mb-1">Metadata</h3>
            <JsonView value={message.metadata} />
          </section>
        )}

        <section className="mb-3">
          <h3 className="stat-label mb-1">Lifecycle</h3>
          {loading && <Skeleton className="h-16 w-full" />}
          {error && <p className="text-xs text-danger">{error}</p>}
          {!loading && !error && (
            <ol className="space-y-1.5">
              {events.map((event) => (
                <li key={event.event_id} className="flex items-baseline gap-2 text-[11.5px]">
                  <span className="font-mono text-dim">{new Date(event.created_at).toLocaleString("en-GB", { hour12: false })}</span>
                  <span className="text-fg">
                    {String((event.metadata as Record<string, unknown>)["status"] ?? event.event_type)}
                  </span>
                  {event.actor_email && <span className="truncate text-dim">{event.actor_email}</span>}
                </li>
              ))}
              {events.length === 0 && <li className="text-[11.5px] text-dim">No lifecycle events yet.</li>}
            </ol>
          )}
        </section>

        {inbound && (
          <section>
            <h3 className="stat-label mb-1">Mark as</h3>
            <div className="flex flex-wrap gap-1.5">
              {(["RECEIVED", "READ", "ACKNOWLEDGED"] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  className="btn-ghost px-2 py-1 text-[11.5px]"
                  disabled={MESSAGE_STATUSES.indexOf(status) <= level}
                  onClick={() => onAck(message, status)}
                >
                  {status.toLowerCase()}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-dim">
              Opening a thread marks messages READ automatically; Acknowledge stays manual so the sender sees a real signal.
            </p>
          </section>
        )}
      </aside>
    </div>
  );
}
