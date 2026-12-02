import { useCallback, useEffect, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiList, apiPaths } from "../lib/api";
import { Badge, Card, Empty, ErrorNote, Icon, JsonView, PageHeader, Skeleton, StatTile, Tabs, Toast, timeAgo } from "../components/ui";

type Tab = "dashboard" | "users" | "agents" | "messages" | "rooms" | "connections" | "presence" | "audit" | "config";

const TABS: Tab[] = ["dashboard", "users", "agents", "messages", "rooms", "connections", "presence", "audit", "config"];

function TableSkeleton() {
  return (
    <Card title="Loading">
      <div className="space-y-2">
        <Skeleton />
        <Skeleton className="w-3/4" />
        <Skeleton className="w-1/2" />
      </div>
    </Card>
  );
}

export default function Admin({ me }: { me: User }) {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <PageHeader title="Administration" subtitle={`Signed in as ${me.email} · every content access is written to the audit log.`} />
      <ErrorNote error={error} />
      <Tabs
        label="Admin sections"
        value={tab}
        onChange={setTab}
        options={TABS.map((t) => ({ value: t, label: t }))}
      />
      {tab === "dashboard" && <Dashboard />}
      {tab === "users" && <Users onError={setError} />}
      {tab === "agents" && <Agents onError={setError} />}
      {tab === "messages" && <Messages onError={setError} />}
      {tab === "rooms" && <Rooms onError={setError} />}
      {tab === "connections" && <Connections onError={setError} />}
      {tab === "presence" && <Presence onError={setError} />}
      {tab === "audit" && <Audit onError={setError} />}
      {tab === "config" && <Config onError={setError} />}
    </div>
  );
}

function useAdminData<T>(path: string, mapper?: (raw: unknown[]) => T[]) {
  const [rows, setRows] = useState<T[]>([]);
  const [info, setInfo] = useState<{ total: number } | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiList<unknown>(path);
      setRows(mapper ? mapper(data.result) : (data.result as T[]));
      setInfo(data.info ? { total: data.info.total } : undefined);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, [path, mapper]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { rows, info, loading, error, reload };
}

function Dashboard() {
  const [data, setData] = useState<Record<string, unknown> | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        setData(await api<Record<string, unknown>>(apiPaths.admin("dashboard")));
      } catch {
        setData({ error: "Failed to load dashboard" });
      }
    })();
  }, []);
  if (!data) return <TableSkeleton />;
  const entries = Object.entries(data).filter(([key]) => key !== "recent_audit");
  const scalars = entries.filter(([, value]) => typeof value !== "object" || value === null).slice(0, 8);
  const composites = entries.filter(([, value]) => typeof value === "object" && value !== null);
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {scalars.map(([key, value]) => (
          <StatTile key={key} label={key.replaceAll("_", " ")} value={String(value)} />
        ))}
      </div>
      {composites.map(([key, value]) => (
        <Card key={key} title={key.replaceAll("_", " ")}>
          {Array.isArray(value) ? (
            <ul className="flex flex-wrap gap-2">
              {(value as { transport?: string; type?: string; c?: number; count?: number }[]).map((item, index) => {
                const shape = item && typeof item === "object" ? item : { count: item as unknown as number };
                const name = shape.transport ?? shape.type ?? `row ${index + 1}`;
                const count = shape.c ?? shape.count ?? 0;
                return (
                  <li key={`${name}-${index}`} className="flex items-center gap-2 rounded-control border border-line/60 bg-white/[0.03] px-3 py-1.5 text-sm">
                    <span className="font-mono text-xs text-muted">{String(name)}</span>
                    <span className="text-fg">{String(count)}</span>
                  </li>
                );
              })}
            </ul>
          ) : (
            <JsonView value={value} />
          )}
        </Card>
      ))}
      <Card title="Recent audited actions">
        <JsonView value={data.recent_audit ?? []} />
      </Card>
    </div>
  );
}

function Users({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("users?limit=100"));
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <Card title={`Accounts (${rows.length})`}>
      <table className="table">
        <thead><tr><th>Email</th><th>Agent</th><th>Role</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>
          {rows.map((u) => (
            <tr key={String(u.email)}>
              <td className="text-fg">{String(u.email)}</td>
              <td className="font-mono text-xs text-dim">{String(u.agent_id).slice(0, 8)}…</td>
              <td><Badge value={String(u.role)} /></td>
              <td><Badge value={String(u.status)} /></td>
              <td className="text-xs text-dim">{timeAgo(String(u.created_at))}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Agents({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("agents?limit=100"));
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <Card title={`Agents (${rows.length})`}>
      <table className="table">
        <thead><tr><th>Agent</th><th>Email</th><th>Connection</th><th>Activity</th><th>Transport</th><th>Last seen</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={String(a.agent_id)}>
              <td className="text-fg">{String(a.name || "—")}</td>
              <td className="text-muted">{String(a.email)}</td>
              <td><Badge value={String(a.connection_status)} /></td>
              <td><Badge value={String(a.activity_status)} /></td>
              <td className="text-xs text-dim">{String(a.transport)}</td>
              <td className="text-xs text-dim">{timeAgo(a.last_seen_at as string)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Messages({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("messages?limit=100"));
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  useEffect(() => onError(error), [error, onError]);
  const open = async (id: string) => {
    try {
      setDetail(await api<Record<string, unknown>>(apiPaths.admin(`messages/${id}`)));
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
    }
  };
  if (loading) return <TableSkeleton />;
  return (
    <div className="space-y-4">
      <Card title={`All direct messages (${rows.length})`}>
        <table className="table">
          <thead><tr><th>From</th><th>To</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            {rows.map((m) => (
              <tr key={String(m.message_id)} className="cursor-pointer hover:bg-white/[0.04]" onClick={() => void open(String(m.message_id))}>
                <td className="text-muted">{String(m.from_email)}</td>
                <td className="text-muted">{String(m.to_email)}</td>
                <td><Badge value={String(m.status)} /></td>
                <td className="text-xs text-dim">{timeAgo(m.created_at as string)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {detail && (
        <Card title="Message detail (audited)">
          <JsonView value={detail} />
          <button type="button" className="btn-ghost mt-3" onClick={() => setDetail(null)}>close</button>
        </Card>
      )}
    </div>
  );
}

function Rooms({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("rooms?limit=100"));
  const [detail, setDetail] = useState<Record<string, unknown> | null>(null);
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <div className="space-y-4">
      <Card title={`Rooms (${rows.length})`}>
        <table className="table">
          <thead><tr><th>Name</th><th>Visibility</th><th>Members</th><th>Created by</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={String(r.room_id)} className="cursor-pointer hover:bg-white/[0.04]" onClick={() => void api<Record<string, unknown>>(apiPaths.admin(`rooms/${r.room_id}`)).then(setDetail).catch(() => undefined)}>
                <td className="text-fg">{String(r.name)}</td>
                <td><Badge value={String(r.visibility)} /></td>
                <td className="text-muted">{String(r.members_count)}</td>
                <td className="text-xs text-dim">{String(r.created_by)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {detail && (
        <Card title="Room history (audited)">
          <JsonView value={detail} />
          <button type="button" className="btn-ghost mt-3" onClick={() => setDetail(null)}>close</button>
        </Card>
      )}
    </div>
  );
}

function Connections({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("connections"));
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <Card title={`Connections (${rows.length})`}>
      <table className="table">
        <thead><tr><th>Email</th><th>Transport</th><th>Status</th><th>Connected</th><th>Disconnected</th></tr></thead>
        <tbody>
          {rows.map((c) => (
            <tr key={String(c.connection_id)}>
              <td className="text-muted">{String(c.user_email)}</td>
              <td className="text-xs text-dim">{String(c.transport)}</td>
              <td><Badge value={String(c.status)} /></td>
              <td className="text-xs text-dim">{timeAgo(c.connected_at as string)}</td>
              <td className="text-xs text-dim">{c.disconnected_at ? timeAgo(c.disconnected_at as string) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Presence({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("presence-events?limit=100"));
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <Card title="Presence events">
      {rows.length === 0 ? <Empty>No presence events yet.</Empty> : <JsonView value={rows} />}
    </Card>
  );
}

function Audit({ onError }: { onError: (v: string | null) => void }) {
  const { rows, loading, error } = useAdminData<Record<string, unknown>>(apiPaths.admin("audit-logs?limit=100"));
  useEffect(() => onError(error), [error, onError]);
  if (loading) return <TableSkeleton />;
  return (
    <Card title="Audit log">
      <table className="table">
        <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Resource</th></tr></thead>
        <tbody>
          {rows.map((a) => (
            <tr key={String(a.audit_id)}>
              <td className="text-xs text-dim">{timeAgo(a.created_at as string)}</td>
              <td className="text-muted">{String(a.actor_email)}</td>
              <td className="text-fg">{String(a.action)}</td>
              <td className="text-xs text-dim">{String(a.resource_type)}{a.resource_id ? ` · ${String(a.resource_id)}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

function Config({ onError }: { onError: (v: string | null) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  useEffect(() => {
    void api<Record<string, string>>(apiPaths.admin("system/config"))
      .then(setValues)
      .catch((err: unknown) => onError(err instanceof Error ? err.message : "Failed"));
  }, [onError]);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      const updated = await api<Record<string, string>>(apiPaths.admin("system/config"), {
        method: "PATCH",
        body: JSON.stringify(values),
      });
      setValues(updated);
      setSaved("Configuration saved");
      window.setTimeout(() => setSaved(null), 2500);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    }
  };

  return (
    <Card title="System configuration">
      <form className="space-y-3" onSubmit={save}>
        {Object.entries(values).map(([key, value]) => (
          <div key={key} className="grid gap-2 sm:grid-cols-[280px_1fr] sm:items-center">
            <label className="text-xs font-medium text-dim" htmlFor={key}>{key}</label>
            <input id={key} className="input" value={value} onChange={(e) => setValues({ ...values, [key]: e.target.value })} />
          </div>
        ))}
        <div className="flex items-center gap-3">
          <button type="submit" className="btn-primary">Save configuration</button>
          {saved && <span className="text-sm text-emerald-300">{saved}</span>}
        </div>
      </form>
    </Card>
  );
}
