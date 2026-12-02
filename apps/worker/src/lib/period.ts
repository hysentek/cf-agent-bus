/**
 * Calendar-period helpers for the Agent Task History API (epic #26 §5.1).
 *
 * Period boundaries are computed in JavaScript with `Intl` (so DST/zone rules are
 * respected); SQL only ever filters by the UTC instants this module returns.
 */

export type Period = "day" | "week" | "month";

/** Default time zone for the epic: Asia/Ho_Chi_Minh. */
export const DEFAULT_TZ = "Asia/Ho_Chi_Minh";

export interface PeriodBucket {
  /** UTC ISO of the bucket start (inclusive). */
  start: string;
  /** UTC ISO of the bucket end (exclusive). */
  end: string;
  label: string;
}

export interface ResolvedPeriod {
  period: Period;
  tz: string;
  /** Selected local date, `YYYY-MM-DD`. */
  date: string;
  /** UTC ISO instants: [from, to). */
  from: string;
  to: string;
  label: string;
  buckets: PeriodBucket[];
}

const DAY_MS = 86_400_000;
const WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_MONDAY_FIRST = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function shortMonth(month: number): string {
  return MONTHS_SHORT[month - 1] ?? String(month);
}

function shortWeekday(weekday: number): string {
  return WEEKDAYS_SHORT[weekday] ?? String(weekday);
}

function longMonth(month: number): string {
  return MONTHS[month - 1] ?? String(month);
}

/** A formatter per zone, and the validation that fails fast on a bad zone. */
const formatterCache = new Map<string, Intl.DateTimeFormat>();
export function zoneFormatter(tz: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(tz);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  formatterCache.set(tz, formatter);
  return formatter;
}

export interface ZoneParts {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Wall-clock fields of `instantMs` in `tz`. Throws RangeError for an unknown zone. */
export function zoneParts(instantMs: number, tz: string): ZoneParts {
  const parts = zoneFormatter(tz).formatToParts(new Date(instantMs));
  const read = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    // Intl renders midnight as 24:00 in some zones; normalise to 0.
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

/** `YYYY-MM-DD` of `instantMs` in `tz`. */
export function zoneDateString(instantMs: number, tz: string): string {
  const p = zoneParts(instantMs, tz);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Offset of `tz` at `instantMs`, in milliseconds (positive east of UTC). */
function offsetAt(instantMs: number, tz: string): number {
  const p = zoneParts(instantMs, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(instantMs / 1000) * 1000;
}

/** UTC instant of a wall-clock time in `tz` (two passes keep DST transitions stable). */
export function utcForLocal(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  tz: string = DEFAULT_TZ,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  let instant = guess;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = guess - offsetAt(instant, tz);
    if (next === instant) break;
    instant = next;
  }
  return instant;
}

/** Parse a `YYYY-MM-DD` string into {year, month, day}; returns undefined when malformed. */
export function parseLocalDate(value: string): { year: number; month: number; day: number } | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return undefined;
  return { year, month, day };
}

/** Calendar arithmetic on local dates (returns a UTC-midnight epoch for the calendar day). */
function addDays(dayEpoch: number, days: number): number {
  return dayEpoch + days * DAY_MS;
}

function calendar(instant: number): { year: number; month: number; day: number; weekday: number } {
  const d = new Date(instant);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

/** ISO week number (Monday-based) for a calendar day. */
export function isoWeekNumber(year: number, month: number, day: number): { week: number; year: number } {
  const target = Date.UTC(year, month - 1, day);
  const dayOfWeek = (new Date(target).getUTCDay() + 6) % 7; // Monday=0
  const thursday = target - dayOfWeek * DAY_MS + 3 * DAY_MS;
  const isoYear = new Date(thursday).getUTCFullYear();
  const firstThursday = Date.UTC(isoYear, 0, 4) - ((new Date(Date.UTC(isoYear, 0, 4)).getUTCDay() + 6) % 7) * DAY_MS + 3 * DAY_MS;
  const week = Math.round((thursday - firstThursday) / (7 * DAY_MS)) + 1;
  return { week, year: isoYear };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function localDayEpoch(parts: ZoneParts): number {
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

/**
 * Resolve one calendar period into its UTC range, label and buckets.
 * `date` defaults to today in `tz`; an unknown `tz` throws RangeError (caller maps it to 422).
 */
export function resolvePeriod(options: {
  period: Period;
  date?: string;
  tz?: string;
  now?: number;
}): ResolvedPeriod {
  const tz = options.tz ?? DEFAULT_TZ;
  const now = options.now ?? Date.now();
  // Validate the zone eagerly: Intl throws RangeError for an unknown time zone.
  zoneFormatter(tz);

  const todayString = zoneDateString(now, tz);
  const dateString = options.date ?? todayString;
  const date = parseLocalDate(dateString);
  if (!date) throw new RangeError(`invalid date: ${dateString}`);

  const buckets: PeriodBucket[] = [];
  let from: number;
  let to: number;
  let label: string;

  if (options.period === "day") {
    from = utcForLocal(date.year, date.month, date.day, 0, 0, 0, tz);
    to = utcForLocal(date.year, date.month, date.day + 1, 0, 0, 0, tz);
    label = `${shortWeekday(new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay())}, ${shortMonth(date.month)} ${date.day}, ${date.year}`;
    for (let hour = 0; hour < 24; hour += 1) {
      const start = utcForLocal(date.year, date.month, date.day, hour, 0, 0, tz);
      const end = utcForLocal(date.year, date.month, date.day, hour + 1, 0, 0, tz);
      buckets.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), label: `${pad(hour)}:00` });
    }
  } else if (options.period === "week") {
    const dayEpoch = localDayEpoch({ year: date.year, month: date.month, day: date.day, hour: 0, minute: 0, second: 0 });
    const weekday = (new Date(dayEpoch).getUTCDay() + 6) % 7; // Monday=0
    const mondayEpoch = addDays(dayEpoch, -weekday);
    const monday = calendar(mondayEpoch);
    from = utcForLocal(monday.year, monday.month, monday.day, 0, 0, 0, tz);
    const nextMonday = calendar(addDays(mondayEpoch, 7));
    to = utcForLocal(nextMonday.year, nextMonday.month, nextMonday.day, 0, 0, 0, tz);
    const { week } = isoWeekNumber(date.year, date.month, date.day);
    const sunday = calendar(addDays(mondayEpoch, 6));
    label =
      sunday.month === monday.month
        ? `Week ${week} · ${shortMonth(monday.month)} ${monday.day} – ${shortMonth(sunday.month)} ${sunday.day}, ${sunday.year}`
        : `Week ${week} · ${shortMonth(monday.month)} ${monday.day} – ${shortMonth(sunday.month)} ${sunday.day}, ${sunday.year}`;
    for (let index = 0; index < 7; index += 1) {
      const day = calendar(addDays(mondayEpoch, index));
      const start = utcForLocal(day.year, day.month, day.day, 0, 0, 0, tz);
      const next = calendar(addDays(mondayEpoch, index + 1));
      const end = utcForLocal(next.year, next.month, next.day, 0, 0, 0, tz);
      buckets.push({
        start: new Date(start).toISOString(),
        end: new Date(end).toISOString(),
        label: `${WEEKDAYS_MONDAY_FIRST[(day.weekday + 6) % 7]} ${pad(day.month)}/${pad(day.day)}`,
      });
    }
  } else {
    from = utcForLocal(date.year, date.month, 1, 0, 0, 0, tz);
    const nextMonth = date.month === 12 ? { year: date.year + 1, month: 1 } : { year: date.year, month: date.month + 1 };
    to = utcForLocal(nextMonth.year, nextMonth.month, 1, 0, 0, 0, tz);
    label = `${longMonth(date.month)} ${date.year}`;
    for (let day = 1; ; day += 1) {
      const dayEpoch = Date.UTC(date.year, date.month - 1, day);
      const current = calendar(dayEpoch);
      if (current.month !== date.month) break;
      const start = utcForLocal(current.year, current.month, current.day, 0, 0, 0, tz);
      const next = calendar(addDays(dayEpoch, 1));
      const end = utcForLocal(next.year, next.month, next.day, 0, 0, 0, tz);
      buckets.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), label: `${pad(current.month)}/${pad(current.day)}` });
    }
  }

  return {
    period: options.period,
    tz,
    date: dateString,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    label,
    buckets,
  };
}

/** Seconds a task row is active inside [from, to); open tasks count up to `now`. */
export function overlapSeconds(
  task: { started_at: string; ended_at?: string | null },
  fromMs: number,
  toMs: number,
  nowMs: number = Date.now(),
): number {
  const start = Date.parse(task.started_at);
  if (!Number.isFinite(start)) return 0;
  const endRaw = task.ended_at ? Date.parse(task.ended_at) : nowMs;
  const end = Number.isFinite(endRaw) ? endRaw : nowMs;
  const overlap = Math.min(end, toMs) - Math.max(start, fromMs);
  return overlap > 0 ? Math.round(overlap / 1000) : 0;
}
