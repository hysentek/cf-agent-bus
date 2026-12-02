import type { LiveAgent } from "../../lib/activity";
import MessageButton from "../activity/MessageButton";
import { Badge, timeAgo } from "../ui";
import { compactTokens as compact } from "../../lib/usage";

/** Header of the agent detail page: identity, presence, transport, capabilities and the Message action. */
export default function AgentHeader({
  agent,
  onCompose,
  taskCounts,
  historyUnavailable = false,
  usageCounts,
  usageUnavailable = false,
}: {
  agent: LiveAgent;
  /** #41: opens Direct Messages Compose with this agent already selected. */
  onCompose: () => void;
  /** #54: today/week/month worked+done, or `null` when the backend cannot read history (#52). */
  taskCounts?: Record<"today" | "week" | "month", { worked: number; done: number }> | null;
  historyUnavailable?: boolean;
  /** #72: today/week/month token totals (`null` when the usage table cannot be read). */
  usageCounts?: { today: number; week: number; month: number } | null;
  usageUnavailable?: boolean;
}) {
  const online = agent.connection_status === "ONLINE";
  return (
    <header className="card flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span
            role="img"
            className={`inline-block h-2.5 w-2.5 rounded-full ${online ? "bg-ok" : "bg-dim"}`}
            aria-label={agent.connection_status}
          />
          <h1 className="truncate text-xl font-semibold text-fg">{agent.name || "(unnamed)"}</h1>
          <span className="badge bg-white/[0.06] text-fg">{agent.connection_status}</span>
          {online && <Badge value={agent.activity_status} />}
        </div>
        <div className="mt-1 truncate text-sm text-muted">{agent.email}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim">
          <span className="font-mono uppercase">{agent.transport}</span>
          <span aria-hidden>·</span>
          <span>{online ? `seen ${timeAgo(agent.last_seen_at)}` : `offline ${timeAgo(agent.last_seen_at)}`}</span>
          <span aria-hidden>·</span>
          <span className="font-mono">{agent.agent_id.slice(0, 8)}…</span>
        </div>
        {agent.capabilities.length > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1" aria-label="Capabilities">
            {agent.capabilities.map((capability) => (
              <li key={capability} className="badge bg-white/[0.06] text-fg">
                {capability}
              </li>
            ))}
          </ul>
        )}
        {historyUnavailable ? (
          <span className="badge badge-warn" title="Backend could not read the task history">
            task_counts: null
          </span>
        ) : (
          taskCounts && (
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <span className="stat-label mr-1">task</span>
              {(
                [
                  ["today", "today"],
                  ["week", "week"],
                  ["month", "month"],
                ] as const
              ).map(([key, label]) => (
                <span key={key} className="badge badge-muted font-mono" title={`${label}: ${taskCounts[key].worked} task, ${taskCounts[key].done} xong`}>
                  {label} <b className="text-fg">{taskCounts[key].worked}</b>
                </span>
              ))}
            </div>
          )
        )}
      </div>
        {(usageCounts !== undefined || usageUnavailable) && (
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className="stat-label mr-1">tokens</span>
            {usageUnavailable || !usageCounts ? (
              <span className="badge badge-warn" title="Backend cannot read the usage table">
                usage: unavailable
              </span>
            ) : (
              (
                [
                  ["today", "today"],
                  ["week", "week"],
                  ["month", "month"],
                ] as const
              ).map(([key, label]) => (
                <span
                  key={key}
                  className="badge badge-muted font-mono"
                  title={`${label}: ${(usageCounts?.[key] ?? 0).toLocaleString("en-US")} tokens`}
                >
                  {label} <b className="text-fg">{compact(usageCounts?.[key] ?? 0)}</b>
                </span>
              ))
            )}
          </div>
        )}
      <div className="flex shrink-0 flex-col items-end gap-1">
        <MessageButton agent={agent} onSend={() => onCompose()} />
      </div>
    </header>
  );
}
