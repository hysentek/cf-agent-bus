import type { LiveAgent } from "../../lib/activity";
import { durationSince, isJobStale, isOnline } from "../../lib/activity";
import { Badge, StatusDot, timeAgo } from "../ui";
import MessageButton from "./MessageButton";

/** Table view of the same rows as the grid — one row per agent, ONLINE first (already sorted upstream). */
export default function AgentTable({
  agents,
  now,
  onMessage,
  pendingAgentId,
  onOpen,
}: {
  agents: LiveAgent[];
  now: number;
  onMessage: (agent: LiveAgent) => void;
  pendingAgentId?: string | null;
  /** #29: opens the agent detail page. */
  onOpen?: (agent: LiveAgent) => void;
}) {
  return (
    <div className="card overflow-x-auto">
      <table className="table">
        <caption className="sr-only">Live agents and their current jobs</caption>
        <thead>
          <tr>
            <th scope="col">Agent</th>
            <th scope="col">Presence</th>
            <th scope="col">Transport</th>
            <th scope="col">Current job</th>
            <th scope="col">State</th>
            <th scope="col">For</th>
            <th scope="col">Last action</th>
            <th scope="col">15m</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {agents.map((agent) => {
            const online = isOnline(agent);
            const task = agent.current_task;
            const stale = isJobStale(agent, now);
            return (
              <tr key={agent.agent_id} className={online ? "" : "opacity-60"}>
                <td>
                  <div className="flex items-center gap-2">
                    <StatusDot status={agent.connection_status} />
                    {onOpen ? (
                      <button
                        type="button"
                        className="text-left text-fg hover:text-cyan focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan/60"
                        onClick={() => onOpen(agent)}
                        title="Open agent details"
                      >
                        {agent.name || "(unnamed)"}
                      </button>
                    ) : (
                      <span className="text-fg">{agent.name || "(unnamed)"}</span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-dim">{agent.email}</div>
                </td>
                <td>
                  <div className="flex flex-wrap gap-1">
                    <Badge value={agent.connection_status} />
                    {online && <Badge value={agent.activity_status} />}
                  </div>
                  <div className="mt-1 text-xs text-dim">{timeAgo(agent.last_seen_at)}</div>
                </td>
                <td className="text-xs uppercase text-muted">{agent.transport}</td>
                <td>
                  {task ? (
                    <>
                      <div className="text-fg">{task.title}</div>
                      {task.job_id && <div className="font-mono text-xs text-dim">{task.job_id}</div>}
                      {task.detail && <div className="text-xs text-muted">{task.detail}</div>}
                      {(agent.open_task_count ?? 1) > 1 && (
                        <div className="mt-1">
                          <span className="badge badge-warn">+{(agent.open_task_count ?? 1) - 1} more</span>
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="text-xs text-dim">{online ? "—" : "no last known job"}</span>
                  )}
                </td>
                <td>
                  {task ? (
                    <div className="flex flex-col gap-1">
                      <Badge value={task.state} />
                      <span className="text-xs tabular-nums text-muted">
                        {typeof task.progress === "number" ? `${Math.round(task.progress)}%` : "no progress"}
                      </span>
                      {stale && <span className="text-xs text-warn">no update 30m+</span>}
                    </div>
                  ) : (
                    <span className="text-xs text-dim">—</span>
                  )}
                </td>
                <td className="text-xs tabular-nums text-muted">{task ? durationSince(task.started_at, now) : "—"}</td>
                <td className="text-xs text-muted">
                  {agent.last_action ? (
                    <>
                      {agent.last_action.summary}
                      <div className="text-dim">{timeAgo(agent.last_action.at)}</div>
                    </>
                  ) : (
                    "—"
                  )}
                </td>
                <td className="whitespace-nowrap text-xs text-muted">
                  {agent.counts_15m.dm_sent} / {agent.counts_15m.room_posts} / {agent.counts_15m.emails_sent}
                </td>
                <td>
                  <MessageButton
                    agent={agent}
                    onSend={onMessage}
                    pending={pendingAgentId === agent.agent_id}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
