import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareSession, dshUsageToEntry, findSessions, summarizeSession } from "./dsh-usage.mjs";

const SID = "session-11111111-2222-3333-4444-555555555555";

function zstdSession(dir, events, name = "session.v4.jsonl.zstd") {
  const jsonl = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
  const file = join(dir, name);
  const result = spawnSync("zstd", ["-q", "-f", "-o", file], { input: jsonl });
  assert.equal(result.status, 0, String(result.stderr));
  return file;
}

function fixtureHome() {
  const home = mkdtempSync(join(tmpdir(), "dsh-usage-"));
  const sessionDir = join(home, "sessions", "--home-test-workspace--", SID);
  mkdirSync(sessionDir, { recursive: true });
  const base = { type: "assistant/message", time: Date.UTC(2026, 10, 26, 6, 0, 0) };
  zstdSession(sessionDir, [
    { type: "session", version: 4, id: SID },
    // 1) no usage -> ignored
    { type: "assistant/message", time: base.time, data: { turn: 1, step: 2 } },
    // 2) real call (golden vector 2) + duplicate stream chunk usage (must be ignored)
    {
      ...base,
      data: {
        turn: 1,
        step: 3,
        message: { id: "msg-a", content: "PROMPT MUST NEVER LEAK" },
        usage: { inputTokens: 1104, outputTokens: 261, cacheReadTokens: 12672, cacheWriteTokens: 0, totalTokens: 14037 },
        stream: [{ chunk: { usage: { inputTokens: 1104, outputTokens: 261, cacheReadTokens: 12672, totalTokens: 14037 } } }],
      },
    },
    // 3) golden vector 1
    {
      type: "assistant/message",
      time: base.time + 60_000,
      data: { turn: 2, step: 1, message: { id: "msg-b" }, usage: { inputTokens: 12524, outputTokens: 250, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 12774 } },
    },
  ]);
  return { home, sessionDir };
}

test("golden vectors from #92 map exactly", () => {
  const first = dshUsageToEntry(SID, {
    time: Date.UTC(2026, 10, 26, 6, 0, 0),
    data: { turn: 2, step: 1, usage: { inputTokens: 12524, outputTokens: 250, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 12774 } },
  });
  assert.deepEqual(
    { input: first.input_tokens, cache: first.cache_hit_tokens, output: first.output_tokens, total: first.total_tokens },
    { input: 12524, cache: 0, output: 250, total: 12774 },
  );

  const second = dshUsageToEntry(SID, {
    time: Date.UTC(2026, 10, 26, 6, 1, 0),
    data: { turn: 1, step: 3, message: { id: "msg-a" }, usage: { inputTokens: 1104, outputTokens: 261, cacheReadTokens: 12672, cacheWriteTokens: 0, totalTokens: 14037 } },
  });
  assert.deepEqual(
    { input: second.input_tokens, cache: second.cache_hit_tokens, output: second.output_tokens, total: second.total_tokens },
    { input: 13776, cache: 12672, output: 261, total: 14037 },
  );
  assert.ok(second.cache_hit_tokens <= second.input_tokens);
  assert.equal(second.report_id, `dsh:${SID}:t1:s3`);
  assert.equal(second.request_id, "msg-a");
  assert.equal(second.provider, "deepseek");
  assert.equal(second.reasoning_tokens, 0);
});

test("fixture session counts one entry per call and ignores duplicate stream usage", () => {
  const { home } = fixtureHome();
  try {
    const sessions = findSessions({ dshHome: home, workspace: "test" });
    assert.equal(sessions.length, 1);
    const summary = summarizeSession(sessions[0]);
    assert.equal(summary.calls, 2);
    assert.equal(summary.mapped_total_tokens, 14037 + 12774);
    assert.equal(summary.dsh_total_tokens, 14037 + 12774);
    const ids = sessions[0].calls.map((call) => call.entry.report_id);
    assert.deepEqual(ids, [`dsh:${SID}:t1:s3`, `dsh:${SID}:t2:s1`]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("scan output never contains message text", () => {
  const { home } = fixtureHome();
  try {
    const result = execFileSync(process.execPath, [new URL("./dsh-usage.mjs", import.meta.url).pathname, "scan", "--dsh-home", home, "--json"], { encoding: "utf8" });
    assert.ok(!result.includes("PROMPT MUST NEVER LEAK"));
    const parsed = JSON.parse(result);
    assert.equal(parsed[0].calls, 2);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("reconcile comparison reports deltas and flags mismatches", () => {
  const log = { sessionId: SID, calls: 2, mapped_total_tokens: 26811 };
  const ok = compareSession(log, { rows: 2, total_tokens: 26811 });
  assert.equal(ok.call_delta, 0);
  assert.equal(ok.total_delta, 0);
  const missing = compareSession(log, { rows: 1, total_tokens: 12774 });
  assert.equal(missing.call_delta, 1);
  assert.notEqual(missing.total_delta, 0);
});
