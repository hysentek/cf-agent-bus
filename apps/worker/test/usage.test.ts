import { describe, expect, it } from "vitest";
import {
  deepSeekUsageSchema,
  mapDeepSeekUsage,
  rawUsageReportSchema,
  usageEntrySchema,
  usageOccurredAtError,
  usageRequestSchema,
} from "@hysen/shared";

const base = {
  report_id: "cmpl-1",
  input_tokens: 100,
  output_tokens: 40,
  occurred_at: "2026-11-26T06:00:00.000Z",
};

describe("usageEntrySchema", () => {
  it("accepts a valid entry and keeps optional defaults out of the parse result", () => {
    const parsed = usageEntrySchema.parse(base);
    expect(parsed.input_tokens).toBe(100);
    expect(parsed.total_tokens).toBeUndefined();
  });

  it("enforces subset rules (cache ≤ input, reasoning ≤ output)", () => {
    expect(usageEntrySchema.safeParse({ ...base, cache_hit_tokens: 101 }).success).toBe(false);
    expect(usageEntrySchema.safeParse({ ...base, reasoning_tokens: 41 }).success).toBe(false);
    expect(usageEntrySchema.safeParse({ ...base, cache_hit_tokens: 100, reasoning_tokens: 40 }).success).toBe(true);
  });

  it("rejects a mismatching total_tokens and accepts the exact sum", () => {
    expect(usageEntrySchema.safeParse({ ...base, total_tokens: 141 }).success).toBe(false);
    expect(usageEntrySchema.safeParse({ ...base, total_tokens: 140 }).success).toBe(true);
  });

  it("rejects unknown fields, negative tokens and bad timestamps", () => {
    expect(usageEntrySchema.safeParse({ ...base, prompt: "secret" }).success).toBe(false);
    expect(usageEntrySchema.safeParse({ ...base, input_tokens: -1 }).success).toBe(false);
    expect(usageEntrySchema.safeParse({ ...base, occurred_at: "yesterday" }).success).toBe(false);
  });
});

describe("DeepSeek raw mapping", () => {
  it("maps prompt/completion/cache/reasoning without double counting", () => {
    const usage = deepSeekUsageSchema.parse({
      prompt_tokens: 1234,
      completion_tokens: 567,
      total_tokens: 1801,
      prompt_cache_hit_tokens: 900,
      completion_tokens_details: { reasoning_tokens: 100 },
    });
    expect(mapDeepSeekUsage(usage)).toEqual({
      input_tokens: 1234,
      output_tokens: 567,
      cache_hit_tokens: 900,
      reasoning_tokens: 100,
    });
  });

  it("accepts {entries} or a raw {usage} report", () => {
    expect(usageRequestSchema.safeParse({ entries: [base] }).success).toBe(true);
    expect(
      usageRequestSchema.safeParse({
        usage: { prompt_tokens: 10, completion_tokens: 5 },
        model: "deepseek-chat",
        occurred_at: "2026-11-26T06:00:00.000Z",
      }).success,
    ).toBe(true);
    expect(rawUsageReportSchema.safeParse({ usage: { prompt_tokens: 10, completion_tokens: 5, prompt: "x" } }).success).toBe(false);
  });
});

describe("usageOccurredAtError", () => {
  const now = Date.parse("2026-11-26T06:00:00.000Z");

  it("accepts now, the past 30 days and small clock skew", () => {
    expect(usageOccurredAtError("2026-11-26T06:00:00.000Z", now)).toBeNull();
    expect(usageOccurredAtError("2026-10-28T06:00:00.000Z", now)).toBeNull();
    expect(usageOccurredAtError("2026-11-26T06:04:00.000Z", now)).toBeNull();
  });

  it("rejects too-old and too-far-future timestamps", () => {
    expect(usageOccurredAtError("2026-10-27T05:59:00.000Z", now)).toContain("older than 30 days");
    expect(usageOccurredAtError("2026-11-26T06:06:00.000Z", now)).toContain("future");
    expect(usageOccurredAtError("not-a-date", now)).toContain("ISO");
  });
});
