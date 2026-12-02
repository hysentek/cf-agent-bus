import { useState } from "react";
import { Icon, JsonView } from "../ui";
import { bubbleText, isStructured, TICK_LABEL, tickLevel, type ChatMessage } from "../../lib/chat";

/**
 * One bubble in a thread (#84).
 *
 * Mine sit on the right with lifecycle ticks (queued → delivered → received → read → acknowledged, tooltip says which);
 * theirs sit on the left. Structured payloads are collapsed with a copy button, and both sides expose "Reply" and
 * "Details" (the details drawer shows the lifecycle timeline and lets an admin ack manually).
 */
export default function MessageBubble({
  message,
  onReply,
  onDetails,
  onRetry,
  failedError,
  flash,
}: {
  message: ChatMessage;
  onReply?: (message: ChatMessage) => void;
  onDetails?: (message: ChatMessage) => void;
  onRetry?: (message: ChatMessage) => void;
  failedError?: string | null;
  flash?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const mine = message.direction === "out";
  const structured = isStructured(message);
  const text = bubbleText(message);
  const level = tickLevel(message.status);
  const statusText = TICK_LABEL[level] ?? message.status;
  const time = new Date(message.created_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const at = new Date(message.created_at).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <div className={`flex ${mine ? "justify-end" : "justify-start"}`}>
      <div className={`group max-w-[min(46rem,86%)] ${mine ? "items-end text-right" : "items-start"}`}>
        <div
          className={`rounded-card border px-3 py-2 text-left text-[13px] leading-relaxed ${
            mine
              ? message.status === "QUEUED"
                ? "border-line-strong/60 bg-surface-2 text-fg/90"
                : "border-cyan/25 bg-cyan/[0.07] text-fg"
              : "border-line bg-surface text-fg/90"
          }`.trim()}
        >
          {message.type !== "text" && (
            <div className="mb-1 flex items-center gap-1.5">
              <span className="badge badge-muted font-mono">{message.type}</span>
              {(message.priority ?? 0) > 0 && <span className="badge badge-warn font-mono">priority {message.priority}</span>}
            </div>
          )}

          {structured ? (
            <div>
              <button
                type="button"
                className="flex items-center gap-1.5 text-xs text-cyan hover:underline"
                onClick={() => setOpen((value) => !value)}
                aria-expanded={open}
              >
                <Icon name={open ? "chevronLeft" : "chevronRight"} />
                {open ? "Hide JSON" : "Show JSON"}
              </button>
              {text && <p className="mt-1 whitespace-pre-wrap break-words">{text}</p>}
              {open && (
                <div className="mt-2">
                  <JsonView value={message.content} />
                  <button
                    type="button"
                    className="btn-ghost mt-1 px-2 py-0.5 text-[11px]"
                    onClick={() => void navigator.clipboard?.writeText(JSON.stringify(message.content, null, 2))}
                  >
                    <Icon name="copy" className="mr-1" /> Copy JSON
                  </button>
                </div>
              )}
            </div>
          ) : (
            <p className="whitespace-pre-wrap break-words">{text}</p>
          )}

          {message.metadata && Object.keys(message.metadata).length > 0 && !structured && (
            <p className="mt-1 text-[10.5px] text-dim">
              {typeof message.metadata["in_reply_to"] === "string" ? "reply" : "metadata"} · {Object.keys(message.metadata).length} key(s)
            </p>
          )}
        </div>

        <div className={`mt-1 flex items-center gap-2 text-[10.5px] text-dim ${mine ? "justify-end" : "justify-start"}`}>
          <time dateTime={message.created_at} title={at}>
            {time}
          </time>
          {mine && (
            <span title={statusText} aria-label={statusText} className={level >= 3 ? "text-cyan" : undefined}>
              {level >= 4 ? "✓✓" : level >= 1 ? "✓✓" : "✓"}
              <span className="sr-only">{message.status}</span>
            </span>
          )}
          {!mine && <span className="font-mono">{message.status.toLowerCase()}</span>}
          {onReply && (
            <button type="button" className="hover:text-fg focus-visible:text-fg" onClick={() => onReply(message)}>
              Reply
            </button>
          )}
          {onDetails && (
            <button type="button" className="hover:text-fg focus-visible:text-fg" onClick={() => onDetails(message)}>
              Details
            </button>
          )}
          {message.status === "QUEUED" && mine && <span className="text-warn">queued</span>}
          {flash && <span className="text-ok">{flash}</span>}
          {failedError && (
            <span className="text-danger">
              failed · {failedError}
              {onRetry && (
                <button type="button" className="ml-1 text-cyan hover:underline" onClick={() => onRetry(message)}>
                  Retry
                </button>
              )}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
