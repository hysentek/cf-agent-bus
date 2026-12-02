import { describe, expect, it } from "vitest";
import { resolvePeriod } from "../src/lib/period.ts";
import { summarize } from "../src/services/taskHistory.ts";
import { decodeCursor, encodeCursor } from "../src/db/taskHistory.ts";

const TZ = "Asia/Ho_Chi_Minh";
const NOW = Date.parse("2026-11-26T10:00:00.000Z"); // 17:00 +07

function task(override: Partial<{
  task_id: string;
  started_at: string;
  ended_at: string | null;
  outcome: string | null;
  duration_seconds: number | null;
  blocked_seconds: number;
}> = {}) {
  return {
    task_id: "t-1",
    started_at: "2026-11-25T17:00:00.000Z", // 26/11 00:00 +07
    ended_at: null as string | null,
    outcome: null as string | null,
    duration_seconds: null as number | null,
    blocked_seconds: 0,
    ...override,
  };
}

describe("summarize", () => {
  it("counts worked/started/done/failed/in_progress and clips active seconds", () => {
    const day = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ, now: NOW });
    const tasks = [
      task({ task_id: "a", started_at: "2026-11-25T18:00:00.000Z", ended_at: "2026-11-25T19:00:00.000Z", outcome: "DONE", duration_seconds: 3600 }),
      task({ task_id: "b", started_at: "2026-11-25T20:00:00.000Z", ended_at: "2026-11-25T21:00:00.000Z", outcome: "FAILED", duration_seconds: 3600 }),
      task({ task_id: "c", started_at: "2026-11-26T02:00:00.000Z", ended_at: null, outcome: null, blocked_seconds: 600 }),
      // ended before the period: intersects nothing
      task({ task_id: "d", started_at: "2026-11-24T02:00:00.000Z", ended_at: "2026-11-24T03:00:00.000Z", outcome: "DONE" }),
    ];
    const { totals } = summarize(tasks, day, NOW);
    expect(totals.worked).toBe(3);
    expect(totals.started).toBe(3);
    expect(totals.done).toBe(1);
    expect(totals.failed).toBe(1);
    expect(totals.in_progress).toBe(1);
    expect(totals.blocked_seconds).toBe(600);
    expect(totals.active_seconds).toBe(3600 + 3600 + 8 * 3600); // c ran 02:00→10:00Z (8h)
    expect(totals.avg_done_seconds).toBe(3600);
  });

  it("splits a task that crosses local midnight into each day's buckets", () => {
    // 23:30 +07 on 25/11 → 00:30 +07 on 26/11
    const crossing = task({ task_id: "x", started_at: "2026-11-25T16:30:00.000Z", ended_at: "2026-11-25T17:30:00.000Z", outcome: "DONE" });
    const day25 = resolvePeriod({ period: "day", date: "2026-11-25", tz: TZ, now: NOW });
    const day26 = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ, now: NOW });
    const first = summarize([crossing], day25, NOW);
    const second = summarize([crossing], day26, NOW);
    expect(first.buckets[23]?.active_seconds).toBe(1800); // 23:00–24:00 +07 on 25/11
    expect(first.buckets[23]?.worked).toBe(1);
    expect(second.buckets[0]?.active_seconds).toBe(1800); // 00:00–01:00 +07 on 26/11
    expect(second.buckets[0]?.worked).toBe(1);
    expect(second.totals.active_seconds).toBe(1800); // clipped to the day
    expect(first.totals.active_seconds + second.totals.active_seconds).toBe(3600);
  });

  it("returns null average when nothing was done in the period", () => {
    const week = resolvePeriod({ period: "week", date: "2026-11-26", tz: TZ, now: NOW });
    const { totals } = summarize([task({ task_id: "open" })], week, NOW);
    expect(totals.done).toBe(0);
    expect(totals.avg_done_seconds).toBeNull();
  });
});

describe("cursor", () => {
  it("round-trips a (started_at, task_id) cursor", () => {
    const encoded = encodeCursor({ started_at: "2026-11-26T02:00:00.000Z", task_id: "task-9" });
    expect(decodeCursor(encoded)).toEqual({ startedAt: "2026-11-26T02:00:00.000Z", taskId: "task-9" });
  });

  it("rejects malformed cursors instead of paging from the start", () => {
    expect(decodeCursor(undefined)).toBeUndefined();
    expect(decodeCursor("")).toBeUndefined();
    expect(decodeCursor("bm90LWEtY3Vyc29y")).toBeUndefined(); // "not-a-cursor"
    expect(decodeCursor(Buffer.from("2026-11-26T02:00:00.000Z|", "utf8").toString("base64url"))).toBeUndefined();
  });
});
