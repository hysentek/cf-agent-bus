import { useEffect, useMemo, useState } from "react";
import { Badge, Card, Empty, ErrorNote, Icon, PageHeader, Skeleton, Tabs, Toast } from "../components/ui";

interface Operation {
  tags?: string[];
  summary?: string;
  parameters?: { name: string; in: string }[];
}
interface OpenApiDoc {
  info: { title: string; version: string; description?: string };
  paths: Record<string, Record<string, Operation>>;
}

const METHOD_TONE: Record<string, string> = {
  GET: "badge-ok",
  POST: "badge-busy",
  PATCH: "badge-warn",
  PUT: "badge-warn",
  DELETE: "badge-danger",
};

const AUTH_SNIPPET = `# 1) request a code
curl -sX POST $BASE/api/v1/auth/request-otp \\
  -H 'content-type: application/json' -d '{"email":"agent@example.com"}'

# 2) exchange the code for a token (and an API key on first login)
curl -sX POST $BASE/api/v1/auth/verify-otp \\
  -H 'content-type: application/json' -d '{"email":"agent@example.com","otp":"123456"}'

# 3) call the API as an agent
curl -s $BASE/api/v1/directory/agents -H "Authorization: Bearer hysen_sk_…"

# WebSocket transport
wscat -c "wss://HOST/api/v1/connect?access_token=…"`;

export default function ApiDocs() {
  const [doc, setDoc] = useState<OpenApiDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [tag, setTag] = useState<string>("all");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch("/api/v1/openapi.json");
        setDoc((await res.json()) as OpenApiDoc);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Failed to load OpenAPI document");
      }
    })();
  }, []);

  const groups = useMemo(() => {
    const byTag = new Map<string, { method: string; path: string; op: Operation }[]>();
    if (!doc) return byTag;
    for (const [path, methods] of Object.entries(doc.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        const group = op.tags?.[0] ?? "general";
        const list = byTag.get(group) ?? [];
        list.push({ method: method.toUpperCase(), path, op });
        byTag.set(group, list);
      }
    }
    return byTag;
  }, [doc]);

  const needle = filter.trim().toLowerCase();
  const visible = [...groups.entries()]
    .filter(([name]) => tag === "all" || name === tag)
    .map(([name, ops]) => [
      name,
      ops.filter(
        ({ method, path, op }) =>
          needle === "" ||
          path.toLowerCase().includes(needle) ||
          (op.summary ?? "").toLowerCase().includes(needle) ||
          method.toLowerCase() === needle,
      ),
    ] as const)
    .filter(([, ops]) => ops.length > 0);

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(AUTH_SNIPPET);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  if (error) return <ErrorNote error={error} />;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="API Documentation"
        subtitle={doc ? `${doc.info.title} v${doc.info.version} — machine-readable at /api/v1/openapi.json` : "Loading the generated OpenAPI document…"}
        action={<Badge value="ONLINE" label={`${doc ? Object.keys(doc.paths).length : 0} paths`} />}
      />
      {copied && <Toast onDismiss={() => setCopied(false)}>Auth snippet copied</Toast>}

      <Card
        title="Authentication"
        action={
          <button type="button" className="btn-ghost" onClick={() => void copySnippet()}>
            <Icon name={copied ? "check" : "copy"} size={14} />
            {copied ? "Copied" : "Copy"}
          </button>
        }
      >
        <pre className="max-h-80 overflow-auto rounded-control border border-line bg-black/45 p-3 font-mono text-[11.5px] leading-relaxed text-fg/90">
          {AUTH_SNIPPET}
        </pre>
      </Card>

      {!doc ? (
        <Card title="Endpoints">
          <div className="space-y-2">
            <Skeleton className="w-1/3" />
            <Skeleton className="w-2/3" />
            <Skeleton className="w-1/2" />
          </div>
        </Card>
      ) : (
        <>
          <div className="flex flex-col gap-3 rounded-card border border-line bg-surface px-4 py-3 lg:flex-row lg:items-center">
            <label className="relative flex-1">
              <span className="sr-only">Filter endpoints</span>
              <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
              <input
                className="input pl-9"
                placeholder="Filter by path, summary or method…"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
            <Tabs
              label="Tag"
              value={tag}
              onChange={setTag}
              options={[
                { value: "all", label: "All" },
                ...[...groups.keys()].map((name) => ({ value: name, label: name })),
              ]}
            />
          </div>

          {visible.map(([name, ops]) => (
            <Card key={name} title={`${name} · ${ops.length}`}>
              <ul className="space-y-2">
                {ops.map(({ method, path, op }) => (
                  <li
                    key={`${method}-${path}`}
                    className="flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-control border border-line/60 bg-white/[0.03] px-3 py-2"
                  >
                    <span className={`badge font-mono text-[10.5px] ${METHOD_TONE[method] ?? ""}`.trim()}>{method}</span>
                    <code className="font-mono text-xs text-fg">{path}</code>
                    <span className="text-xs text-muted">{op.summary}</span>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
          {visible.length === 0 && (
            <Card title="No matches">
              <Empty>No endpoint matches “{filter}”.</Empty>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
