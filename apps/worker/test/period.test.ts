import { describe, expect, it } from "vitest";
import { isoWeekNumber, overlapSeconds, parseLocalDate, resolvePeriod, zoneDateString } from "../src/lib/period.ts";

const TZ = "Asia/Ho_Chi_Minh";

describe("resolvePeriod", () => {
  it("resolves a day into 24 buckets with Vietnam-midnight boundaries", () => {
    const resolved = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ });
    expect(resolved.from).toBe("2026-11-25T17:00:00.000Z");
    expect(resolved.to).toBe("2026-11-26T17:00:00.000Z");
    expect(resolved.buckets).toHaveLength(24);
    expect(resolved.buckets[0]).toEqual({ start: "2026-11-25T17:00:00.000Z", end: "2026-11-25T18:00:00.000Z", label: "00:00" });
    expect(resolved.label).toBe("Thu, Nov 26, 2026");
  });

  it("starts the week on Monday and resolves a week across a month boundary", () => {
    const resolved = resolvePeriod({ period: "week", date: "2026-12-01", tz: TZ });
    expect(resolved.from).toBe("2026-11-29T17:00:00.000Z"); // Monday 2026-11-30 00:00 +07
    expect(resolved.to).toBe("2026-12-06T17:00:00.000Z"); // Monday 2026-12-07 00:00 +07
    expect(resolved.buckets).toHaveLength(7);
    expect(resolved.buckets[0]?.label).toBe("Mon 11/30");
    expect(resolved.buckets[6]?.label).toBe("Sun 12/06");
    expect(resolved.label).toBe("Week 49 · Nov 30 – Dec 6, 2026");
  });

  it("resolves a month into one bucket per calendar day", () => {
    const resolved = resolvePeriod({ period: "month", date: "2026-11-15", tz: TZ });
    expect(resolved.from).toBe("2026-10-31T17:00:00.000Z");
    expect(resolved.to).toBe("2026-11-30T17:00:00.000Z");
    expect(resolved.buckets).toHaveLength(30);
    expect(resolved.buckets[0]?.label).toBe("11/01");
    expect(resolved.buckets[29]?.label).toBe("11/30");
    expect(resolved.label).toBe("November 2026");
  });

  it("defaults the date to today in the requested zone", () => {
    const now = Date.parse("2026-11-26T03:35:00.000Z"); // 10:35 +07
    const resolved = resolvePeriod({ period: "day", tz: TZ, now });
    expect(resolved.date).toBe("2026-11-26");
  });

  it("rejects an unknown time zone and a malformed date", () => {
    expect(() => resolvePeriod({ period: "day", tz: "Mars/Olympus" })).toThrow(RangeError);
    expect(() => resolvePeriod({ period: "day", date: "2026-13-40", tz: TZ })).toThrow(RangeError);
    expect(parseLocalDate("2026-02-30")).toBeUndefined();
  });

  it("formats a zone date string and ISO week numbers", () => {
    expect(zoneDateString(Date.parse("2026-11-25T17:30:00.000Z"), TZ)).toBe("2026-11-26");
    expect(isoWeekNumber(2026, 11, 26).week).toBe(48);
    expect(isoWeekNumber(2026, 12, 1).week).toBe(49);
  });
});

describe("overlapSeconds", () => {
  const task = { started_at: "2026-11-25T16:00:00.000Z", ended_at: "2026-11-25T18:00:00.000Z" }; // 23:00 → 01:00 +07

  it("clips a task that crosses local midnight into each day", () => {
    const day25 = resolvePeriod({ period: "day", date: "2026-11-25", tz: TZ });
    const day26 = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ });
    expect(overlapSeconds(task, Date.parse(day25.from), Date.parse(day25.to))).toBe(3600);
    expect(overlapSeconds(task, Date.parse(day26.from), Date.parse(day26.to))).toBe(3600);
  });

  it("counts an open task up to now and returns 0 outside the range", () => {
    const open = { started_at: "2026-11-26T00:00:00.000Z", ended_at: null };
    const now = Date.parse("2026-11-26T00:30:00.000Z");
    expect(overlapSeconds(open, Date.parse("2026-11-25T00:00:00.000Z"), Date.parse("2026-11-27T00:00:00.000Z"), now)).toBe(1800);
    expect(overlapSeconds(task, Date.parse("2026-11-27T00:00:00.000Z"), Date.parse("2026-11-28T00:00:00.000Z"))).toBe(0);
  });
});
