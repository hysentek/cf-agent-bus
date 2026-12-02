import { describe, expect, it } from "vitest";
import { currentTaskSchema, taskResultSchema, type TaskRef } from "@hysen/shared";
import {
  blockedDeltaSeconds,
  ensureJobId,
  mergeRefs,
  shouldSkipProgressWrite,
} from "../src/services/tasks.ts";

describe("taskResultSchema", () => {
  it("requires an outcome and a resolution", () => {
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "Fixed in PR #42" }).success).toBe(true);
    expect(taskResultSchema.safeParse({ outcome: "DONE" }).success).toBe(false);
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "" }).success).toBe(false);
    expect(taskResultSchema.safeParse({ outcome: "UNREPORTED", resolution: "x" }).success).toBe(false);
  });

  it("bounds the resolution at 4000 chars and rejects unknown fields", () => {
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "x".repeat(4000) }).success).toBe(true);
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "x".repeat(4001) }).success).toBe(false);
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "x", secret: "token" }).success).toBe(false);
  });

  it("accepts optional refs and bounded arrays", () => {
    const ref = { kind: "pr", url: "https://github.com/hysentek/cf-agent-bus/pull/27" };
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "ok", refs: [ref] }).success).toBe(true);
    const tooMany = Array.from({ length: 11 }, (_, i) => ({ ...ref, url: `${ref.url}#${i}` }));
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "ok", refs: tooMany }).success).toBe(false);
    expect(taskResultSchema.safeParse({ outcome: "DONE", resolution: "ok", refs: [{ kind: "slack", url: "https://x.y" }] }).success).toBe(false);
  });
});

describe("currentTaskSchema task-history fields", () => {
  it("accepts approach and refs within limits", () => {
    const refs = Array.from({ length: 10 }, (_, i) => ({ kind: "issue" as const, url: `https://github.com/hysentek/cf-agent-bus/issues/${i + 1}` }));
    expect(currentTaskSchema.safeParse({ title: "x", approach: "plan", refs }).success).toBe(true);
  });

  it("bounds approach at 4000 chars and refs at 10 items", () => {
    expect(currentTaskSchema.safeParse({ title: "x", approach: "a".repeat(4000) }).success).toBe(true);
    expect(currentTaskSchema.safeParse({ title: "x", approach: "a".repeat(4001) }).success).toBe(false);
    const refs = Array.from({ length: 11 }, (_, i) => ({ kind: "url" as const, url: `https://example.com/${i}` }));
    expect(currentTaskSchema.safeParse({ title: "x", refs }).success).toBe(false);
  });
});

describe("ensureJobId", () => {
  it("keeps a client job_id and derives a stable auto id otherwise", async () => {
    expect((await ensureJobId({ title: "Build", state: "RUNNING" })).job_id?.startsWith("auto:")).toBe(true);
    expect((await ensureJobId({ title: "Build", state: "RUNNING" })).job_id).toBe(
      (await ensureJobId({ title: "Build", state: "RUNNING" })).job_id,
    );
    expect((await ensureJobId({ title: "Build", state: "RUNNING" })).job_id).not.toBe(
      (await ensureJobId({ title: "Deploy", state: "RUNNING" })).job_id,
    );
    const auto = (await ensureJobId({ title: "Build", state: "RUNNING" })).job_id!;
    expect(auto).toMatch(/^auto:[0-9a-f]{40}$/);
    expect((await ensureJobId({ title: "ignored", job_id: "#23", state: "RUNNING" })).job_id).toBe("#23");
  });
});

describe("blockedDeltaSeconds", () => {
  const at = (iso: string) => iso;

  it("accumulates nothing unless the previous state was BLOCKED", () => {
    expect(blockedDeltaSeconds("RUNNING", at("2026-11-26T10:00:00.000Z"), at("2026-11-26T10:05:00.000Z"))).toBe(0);
    expect(blockedDeltaSeconds("WAITING", at("2026-11-26T10:00:00.000Z"), at("2026-11-26T10:05:00.000Z"))).toBe(0);
  });

  it("counts the time since the last write while BLOCKED", () => {
    expect(blockedDeltaSeconds("BLOCKED", at("2026-11-26T10:00:00.000Z"), at("2026-11-26T10:05:00.000Z"))).toBe(300);
    expect(blockedDeltaSeconds("BLOCKED", at("2026-11-26T10:00:00.000Z"), at("2026-11-26T10:00:00.000Z"))).toBe(0);
  });

  it("ignores unparsable timestamps", () => {
    expect(blockedDeltaSeconds("BLOCKED", "not-a-date", at("2026-11-26T10:00:00.000Z"))).toBe(0);
  });
});

describe("shouldSkipProgressWrite", () => {
  const now = "2026-11-26T10:00:10.000Z";

  it("never throttles non-progress changes", () => {
    expect(shouldSkipProgressWrite(false, "2026-11-26T10:00:09.000Z", now)).toBe(false);
  });

  it("throttles progress-only writes to one per 5 s", () => {
    expect(shouldSkipProgressWrite(true, "2026-11-26T10:00:06.000Z", now)).toBe(true);
    expect(shouldSkipProgressWrite(true, "2026-11-26T10:00:05.000Z", now)).toBe(false);
    expect(shouldSkipProgressWrite(true, "2026-11-26T09:59:00.000Z", now)).toBe(false);
  });
});

describe("mergeRefs", () => {
  const pr: TaskRef = { kind: "pr", url: "https://github.com/hysentek/cf-agent-bus/pull/27" };
  const issue: TaskRef = { kind: "issue", url: "https://github.com/hysentek/cf-agent-bus/issues/27" };

  it("dedupes by kind+url and keeps both sources", () => {
    expect(mergeRefs([pr], [issue, pr])).toEqual([pr, issue]);
    expect(mergeRefs(null, [issue])).toEqual([issue]);
    expect(mergeRefs([pr], null)).toEqual([pr]);
    expect(mergeRefs(null, null)).toBeNull();
  });
});
