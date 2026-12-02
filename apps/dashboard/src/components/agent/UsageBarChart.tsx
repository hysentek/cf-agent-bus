import { compactTokens, exactTokens, type UsageBucket, type UsageByModel } from "../../lib/usage";

/**
 * Token series for the selected period (issue #72) — stacked input/output bars, plus the top models.
 * Same geometry as `TaskBarChart`, so the two toggles feel identical.
 */
export default function UsageBarChart({
  buckets,
  byModel,
}: {
  buckets: UsageBucket[];
  byModel: UsageByModel[];
}) {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.total_tokens));
  const total = buckets.reduce((sum, bucket) => sum + bucket.total_tokens, 0);
  const sparse = buckets.length > 12;

  return (
    <section className="card" aria-label="Tokens by period">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="stat-label">Tokens by period</h2>
        <span className="text-xs text-dim">
          {compactTokens(total)} tokens · bar: input (cyan) + output (violet)
        </span>
      </div>

      {total === 0 ? (
        <p className="rounded-control border border-dashed border-line p-3 text-sm text-dim">
          No token usage reported in this period.
        </p>
      ) : (
        <div className="flex items-end gap-1 overflow-x-auto pb-1" style={{ minHeight: "9rem" }}>
          {buckets.map((bucket) => {
            const height = Math.round((bucket.total_tokens / max) * 100);
            const outputShare = bucket.total_tokens > 0 ? bucket.output_tokens / bucket.total_tokens : 0;
            return (
              <div key={bucket.start} className="flex min-w-[1.5rem] flex-1 flex-col items-center gap-1">
                <div
                  className="flex w-full items-end justify-center"
                  style={{ height: "6rem" }}
                  title={`${bucket.label}: ${exactTokens(bucket.total_tokens)} tokens (${exactTokens(bucket.input_tokens)} in / ${exactTokens(bucket.output_tokens)} out)`}
                >
                  <div
                    className="relative w-full max-w-6 overflow-hidden rounded-t bg-cyan/40"
                    style={{ height: `${Math.max(height, bucket.total_tokens > 0 ? 6 : 0)}%` }}
                    aria-hidden
                  >
                    <div
                      className="absolute bottom-0 w-full bg-[linear-gradient(180deg,#8b5cf6,#6d28d9)]"
                      style={{ height: `${Math.round(outputShare * 100)}%` }}
                    />
                  </div>
                </div>
                <span className={`text-[10px] tabular-nums text-dim ${sparse ? "[writing-mode:vertical-rl]" : ""}`}>
                  {bucket.label}
                </span>
                <span className="text-[10px] tabular-nums text-muted" aria-hidden>
                  {bucket.total_tokens > 0 ? compactTokens(bucket.total_tokens) : ""}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {byModel.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2">
          <span className="stat-label">Top models</span>
          {byModel.slice(0, 4).map((model) => (
            <span key={model.model} className="badge badge-muted font-mono" title={`${exactTokens(model.total_tokens)} tokens`}>
              {model.model} · {compactTokens(model.total_tokens)}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
