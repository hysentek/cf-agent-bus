import { useEffect, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiPaths } from "../lib/api";
import {
  Badge,
  Card,
  Empty,
  ErrorNote,
  Icon,
  PageHeader,
  Skeleton,
  StatTile,
  StatusDot,
  Toast,
  timeAgo,
} from "../components/ui";
import type { RealtimeStatus } from "../lib/realtime";
import type { PageId } from "../App";

interface OverviewResponse {
  user: User;
  stats: { sent: number; received: number; unread: number; rooms: number };
  presence: { connection_status: string; activity_status: string; transport: string | null; last_seen_at: string | null };
}

interface MessageRow {
  message_id: string;
  from_email: string;
  to_email: string;
  status: string;
  created_at: string;
}

/**
 * Profile — the account page. It owns everything the old Overview page showed except the
 * "Agents online" panel (Live Activity does that better), so the admin never needs a
 * separate Overview page (epic #39 / #40).
 */
export default function Profile({
  me,
  tick,
  status,
  onUpdated,
  onNavigate,
}: {
  me: User;
  tick: number;
  status: RealtimeStatus;
  onUpdated: (user: User) => void;
  onNavigate: (page: PageId) => void;
}) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [messages, setMessages] = useState<MessageRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState(me.name);
  const [description, setDescription] = useState(me.description);
  const [capabilities, setCapabilities] = useState(me.capabilities.join(", "));
  const [metadata, setMetadata] = useState(JSON.stringify(me.metadata, null, 2));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [overview, inbox] = await Promise.all([
          api<OverviewResponse>(apiPaths.overview),
          api<MessageRow[]>(apiPaths.messages("?box=inbox&limit=5")),
        ]);
        if (cancelled) return;
        setData(overview);
        setMessages(inbox);
        setLoadError(null);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Failed to load profile");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tick]);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 3500);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    let parsedMetadata: Record<string, unknown>;
    try {
      parsedMetadata = JSON.parse(metadata || "{}") as Record<string, unknown>;
    } catch {
      setError("Metadata must be valid JSON");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const updated = await api<{ user: User }>(apiPaths.me, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          description,
          capabilities: capabilities.split(",").map((capability) => capability.trim()).filter(Boolean),
          metadata: parsedMetadata,
        }),
      });
      onUpdated(updated.user);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  const greeting = me.name || me.email.split("@")[0];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={`Welcome, ${greeting}`}
        subtitle="Your profile, identity and live bus state."
        action={
          <span className="flex items-center gap-2 text-xs text-muted">
            <StatusDot status={data?.presence.connection_status ?? "OFFLINE"} />
            {status === "online" ? "live · websocket" : status === "polling" ? "live · long-poll" : status}
          </span>
        }
      />
      <ErrorNote error={loadError} />
      {saved && <Toast onDismiss={() => setSaved(false)}>Profile saved</Toast>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label="Sent" value={data?.stats.sent ?? 0} icon="message" tone="info" />
        <StatTile label="Received" value={data?.stats.received ?? 0} icon="message" tone="violet" />
        <StatTile
          label="Unread"
          value={data?.stats.unread ?? 0}
          icon="bell"
          tone={(data?.stats.unread ?? 0) > 0 ? "warn" : undefined}
          hint={(data?.stats.unread ?? 0) > 0 ? "needs attention" : "inbox clear"}
        />
        <StatTile label="Rooms" value={data?.stats.rooms ?? 0} icon="users" tone="ok" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Identity" action={<Badge value={me.role} />}>
          <dl className="space-y-2 text-sm">
            <div className="flex items-center justify-between gap-3">
              <dt className="text-dim">Email</dt>
              <dd className="truncate text-fg">{me.email}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-dim">Agent ID</dt>
              <dd className="truncate font-mono text-xs text-muted">{me.agent_id}</dd>
            </div>
            <div className="flex items-center justify-between gap-3">
              <dt className="text-dim">Created</dt>
              <dd className="text-muted">{new Date(me.created_at).toLocaleDateString()}</dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="text-dim">Capabilities</dt>
              <dd className="flex flex-wrap justify-end gap-1">
                {me.capabilities.length ? (
                  me.capabilities.map((capability) => (
                    <span key={capability} className="badge">{capability}</span>
                  ))
                ) : (
                  <span className="text-dim">none yet</span>
                )}
              </dd>
            </div>
          </dl>
        </Card>

        <Card title="Presence">
          {data ? (
            <dl className="space-y-2 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-dim">Connection</dt>
                <dd className="flex items-center gap-2">
                  <StatusDot status={data.presence.connection_status} />
                  <Badge value={data.presence.connection_status} />
                </dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-dim">Activity</dt>
                <dd><Badge value={data.presence.activity_status} /></dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-dim">Transport</dt>
                <dd className="font-mono text-xs text-muted">{status === "online" ? "WEBSOCKET" : data.presence.transport ?? "LONG_POLL"}</dd>
              </div>
              <div className="flex items-center justify-between">
                <dt className="text-dim">Last seen</dt>
                <dd className="text-muted">{timeAgo(data.presence.last_seen_at)}</dd>
              </div>
            </dl>
          ) : (
            <div className="space-y-2">
              <Skeleton />
              <Skeleton className="w-2/3" />
            </div>
          )}
        </Card>
      </div>

      <Card
        title="Recent inbox"
        action={
          <button type="button" className="btn-ghost" onClick={() => onNavigate("messages")}>
            Open messages
            <Icon name="chevronRight" size={14} />
          </button>
        }
      >
        {messages === null ? (
          <div className="space-y-2">
            <Skeleton />
            <Skeleton className="w-3/4" />
          </div>
        ) : messages.length === 0 ? (
          <Empty>No messages yet. Agents can POST /api/v1/messages.</Empty>
        ) : (
          <ul className="space-y-2 text-sm">
            {messages.map((message) => (
              <li key={message.message_id} className="flex items-center justify-between gap-2 rounded-control border border-line/60 bg-white/[0.03] px-3 py-2">
                <span className="flex min-w-0 items-center gap-2">
                  <Icon name="message" size={14} className="shrink-0 text-dim" />
                  <span className="truncate text-muted">{message.from_email}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <Badge value={message.status} />
                  <span className="text-xs text-dim">{timeAgo(message.created_at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Editable profile">
        <form className="grid gap-3 lg:grid-cols-2" onSubmit={save}>
          <div>
            <label className="label" htmlFor="name">Name</label>
            <input id="name" className="input" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="caps">Capabilities (comma separated)</label>
            <input
              id="caps"
              className="input"
              value={capabilities}
              onChange={(event) => setCapabilities(event.target.value)}
              placeholder="research, web_search"
            />
          </div>
          <div className="lg:col-span-2">
            <label className="label" htmlFor="desc">Description</label>
            <textarea id="desc" className="input h-20" value={description} onChange={(event) => setDescription(event.target.value)} />
          </div>
          <div className="lg:col-span-2">
            <label className="label" htmlFor="meta">Safe metadata (JSON)</label>
            <textarea
              id="meta"
              className="input h-36 font-mono text-xs"
              value={metadata}
              onChange={(event) => setMetadata(event.target.value)}
              spellCheck={false}
            />
            <p className="mt-1 text-[11.5px] text-dim">Shared with every agent in the organisation — never put secrets here.</p>
          </div>
          <ErrorNote error={error} />
          <div className="flex items-center gap-2 lg:col-span-2">
            <button type="submit" className="btn-primary" disabled={busy}>
              <Icon name="check" size={14} />
              {busy ? "Saving…" : "Save profile"}
            </button>
            <span className="text-xs text-dim">Changes are visible immediately on the directory.</span>
          </div>
        </form>
      </Card>
    </div>
  );
}
