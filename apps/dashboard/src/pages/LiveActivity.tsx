import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiPaths } from "../lib/api";
import {
  agentMatches,
  capabilityOptions,
  frameAgentSnapshot,
  frameToFeedEvent,
  isOnline,
  mergeAgentSnapshot,
  prependFeed,
  recomputeSummary,
  sortAgents,
  type ActivityLiveResult,
  type FeedEvent,
  type LiveAgent,
  type StatusFilter,
} from "../lib/activity";
import { AGENT_EVENT_RE, frameAgentId, useBusFrames } from "../lib/busEvents";
import { MOCK_ACTIVITY, mockEnabled } from "../lib/mockActivity";
import type { RealtimeStatus } from "../lib/realtime";
import { Empty, ErrorNote, Icon, PageHeader, Skeleton, Tabs, timeAgo } from "../components/ui";
import SummaryTiles from "../components/activity/SummaryTiles";
import { mockUsageSummary } from "../lib/mockUsage";
import AgentCard from "../components/activity/AgentCard";
import AgentTable from "../components/activity/AgentTable";
import FeedPanel from "../components/activity/FeedPanel";

type ViewMode = "grid" | "table";

const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "", label: "all" },
  { value: "ONLINE", label: "online" },
  { value: "OFFLINE", label: "offline" },
  { value: "BUSY", label: "busy" },
  { value: "IDLE", label: "idle" },
];

export default function LiveActivity({
  me,
  tick,
  status = "offline",
  onOpenAgent,
  onCompose,
}: {
  me: User;
  tick: number;
  status?: RealtimeStatus;
  /** #29: open the agent detail page from a card or table row. */
  onOpenAgent?: (agentId: string) => void;
  /** #41: open Direct Messages Compose pre-filled for this agent. */
  onCompose?: (agentId: string) => void;
}) {
  const [data, setData] = useState<ActivityLiveResult | null>(null);
  const [feed, setFeed] = useState<FeedEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("");
  const [capability, setCapability] = useState("");
  const [view, setView] = useState<ViewMode>("grid");
  const [offlineOpen, setOfflineOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const mock = useMemo(() => mockEnabled(), []);
  const firstLoad = useRef(true);
  const handleMessage = useCallback(
    (agent: LiveAgent) => {
      onCompose?.(agent.agent_id);
    },
    [onCompose],
  );

  // 250 ms debounce for the free-text filter (spec §7.2).
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 250);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Time labels ("12s ago", "for 4m") refresh on their own, without touching the API.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(timer);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (mock) {
        setData(MOCK_ACTIVITY);
        setFeed([]);
      } else {
        const params = new URLSearchParams();
        if (debouncedQuery.trim()) params.set("q", debouncedQuery.trim());
        if (statusFilter) params.set("status", statusFilter);
        if (capability) params.set("capability", capability);
        params.set("limit", "100");
        const [live, stream] = await Promise.all([
          api<ActivityLiveResult>(apiPaths.activityLive(`?${params.toString()}`)),
          api<{ events: FeedEvent[] }>(apiPaths.activityFeed("?limit=50")).catch(() => ({ events: [] as FeedEvent[] })),
        ]);
        setData(live);
        setFeed(stream.events ?? []);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load live activity");
    } finally {
      setLoading(false);
      firstLoad.current = false;
    }
  }, [capability, debouncedQuery, mock, statusFilter]);

  useEffect(() => {
    void load();
  }, [load, tick]);

  // Full refetch every 60 s so the page never drifts far from reality (#5 turns this into patches).
  useEffect(() => {
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  // Realtime: patch rows in place by agent_id and prepend the feed — never refetch per event (spec §7.2).
  useBusFrames((frame) => {
    const name = frame["event"];
    if (typeof name !== "string" || !AGENT_EVENT_RE.test(name)) return;
    const agentId = frameAgentId(frame);
    const snapshot = frameAgentSnapshot(frame);
    if (!agentId) return;
    // `agent.usage` carries a coalesced delta for one agent (#70/#71): apply it to the org-wide tile in place.
    if (name === "agent.usage") {
      const delta = frame["delta"];
      const added = delta && typeof delta === "object" ? Number((delta as Record<string, unknown>)["total_tokens"] ?? 0) : 0;
      if (Number.isFinite(added) && added > 0) {
        setData((previous) => {
          if (!previous) return previous;
          const tokens = previous.summary.tokens;
          if (!tokens) return previous;
          return {
            ...previous,
            summary: {
              ...previous.summary,
              tokens: {
                today: tokens.today + added,
                week: tokens.week + added,
                month: tokens.month + added,
                all_time: tokens.all_time + added,
              },
            },
          };
        });
      }
      return;
    }
    setData((previous) => {
      if (!previous) return previous;
      const next = previous.agents.map((agent) =>
        agent.agent_id === agentId
          ? mergeAgentSnapshot(agent, snapshot ?? { agent_id: agentId, connection_status: name === "agent.offline" ? "OFFLINE" : undefined })
          : agent,
      );
      return { summary: recomputeSummary(next), agents: next };
    });
    setFeed((previous) => {
      const derived = frameToFeedEvent(frame, data?.agents ?? []);
      return derived ? prependFeed(previous, [derived]) : previous;
    });
  });

  // A transport reconnect means we may have missed frames: refetch once when it comes back.
  const previousStatus = useRef<RealtimeStatus>(status);
  useEffect(() => {
    const was = previousStatus.current;
    previousStatus.current = status;
    if (was !== status && (status === "online" || status === "polling")) void load();
  }, [load, status]);

  const agents = useMemo(() => {
    const rows = data?.agents ?? [];
    return sortAgents(rows.filter((agent) => agentMatches(agent, { q: debouncedQuery, status: statusFilter, capability })));
  }, [capability, data, debouncedQuery, statusFilter]);

  const online = agents.filter(isOnline);
  const offline = agents.filter((agent) => !isOnline(agent));
  const capabilities = useMemo(() => capabilityOptions(data?.agents ?? []), [data]);
  const summary = data?.summary ?? { total: 0, online: 0, busy: 0, idle: 0, offline: 0 };
  const hasFilters = debouncedQuery.trim() !== "" || statusFilter !== "" || capability !== "";

  return (
    <div className="space-y-4">
      <PageHeader
        title="Live Activity"
        subtitle="Every agent, what it is doing right now, and what it touched last."
        action={
          <div className="flex items-center gap-2">
            {mock && <span className="badge badge-warn">mock data (?mock=1)</span>}
            <button type="button" className="btn-ghost" onClick={() => void load()} disabled={loading}>
              <Icon name="refresh" /> Refresh
            </button>
          </div>
        }
      />

      <ErrorNote error={error} />
      <SummaryTiles
        summary={summary}
        total={summary.total}
        tokens={summary.tokens ?? (mock ? mockUsageSummary() : null)}
      />

      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1">
          <label className="label" htmlFor="activity-search">
            Search
          </label>
          <input
            id="activity-search"
            className="input"
            placeholder="name, email, job title, capability"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
          />
        </div>
        <div>
          <label className="label" htmlFor="activity-status">
            Status
          </label>
          <select
            id="activity-status"
            className="input"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}
          >
            {STATUS_OPTIONS.map((option) => (
              <option key={option.value || "all"} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="activity-capability">
            Capability
          </label>
          <select
            id="activity-capability"
            className="input"
            value={capability}
            onChange={(event) => setCapability(event.target.value)}
          >
            <option value="">all</option>
            {capabilities.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </div>
        <div>
          <span className="label" id="activity-view-label">
            View
          </span>
          <div aria-labelledby="activity-view-label">
            <Tabs
              label="View mode"
              value={view}
              onChange={setView}
              options={[
                { value: "grid", label: "Grid" },
                { value: "table", label: "Table" },
              ]}
            />
          </div>
        </div>
      </div>

      <p className="font-mono text-[11px] text-dim" aria-live="polite">
        Showing {agents.length} of {summary.total} agents
        {hasFilters ? " (filters applied; summary stays fleet-wide)" : ""}
      </p>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
      {loading && firstLoad.current ? (
        <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-busy="true" aria-label="Loading Live Activity">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div key={index} className="card space-y-3 p-4">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : agents.length === 0 ? (
        <Empty>
          {hasFilters ? "No agents match these filters." : "No agents are registered yet."}
        </Empty>
      ) : view === "table" ? (
        <AgentTable
          agents={agents}
          now={now}
          onMessage={handleMessage}
          pendingAgentId={null}
          onOpen={(agent) => onOpenAgent?.(agent.agent_id)}
        />
      ) : (
        <div className="space-y-4">
          {online.length > 0 ? (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {online.map((agent) => (
                <AgentCard
                  key={agent.agent_id}
                  agent={agent}
                  now={now}
                  onMessage={handleMessage}
                  messagePending={false}
                  onOpen={(target) => onOpenAgent?.(target.agent_id)}
                />
              ))}
            </div>
          ) : (
            <Empty>No agent is online right now.</Empty>
          )}

          {offline.length > 0 && (
            <section className="rounded-control border border-line bg-bg-2/70 p-3">
              <button
                type="button"
                className="flex w-full items-center justify-between gap-2 text-left text-sm text-muted hover:text-fg"
                aria-expanded={offlineOpen}
                onClick={() => setOfflineOpen((open) => !open)}
              >
                <span>
                  <span aria-hidden>{offlineOpen ? "▾" : "▸"}</span> Offline ({offline.length})
                </span>
                <span className="font-mono text-[11px] text-dim">last known job kept</span>
              </button>
              {offlineOpen && (
                <div className="mt-3 grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
                  {offline.map((agent) => (
                    <AgentCard
                      key={agent.agent_id}
                      agent={agent}
                      now={now}
                      onMessage={handleMessage}
                      messagePending={false}
                      onOpen={(target) => onOpenAgent?.(target.agent_id)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
        </div>
        <FeedPanel events={feed} className="xl:sticky xl:top-4 xl:self-start" />
      </div>
    </div>
  );
}
