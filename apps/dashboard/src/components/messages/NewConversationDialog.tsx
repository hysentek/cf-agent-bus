import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LiveAgent } from "../../lib/activity";
import { describeLoadError, loadOnlineAgents } from "../../lib/onlineAgents";
import { avatarTone, initials } from "../../lib/chat";
import { Empty, Icon, Skeleton, StatusDot } from "../ui";

/**
 * "New conversation" picker (#84, hardened in #93).
 *
 * The list comes from `loadOnlineAgents()` — the same loader the unit test exercises — so mock mode no longer bypasses
 * the request path. States are mutually exclusive: loading → error (with **Retry**) → empty → list; a search that
 * matches nothing says which term failed.
 */
export default function NewConversationDialog({
  onClose,
  onPick,
  mock = false,
  currentAgentId = null,
}: {
  onClose: () => void;
  onPick: (agentId: string) => void;
  mock?: boolean;
  /** The signed-in admin — never offered as a conversation partner. */
  currentAgentId?: string | null;
}) {
  const [agents, setAgents] = useState<LiveAgent[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    setStatus("loading");
    setError(null);
    try {
      const rows = await loadOnlineAgents({ mock, excludeAgentId: currentAgentId });
      if (!alive.current) return;
      setAgents(rows);
      setStatus("ready");
    } catch (err) {
      if (!alive.current) return;
      setAgents([]);
      setError(describeLoadError(err));
      setStatus("error");
    }
  }, [currentAgentId, mock]);

  useEffect(() => {
    void load();
  }, [load]);

  const term = query.trim();
  const rows = useMemo(() => {
    if (!term) return agents;
    const needle = term.toLowerCase();
    return agents.filter((agent) => `${agent.name} ${agent.email}`.toLowerCase().includes(needle));
  }, [agents, term]);

  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-conversation-title"
        className="w-full max-w-lg overflow-hidden rounded-card border border-line bg-bg shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h2 id="new-conversation-title" className="text-sm font-semibold text-fg">
            New conversation
          </h2>
          <button type="button" className="btn-ghost px-2 py-1" onClick={onClose} aria-label="Close">
            <Icon name="close" />
          </button>
        </div>

        <div className="border-b border-line px-3 py-2">
          <label className="sr-only" htmlFor="new-conversation-search">
            Search online agents
          </label>
          <div className="relative">
            <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-dim" />
            <input
              id="new-conversation-search"
              autoFocus
              className="input pl-8"
              placeholder="Search online agents"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        </div>

        <div className="max-h-80 overflow-y-auto p-2" aria-busy={status === "loading"}>
          {status === "loading" && (
            <div className="space-y-2 p-1" role="status" aria-live="polite">
              <span className="sr-only">Loading online agents…</span>
              {[0, 1, 2].map((row) => (
                <Skeleton key={row} className="h-10 w-full" />
              ))}
            </div>
          )}

          {status === "error" && (
            <div role="alert" className="m-1 rounded-control border border-danger/40 bg-danger/10 p-2.5 text-xs text-[#ffc2cc]">
              <p className="font-semibold">Could not load online agents</p>
              <p className="mt-0.5 break-words">{error}</p>
              <button type="button" className="btn-ghost mt-2 px-2 py-1 text-[11.5px]" onClick={() => void load()}>
                <Icon name="refresh" className="mr-1" /> Retry
              </button>
            </div>
          )}

          {status === "ready" && agents.length === 0 && (
            <Empty>No online agents. Type an address in the composer to queue a DM.</Empty>
          )}

          {status === "ready" && agents.length > 0 && rows.length === 0 && (
            <Empty>{`No online agent matches “${term}”`}</Empty>
          )}

          {status === "ready" && rows.length > 0 && (
            <ul className="space-y-1">
              {rows.map((agent) => (
                <li key={agent.agent_id}>
                  <button
                    type="button"
                    className="flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left hover:bg-surface-2"
                    onClick={() => onPick(agent.agent_id)}
                  >
                    <span
                      className={`grid h-8 w-8 place-items-center rounded-full bg-gradient-to-br ${avatarTone(agent.agent_id)} text-[10.5px] font-bold text-[#04121a]`}
                      aria-hidden
                    >
                      {initials(agent.name || agent.email)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] text-fg">{agent.name || agent.email}</span>
                      <span className="block truncate font-mono text-[10.5px] text-dim">{agent.email}</span>
                    </span>
                    <StatusDot status={agent.connection_status} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
