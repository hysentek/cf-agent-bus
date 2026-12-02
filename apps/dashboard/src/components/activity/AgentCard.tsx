import type { LiveAgent } from "../../lib/activity";
import { durationSince, isJobStale, isOnline } from "../../lib/activity";
import { Badge, StatusDot, timeAgo } from "../ui";
import JobProgress from "./JobProgress";
import MessageButton from "./MessageButton";

function Counts({ agent }: { agent: LiveAgent }) {
  const { dm_sent: dm, room_posts: room, emails_sent: mail } = agent.counts_15m;
  return (
    <div className="font-mono text-[11px] text-muted">
      <span className="text-dim">15m:</span> {dm} DM · {room} room · {mail} mail
    </div>
  );
}

/**
 * One agent as a card. Presentational; the click-through detail page arrives with #29,
 * and the message action already stops its click so it cannot trigger that navigation.
 */
export default function AgentCard({
  agent,
  now,
  onMessage,
  messagePending = false,
  onOpen,
}: {
  agent: LiveAgent;
  now: number;
  onMessage: (agent: LiveAgent) => void;
  messagePending?: boolean;
  /** #29: opens the agent detail page. The MessageButton stops its own click, so the two never collide. */
  onOpen?: (agent: LiveAgent) => void;
}) {
  const online = isOnline(agent);
  const task = agent.current_task;
  const blocked = task?.state === "BLOCKED";
  const stale = isJobStale(agent, now);
  const jobLabel = online ? "Job" : "Last known job";

  return (
    <article
      aria-label={`${agent.name || agent.email}, ${agent.connection_status} ${online ? agent.activity_status : ""}`.trim()}
      className={[
        "card flex h-full flex-col gap-3 p-4",
        blocked ? "card-danger" : online ? "border-line-strong" : "",
        online ? "" : "opacity-70",
      ]
        .join(" ")
        .trim()}
    >
      <header className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <StatusDot status={agent.connection_status} />
            {onOpen ? (
              <button
                type="button"
                className="truncate text-left font-display text-[15px] font-semibold text-fg hover:text-cyan focus:outline-none focus-visible:ring-2 focus-visible:ring-cyan/60"
                onClick={() => onOpen(agent)}
                title="Open agent details"
              >
                {agent.name || "(unnamed)"}
              </button>
            ) : (
              <h3 className="truncate font-display text-[15px] font-semibold text-fg">{agent.name || "(unnamed)"}</h3>
            )}
            {online && <Badge value={agent.activity_status} />}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11.5px] text-dim">{agent.email}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-dim">
            <span className="font-mono uppercase">{agent.transport}</span>
            <span aria-hidden>·</span>
            <span>{online ? `seen ${timeAgo(agent.last_seen_at)}` : `offline ${timeAgo(agent.last_seen_at)}`}</span>
            {agent.is_stale && online && <span className="text-warn">· stale presence</span>}
            {/* #54: online but `task_updated_at` is still null => never reported a task at all. */}
            {online && !agent.current_task && !agent.task_updated_at && (
              <span className="badge badge-warn" title="Agent is ONLINE but has never sent current_task">
                never reported
              </span>
            )}
          </div>
        </div>
        {blocked && <Badge value="BLOCKED" />}
      </header>

      {task ? (
        <div className="space-y-2 rounded-control border border-line bg-black/25 p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="stat-label">{jobLabel}</div>
            {(agent.open_task_count ?? 1) > 1 && (
              <span className="badge badge-warn" title="Concurrent workspaces">
                +{(agent.open_task_count ?? 1) - 1} more
              </span>
            )}
          </div>
          <div className="text-sm font-medium text-fg">{task.title}</div>
          {task.job_id && <div className="font-mono text-[11.5px] text-dim">{task.job_id}</div>}
          {task.detail && <p className="text-xs text-muted">{task.detail}</p>}
          <JobProgress task={task} />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-dim">
            <span>for {durationSince(task.started_at, now)}</span>
            {stale && <span className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-warn">no update 30m+</span>}
          </div>
        </div>
      ) : (
        <div className="rounded-control border border-dashed border-line p-3 font-mono text-[11px] text-dim">
          no job reported
        </div>
      )}

      <div className="mt-auto flex items-end justify-between gap-2">
        <div className="min-w-0 space-y-1">
          {agent.last_action ? (
            <div className="text-xs text-muted">
              <span className="text-dim">Last:</span> {agent.last_action.summary}
              <span className="text-dim"> · {timeAgo(agent.last_action.at)}</span>
            </div>
          ) : (
            <div className="font-mono text-[11px] text-dim">no recent action</div>
          )}
          <Counts agent={agent} />
        </div>
        <MessageButton agent={agent} onSend={onMessage} pending={messagePending} />
      </div>
    </article>
  );
}
