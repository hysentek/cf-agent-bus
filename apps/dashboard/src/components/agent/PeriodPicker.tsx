import { PERIODS, PERIOD_LABEL, type Period } from "../../lib/tasks";

/** Day / Week / Month tabs with ‹ › period navigation and a "Today" reset. */
export default function PeriodPicker({
  period,
  date,
  label,
  busy = false,
  onPeriod,
  onShift,
  onToday,
}: {
  period: Period;
  date: string;
  label: string;
  busy?: boolean;
  onPeriod: (period: Period) => void;
  onShift: (delta: number) => void;
  onToday: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex gap-1" role="group" aria-label="Statistics period">
        {PERIODS.map((item) => (
          <button
            key={item}
            type="button"
            className={`btn-ghost ${period === item ? "nav-link-active" : ""}`}
            aria-pressed={period === item}
            onClick={() => onPeriod(item)}
          >
            {PERIOD_LABEL[item]}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className="btn-ghost" aria-label="Previous period" onClick={() => onShift(-1)}>
          ‹
        </button>
        <span className="min-w-[9rem] text-center text-sm text-fg" aria-live="polite">
          {label || date}
          {busy && <span className="ml-2 text-xs text-dim">…</span>}
        </span>
        <button type="button" className="btn-ghost" aria-label="Next period" onClick={() => onShift(1)}>
          ›
        </button>
        <button type="button" className="btn-ghost" onClick={onToday}>
          Today
        </button>
      </div>
    </div>
  );
}
