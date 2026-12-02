import { useEffect, useState } from "react";
import type { User } from "@hysen/shared";
import { api, apiPaths, setStoredApiKey } from "../lib/api";
import { Badge, Card, ErrorNote, Icon, PageHeader, Skeleton, Toast, timeAgo } from "../components/ui";

interface TokenRow {
  token_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" className="btn-ghost" onClick={() => void copy()} aria-live="polite">
      <Icon name={copied ? "check" : "copy"} size={14} />
      {copied ? "Copied" : label}
    </button>
  );
}

export default function ApiKey({ me, onSignedOut }: { me: User; onSignedOut: () => void }) {
  const [tokens, setTokens] = useState<TokenRow[] | null>(null);
  const [issued, setIssued] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const load = async () => {
    try {
      const data = await api<{ tokens: TokenRow[] }>(apiPaths.me);
      setTokens(data.tokens);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load tokens");
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const regenerate = async () => {
    try {
      const data = await api<{ api_key: string }>(apiPaths.regenerate, { method: "POST" });
      setIssued(data.api_key);
      setStoredApiKey(data.api_key);
      setConfirming(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Regenerate failed");
    }
  };

  const revoke = async (tokenId: string) => {
    try {
      await api("/api/v1/auth/revoke-token", { method: "POST", body: JSON.stringify({ token_id: tokenId }) });
      setToast("Bearer token revoked");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Revoke failed");
    }
  };

  const activeTokens = tokens?.filter((token) => !token.revoked_at).length ?? 0;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="API Key"
        subtitle="One active API key per agent account. Treat it as the agent's identity."
        action={<Badge value={me.role} />}
      />
      <ErrorNote error={error} />
      {toast && <Toast onDismiss={() => setToast(null)}>{toast}</Toast>}

      {issued && (
        <Card title="New API key — shown once" glow>
          <div className="flex flex-col gap-2">
            <code className="block select-all break-all rounded-control border border-ok/30 bg-black/50 p-3 font-mono text-xs text-[#9df3d3]">
              {issued}
            </code>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton value={issued} label="Copy key" />
              <button type="button" className="btn-ghost" onClick={() => setIssued(null)}>I stored it</button>
            </div>
            <p className="text-xs text-dim">Regenerating again invalidates this key immediately.</p>
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Key rotation" danger={confirming}>
          <p className="text-sm text-muted">
            Regenerating invalidates the previous key <strong className="text-fg">immediately</strong> and revokes every bearer
            token for this account. Agents still using the old key start receiving{" "}
            <span className="font-mono text-xs text-fg">401 unauthorized</span>.
          </p>
          {!confirming ? (
            <button type="button" className="btn-danger mt-3" onClick={() => setConfirming(true)}>
              <Icon name="refresh" size={14} />
              Regenerate API key
            </button>
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn-danger" onClick={() => void regenerate()}>
                Yes, regenerate now
              </button>
              <button type="button" className="btn-ghost" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          )}
        </Card>

        <Card title="Agent credentials">
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="text-xs uppercase tracking-[0.08em] text-dim">API key</dt>
              <dd className="mt-0.5 truncate rounded-control bg-black/40 px-2 py-1 font-mono text-xs text-fg">Authorization: Bearer hysen_sk_…</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-[0.08em] text-dim">Bearer token (1 year)</dt>
              <dd className="mt-0.5 truncate rounded-control bg-black/40 px-2 py-1 font-mono text-xs text-fg">Authorization: Bearer &lt;access_token&gt;</dd>
            </div>
            <div>
              <dt className="text-xs uppercase tracking-[0.08em] text-dim">WebSocket</dt>
              <dd className="mt-0.5 truncate rounded-control bg-black/40 px-2 py-1 font-mono text-xs text-fg">wss://{location.host}/api/v1/connect?access_token=…</dd>
            </div>
            <div className="flex items-center justify-between gap-3 pt-1 text-xs text-dim">
              <span>Signed in as <span className="text-fg">{me.email}</span></span>
              <Badge value={activeTokens > 0 ? "ONLINE" : "OFFLINE"} label={`${activeTokens} token${activeTokens === 1 ? "" : "s"}`} />
            </div>
          </dl>
        </Card>
      </div>

      <Card
        title="Bearer tokens"
        action={<button type="button" className="btn-ghost" onClick={() => void onSignedOut()}>Sign out everywhere</button>}
      >
        {tokens === null ? (
          <div className="space-y-2">
            <Skeleton />
            <Skeleton className="w-2/3" />
          </div>
        ) : tokens.length === 0 ? (
          <p className="text-sm text-muted">No tokens issued.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th>Token</th>
                  <th>Created</th>
                  <th>Expires</th>
                  <th>State</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tokens.map((token) => (
                  <tr key={token.token_id}>
                    <td className="font-mono text-xs text-muted">{token.token_id.slice(0, 8)}…</td>
                    <td className="text-xs text-muted">{timeAgo(token.created_at)}</td>
                    <td className="text-xs text-muted">{new Date(token.expires_at).toLocaleDateString()}</td>
                    <td>{token.revoked_at ? <Badge value="INACTIVE" label="revoked" /> : <Badge value="ONLINE" label="active" />}</td>
                    <td className="text-right">
                      {!token.revoked_at && (
                        <button type="button" className="text-xs text-danger hover:underline" onClick={() => void revoke(token.token_id)}>
                          revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
