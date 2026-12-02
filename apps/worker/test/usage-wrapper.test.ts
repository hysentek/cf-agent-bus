import { describe, expect, it } from "vitest";

// Plain ESM helper (no type declarations) — imported dynamically so the worker tsconfig stays strict.
// @ts-ignore - tools/usage/hysen-usage.mjs has no .d.ts by design
const usage = await import("../../../tools/usage/hysen-usage.mjs");
const { createUsageReporter, installUsageReporting } = usage as {
  createUsageReporter: (options: Record<string, unknown>) => {
    recordResponse: (response: unknown, extra?: Record<string, unknown>) => unknown;
    flush: () => Promise<{ accepted?: number; duplicates?: number } | null>;
    install: (client: unknown) => unknown;
    pending: number;
  };
  installUsageReporting: (client: unknown, reporter: unknown) => unknown;
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function reporterWith(fetchImpl: unknown, overrides: Record<string, unknown> = {}) {
  return createUsageReporter({
    base: "http://localhost:8787",
    key: "hysen_sk_test",
    flushMs: 5,
    fetchImpl,
    logger: { warn: () => undefined },
    ...overrides,
  });
}

const deepseekResponse = {
  id: "cmpl-abc",
  model: "deepseek-chat",
  usage: {
    prompt_tokens: 120,
    completion_tokens: 30,
    prompt_cache_hit_tokens: 100,
    completion_tokens_details: { reasoning_tokens: 10 },
  },
};

describe("hysen-usage (Node wrapper)", () => {
  it("reports input/output/cache/reasoning from a non-streaming response", async () => {
    const calls: { url: string; body: any }[] = [];
    const reporter = reporterWith(async (url: string, init: any) => {
      calls.push({ url, body: JSON.parse(init.body) });
      return jsonResponse({ success: true, result: { accepted: 1, duplicates: 0 } });
    });
    const client = { chat: { completions: { create: async () => deepseekResponse } } };
    installUsageReporting(client, reporter);
    await (client.chat.completions.create as any)({ model: "deepseek-chat", messages: [] });
    const result = await reporter.flush();
    expect(result).toEqual({ accepted: 1, duplicates: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("http://localhost:8787/api/v1/me/usage");
    expect(calls[0]!.body.entries[0]).toMatchObject({
      report_id: "cmpl-abc",
      request_id: "cmpl-abc",
      model: "deepseek-chat",
      input_tokens: 120,
      output_tokens: 30,
      cache_hit_tokens: 100,
      reasoning_tokens: 10,
    });
  });

  it("forces stream_options.include_usage and reports the final chunk", async () => {
    let seen: any = null;
    const calls: any[] = [];
    const reporter = reporterWith(async (_url: string, init: any) => {
      calls.push(JSON.parse(init.body));
      return jsonResponse({ success: true, result: { accepted: 1, duplicates: 0 } });
    });
    async function* stream() {
      yield { id: "cmpl-s", choices: [{ delta: { content: "hi" } }] };
      yield { id: "cmpl-s", choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } };
    }
    const client = {
      chat: {
        completions: {
          create: async (params: any) => {
            seen = params;
            return stream();
          },
        },
      },
    };
    installUsageReporting(client, reporter);
    const iterable = (await (client.chat.completions.create as any)({ model: "deepseek-chat", stream: true })) as AsyncIterable<unknown>;
    const chunks: unknown[] = [];
    for await (const chunk of iterable) chunks.push(chunk);
    expect(chunks).toHaveLength(2);
    expect(seen.stream_options.include_usage).toBe(true);
    await reporter.flush();
    expect(calls[0]!.entries[0]).toMatchObject({ report_id: "cmpl-s", input_tokens: 7, output_tokens: 3 });
  });

  it("never throws when the transport fails and keeps a bounded retry buffer", async () => {
    const reporter = reporterWith(async () => {
      throw new Error("offline");
    });
    reporter.recordResponse(deepseekResponse);
    expect(await reporter.flush()).toBeNull();
    expect(reporter.pending).toBe(1);
  });

  it("ignores responses without usage", () => {
    const reporter = reporterWith(async () => jsonResponse({ success: true, result: { accepted: 0, duplicates: 0 } }));
    expect(reporter.recordResponse({ id: "x" })).toBeNull();
    expect(reporter.pending).toBe(0);
  });
});
