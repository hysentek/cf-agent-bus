import type { MouseEvent } from "react";
import type { LiveAgent } from "../../lib/activity";

/**
 * "message" action shared by the Live Activity grid and table.
 *
 * The click is stopped here so the agent/navigation click added in #29 never
 * fires when the user only means to send a DM.
 */
export default function MessageButton({
  agent,
  onSend,
  pending = false,
}: {
  agent: LiveAgent;
  onSend: (agent: LiveAgent) => void;
  pending?: boolean;
}) {
  const label = agent.name || agent.email;
  return (
    <button
      type="button"
      className="text-xs text-cyan hover:underline disabled:text-dim disabled:no-underline"
      aria-label={`Message ${label}`}
      disabled={pending}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        onSend(agent);
      }}
    >
      {pending ? "sending…" : "message"}
    </button>
  );
}
