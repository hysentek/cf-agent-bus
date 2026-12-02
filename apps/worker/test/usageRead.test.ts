import { describe, expect, it } from "vitest";
import { HttpError } from "../src/lib/http.ts";
import { resolvePeriod } from "../src/lib/period.ts";
import { summarizeUsage } from "../src/services/usage.ts";
import { reconcileUsage, usageRows, usageTableMissing } from "../src/db/usageRead.ts";

const TZ = "Asia/Ho_Chi_Minh";

function row(override: Partial<{
  occurred_at: string;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  reasoning_tokens: number;
  requests: number;
  model: string | null;
}> = {}) {
  return {
    occurred_at: "2026-11-25T17:00:00.000Z", // 26/11 00:00 +07
    input_tokens: 100,
    output_tokens: 50,
    cache_hit_tokens: 40,
    reasoning_tokens: 10,
    requests: 1,
    model: "deepseek-chat" as string | null,
    ...override,
  };
}

function fakeDb(behaviour: { first?: () => Promise<unknown>; all?: () => Promise<{ results: unknown[] }> }): D1Database {
  return {
    prepare: () => ({
      bind: () => ({
        first: behaviour.first ?? (async () => null),
        all: behaviour.all ?? (async () => ({ results: [] })),
      }),
      first: behaviour.first ?? (async () => null),
      all: behaviour.all ?? (async () => ({ results: [] })),
    }),
  } as unknown as D1Database;
}

describe("summarizeUsage (#71)", () => {
  it("counts total_tokens as input + output and never adds cache/reasoning twice", () => {
    const day = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ });
    const { totals } = summarizeUsage([row({ input_tokens: 1200, output_tokens: 300, cache_hit_tokens: 900, reasoning_tokens: 120 })], day);
    expect(totals.total_tokens).toBe(1500);
    expect(totals.input_tokens).toBe(1200);
    expect(totals.output_tokens).toBe(300);
    expect(totals.cache_hit_tokens).toBe(900);
    expect(totals.reasoning_tokens).toBe(120);
    expect(totals.requests).toBe(1);
  });

  it("attributes usage to the local day bucket and splits across midnight", () => {
    const day25 = resolvePeriod({ period: "day", date: "2026-11-25", tz: TZ });
    const day26 = resolvePeriod({ period: "day", date: "2026-11-26", tz: TZ });
    const before = row({ occurred_at: "2026-11-25T16:30:00.000Z", input_tokens: 10, output_tokens: 5 }); // 23:30 +07 on 25/11
    const after = row({ occurred_at: "2026-11-25T17:30:00.000Z", input_tokens: 20, output_tokens: 7 }); // 00:30 +07 on 26/11
    expect(summarizeUsage([before], day25).totals.total_tokens).toBe(15);
    expect(summarizeUsage([before, after], day26).totals.total_tokens).toBe(27);
    expect(summarizeUsage([before, after], day26).buckets[0]?.total_tokens).toBe(27); // 00:00–01:00 +07
  });

  it("groups by_model and ignores rows outside the period", () => {
    const week = resolvePeriod({ period: "week", date: "2026-11-26", tz: TZ });
    const rows = [
      row({ model: "deepseek-chat", input_tokens: 100, output_tokens: 0 }),
      row({ model: "deepseek-chat", input_tokens: 50, output_tokens: 50 }),
      row({ model: "deepseek-reasoner", input_tokens: 10, output_tokens: 90 }),
      row({ model: "deepseek-chat", input_tokens: 999, output_tokens: 999, occurred_at: "2026-10-01T00:00:00.000Z" }),
    ];
    const { totals, by_model } = summarizeUsage(rows, week);
    expect(totals.total_tokens).toBe(300);
    expect(by_model).toEqual([
      { model: "deepseek-chat", total_tokens: 200 },
      { model: "deepseek-reasoner", total_tokens: 100 },
    ]);
  });
});

describe("usage schema guard (#71)", () => {
  it("reports the usage table as missing when sqlite_master has no row", async () => {
    await expect(usageTableMissing(fakeDb({ first: async () => null }))).resolves.toBe(true);
  });

  it("reports the table as present when sqlite_master returns it", async () => {
    await expect(usageTableMissing(fakeDb({ first: async () => ({ name: "agent_usage" }) }))).resolves.toBe(false);
  });

  it("maps 'no such table: agent_usage' to 503 schema_not_ready", async () => {
    const db = fakeDb({
      all: async () => {
        throw new Error("D1_ERROR: no such table: agent_usage: SQLITE_ERROR");
      },
    });
    await expect(usageRows(db, "agent-1", "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z")).rejects.toSatisfy(
      (err: unknown) => err instanceof HttpError && err.status === 503 && (err as HttpError).code === "schema_not_ready",
    );
  });

  it("propagates other D1 errors unchanged", async () => {
    const boom = new Error("D1_ERROR: unavailable");
    const db = fakeDb({
      all: async () => {
        throw boom;
      },
    });
    await expect(usageRows(db, "agent-1", "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z")).rejects.toBe(boom);
  });
});

describe("usage reconcile (#94)", () => {
  it("filters by caller agent_id and report_prefix and returns totals", async () => {
    const binds: unknown[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => {
          binds.push(...args);
          return {
            first: async () => {
              expect(sql).toContain("report_id LIKE");
              return { rows: 2, total_tokens: 26811, input_tokens: 26376, output_tokens: 435, cache_hit_tokens: 12672 };
            },
          };
        },
      }),
    } as unknown as D1Database;
    const result = await reconcileUsage(db, "agent-1", "dsh:session-1:");
    expect(binds).toEqual(["agent-1", "dsh:session-1:%"]);
    expect(result).toEqual({ rows: 2, total_tokens: 26811, input_tokens: 26376, output_tokens: 435, cache_hit_tokens: 12672 });
  });
});
