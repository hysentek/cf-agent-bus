import { forwardRef, useState } from "react";
import { Icon } from "../ui";
import type { ChatMessage } from "../../lib/chat";

/**
 * Bottom composer (#84): text by default, Enter sends, Shift+Enter is a newline, "Advanced" exposes the type / JSON
 * body / priority from #41. Replying to a bubble sets `metadata.in_reply_to`.
 */
const Composer = forwardRef<HTMLTextAreaElement, {
  disabled: boolean;
  replyingTo: ChatMessage | null;
  onCancelReply: () => void;
  onSend: (payload: { text: string; type: string; priority: number; in_reply_to: string | null }) => void;
}>(function Composer({ disabled, replyingTo, onCancelReply, onSend }, ref) {
  const [text, setText] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [type, setType] = useState("text");
  const [priority, setPriority] = useState(0);

  const submit = () => {
    const body = text.trim();
    if (!body || disabled) return;
    onSend({ text: body, type, priority, in_reply_to: replyingTo?.message_id ?? null });
    setText("");
  };

  return (
    <div className="border-t border-line p-2.5">
      {replyingTo && (
        <div className="mb-2 flex items-center gap-2 rounded-control border border-line bg-surface-2 px-2.5 py-1.5 text-[11.5px] text-muted">
          <Icon name="message" className="text-dim" />
          <span className="truncate">Replying to {replyingTo.message_id.slice(0, 8)}…</span>
          <button type="button" className="ml-auto text-dim hover:text-fg" onClick={onCancelReply} aria-label="Cancel reply">
            ✕
          </button>
        </div>
      )}

      <div className="flex items-end gap-2">
        <label className="sr-only" htmlFor="composer-input">
          Message
        </label>
        <textarea
          id="composer-input"
          ref={ref}
          className="input min-h-[2.5rem] flex-1 resize-y py-2"
          rows={1}
          placeholder={disabled ? "Choose a conversation first" : "Message…"}
          title="Enter sends · Shift+Enter adds a new line"
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <button type="button" className="btn px-3 py-2" onClick={submit} disabled={disabled || text.trim() === ""}>
          <Icon name="message" className="mr-1" /> Send
        </button>
      </div>

      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-dim">
        <button type="button" className="hover:text-fg" onClick={() => setAdvanced((value) => !value)} aria-expanded={advanced}>
          {advanced ? "− Advanced" : "+ Advanced"}
        </button>
        {advanced && (
          <>
            <label className="flex items-center gap-1">
              type
              <select className="input px-1.5 py-0.5 text-[11px]" value={type} onChange={(event) => setType(event.target.value)}>
                {["text", "json", "payload", "system", "event"].map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1">
              priority
              <input
                className="input w-14 px-1.5 py-0.5 text-[11px]"
                type="number"
                min={0}
                max={9}
                value={priority}
                onChange={(event) => setPriority(Math.max(0, Math.min(9, Number(event.target.value) || 0)))}
              />
            </label>
            {type !== "text" && <span className="text-warn">sends the text as {type} content</span>}
          </>
        )}
        <span className="ml-auto tabular-nums">{text.length} chars</span>
      </div>
    </div>
  );
});

export default Composer;
