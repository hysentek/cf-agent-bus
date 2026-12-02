import { Icon } from "../ui";
import { cacheHitPercent, compactTokens, exactTokens, type UsageStats, type UsageTotals } from "../../lib/usage";

/**
 * "Tokens used" tile (issue #72).
 *
 * Shows the compact total (`1.2M`) with the exact value in a tooltip, then the breakdown the spec requires:
 * prompt (with cache-hit %), completion (with reasoning) and the request count. Cache hits and reasoning are
 * subsets, so they are displayed inside their parent column and never added to the total.
 */
export default function UsageTile({
  stats,
  loading = false,
  error = null,
}: {
  stats: UsageStats | null;
  loading?: boolean;
  error?: string | null;
}) {
  const totals: UsageTotals = stats?.totals ?? {
    total_tokens: 0,
    input_tokens: 0,
    output_tokens: 0,
    cache_hit_tokens: 0,
    reasoning_tokens: 0,
    requests: 0,
  };
  const cachePct = cacheHitPercent(totals);

  return (
    <div className="stat-tile">
      <div className="flex items-center justify-between gap-2">
        <div className="stat-label">Tokens used</div>
        <Icon name="chip" className="text-dim" />
      </div>

      {error ? (
        <div className="mt-1 text-sm text-danger">—</div>
      ) : (
        <div
          className="stat-value tabular-nums"
          title={`${exactTokens(totals.total_tokens)} tokens total`}
          aria-label={`${exactTokens(totals.total_tokens)} tokens`}
        >
          {loading && !stats ? <span className="skeleton inline-block h-6 w-16 align-middle" /> : compactTokens(totals.total_tokens)}
        </div>
      )}

      {error ? (
        <div className="mt-1 text-[11.5px] text-dim">{error}</div>
      ) : (
        <dl className="mt-1.5 space-y-0.5 text-[11.5px] text-dim">
          <div className="flex items-baseline justify-between gap-2">
            <dt>prompt</dt>
            <dd className="font-mono text-muted" title={exactTokens(totals.input_tokens)}>
              {compactTokens(totals.input_tokens)}
              {cachePct !== null && <span className="text-cyan"> · {cachePct}% cache</span>}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt>completion</dt>
            <dd className="font-mono text-muted" title={exactTokens(totals.output_tokens)}>
              {compactTokens(totals.output_tokens)}
              {totals.reasoning_tokens > 0 && <span className="text-violet-400"> · {compactTokens(totals.reasoning_tokens)} reasoning</span>}
            </dd>
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <dt>requests</dt>
            <dd className="font-mono text-muted">{exactTokens(totals.requests)}</dd>
          </div>
        </dl>
      )}
    </div>
  );
}
