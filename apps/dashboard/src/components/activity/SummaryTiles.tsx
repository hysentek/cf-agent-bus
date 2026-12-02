import type { ActivitySummary } from "../../lib/activity";
import { compactTokens, exactTokens, type UsageSummary } from "../../lib/usage";
import { Icon, StatTile } from "../ui";

const COUNT_KEYS = ["online", "busy", "idle", "offline"] as const;

const TILES: { key: (typeof COUNT_KEYS)[number]; label: string; hint: string; tone: "ok" | "violet" | "info" | "warn" }[] = [
  { key: "online", label: "Online", hint: "holding a socket or polling", tone: "ok" },
  { key: "busy", label: "Busy", hint: "running or waiting on a job", tone: "violet" },
  { key: "idle", label: "Idle", hint: "online, no job", tone: "info" },
  { key: "offline", label: "Offline", hint: "no live evidence", tone: "warn" },
];

/**
 * Fleet counters + the org-wide token total (epic #68 / #72).
 *
 * The counters always describe the whole fleet, never the filtered subset; the token tile shows the all-time
 * org total in large type with today / this week / this month underneath (contract: `summary.tokens`).
 */
export default function SummaryTiles({
  summary,
  total,
  tokens,
}: {
  summary: ActivitySummary;
  total: number;
  tokens?: UsageSummary | null;
}) {
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-5" role="group" aria-label="Fleet summary">
      {TILES.map((tile) => (
        <StatTile
          key={tile.key}
          label={tile.label}
          value={summary[tile.key]}
          tone={tile.tone}
          hint={`${tile.hint}${tile.key === "online" && total > 0 ? ` · of ${total}` : ""}`}
        />
      ))}

      <div className="stat-tile">
        <div className="flex items-center justify-between gap-2">
          <div className="stat-label">Total tokens</div>
          <Icon name="chip" className="text-dim" />
        </div>
        <div
          className="stat-value tabular-nums"
          title={tokens ? `${exactTokens(tokens.all_time)} tokens all time` : "No token usage reported yet"}
        >
          {tokens ? compactTokens(tokens.all_time) : "—"}
        </div>
        <dl className="mt-1.5 grid grid-cols-3 gap-1 text-[11px] text-dim">
          <div>
            <dt className="text-[10px] uppercase tracking-wide">today</dt>
            <dd className="font-mono text-muted" title={tokens ? exactTokens(tokens.today) : "—"}>
              {tokens ? compactTokens(tokens.today) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] uppercase tracking-wide">week</dt>
            <dd className="font-mono text-muted" title={tokens ? exactTokens(tokens.week) : "—"}>
              {tokens ? compactTokens(tokens.week) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-[10px] uppercase tracking-wide">month</dt>
            <dd className="font-mono text-muted" title={tokens ? exactTokens(tokens.month) : "—"}>
              {tokens ? compactTokens(tokens.month) : "—"}
            </dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
