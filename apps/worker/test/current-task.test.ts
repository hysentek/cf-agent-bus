import { describe, expect, it } from "vitest";
import { currentTaskSchema, heartbeatSchema, setActivitySchema, type CurrentTask } from "@hysen/shared";
import { applyStartedAt, classifyActivity, parseStoredTask, shouldBroadcastActivity } from "../src/lib/activity.ts";

const T0 = "2026-11-25T09:00:00.000Z";

function task(input: Partial<CurrentTask> & { title: string }): CurrentTask {
  return currentTaskSchema.parse(input);
}

describe("currentTaskSchema", () => {
  it("fills the job state default", () => {
    const parsed = currentTaskSchema.parse({ title: "Build release" });
    expect(parsed.state).toBe("RUNNING");
    expect(parsed.started_at).toBeUndefined();
  });

  it("accepts a full job and trims strings", () => {
    const parsed = currentTaskSchema.parse({
      job_id: " build-42 ",
      title: " Build release ",
      detail: "tag v1",
      state: "BLOCKED",
      progress: 40,
      room_id: "ops",
      started_at: T0,
    });
    expect(parsed.job_id).toBe("build-42");
    expect(parsed.title).toBe("Build release");
    expect(parsed.progress).toBe(40);
  });

  it("rejects unknown fields, empty titles and out-of-range progress", () => {
    // current_task is public to every agent, so unknown/secret fields must not pass through.
    expect(currentTaskSchema.safeParse({ title: "x", secret: "token" }).success).toBe(false);
    expect(currentTaskSchema.safeParse({ title: "   " }).success).toBe(false);
    expect(currentTaskSchema.safeParse({ title: "x", progress: 101 }).success).toBe(false);
    expect(currentTaskSchema.safeParse({ title: "x", progress: -1 }).success).toBe(false);
    expect(currentTaskSchema.safeParse({ title: "x", state: "DONE" }).success).toBe(false);
  });
});

describe("activity request schemas", () => {
  it("accepts current_task on heartbeats and null to clear it", () => {
    expect(heartbeatSchema.safeParse({ current_task: { title: "Build" } }).success).toBe(true);
    expect(heartbeatSchema.safeParse({ current_task: null }).success).toBe(true);
    expect(heartbeatSchema.safeParse({ current_task: { title: "" } }).success).toBe(false);
  });

  it("/me/activity requires at least one field and rejects unknown keys", () => {
    expect(setActivitySchema.safeParse({}).success).toBe(false);
    expect(setActivitySchema.safeParse({ activity_status: "BUSY" }).success).toBe(true);
    expect(setActivitySchema.safeParse({ current_task: null }).success).toBe(true);
    expect(setActivitySchema.safeParse({ activity_status: "BUSY", extra: true }).success).toBe(false);
    expect(setActivitySchema.safeParse({ activity_status: "DONE" }).success).toBe(false);
  });
});

describe("applyStartedAt", () => {
  it("keeps started_at while the same job_id is reported", () => {
    const previous = task({ job_id: "j1", title: "Build", started_at: T0 });
    const next = applyStartedAt(previous, task({ job_id: "j1", title: "Build", progress: 50 }), "2026-11-25T10:00:00.000Z");
    expect(next.started_at).toBe(T0);
  });

  it("uses the client started_at for a new job, or now when omitted", () => {
    const previous = task({ job_id: "j1", title: "Build", started_at: T0 });
    expect(applyStartedAt(previous, task({ job_id: "j2", title: "Deploy", started_at: "2026-11-25T11:00:00.000Z" }), "2026-11-25T12:00:00.000Z").started_at).toBe(
      "2026-11-25T11:00:00.000Z",
    );
    expect(applyStartedAt(previous, task({ job_id: "j2", title: "Deploy" }), "2026-11-25T12:00:00.000Z").started_at).toBe(
      "2026-11-25T12:00:00.000Z",
    );
  });

  it("matches on title when the client sends no job_id", () => {
    const previous = task({ title: "Build", started_at: T0 });
    expect(applyStartedAt(previous, task({ title: "Build", progress: 10 }), "2026-11-25T12:00:00.000Z").started_at).toBe(T0);
    expect(applyStartedAt(previous, task({ title: "Deploy" }), "2026-11-25T12:00:00.000Z").started_at).toBe(
      "2026-11-25T12:00:00.000Z",
    );
  });
});

describe("classifyActivity", () => {
  const build = task({ job_id: "j1", title: "Build", started_at: T0, progress: 10 });

  it("reports no change for a repeated identical heartbeat", () => {
    const change = classifyActivity("BUSY", "BUSY", build, build);
    expect(change).toEqual({ activityChanged: false, jobChanged: false, progressOnly: false, meaningful: false });
  });

  it("treats progress-only updates as throttled, non-logged changes", () => {
    const change = classifyActivity("BUSY", "BUSY", build, { ...build, progress: 40 });
    expect(change.jobChanged).toBe(true);
    expect(change.progressOnly).toBe(true);
    expect(change.meaningful).toBe(false);
  });

  it("treats title/state/detail/room changes as meaningful job changes", () => {
    expect(classifyActivity("BUSY", "BUSY", build, { ...build, title: "Deploy" }).meaningful).toBe(true);
    expect(classifyActivity("BUSY", "BUSY", build, { ...build, state: "BLOCKED" }).progressOnly).toBe(false);
    expect(classifyActivity("BUSY", "BUSY", build, { ...build, detail: "retry" }).progressOnly).toBe(false);
    expect(classifyActivity("BUSY", "BUSY", build, { ...build, room_id: "ops" }).progressOnly).toBe(false);
  });

  it("detects activity changes and clearing the job", () => {
    expect(classifyActivity("IDLE", "BUSY", build, build).activityChanged).toBe(true);
    const cleared = classifyActivity("BUSY", "BUSY", build, null);
    expect(cleared.jobChanged).toBe(true);
    expect(cleared.progressOnly).toBe(false);
    expect(cleared.meaningful).toBe(true);
  });
});

describe("activity broadcast throttle", () => {
  it("allows the first event and then at most one per 5 s window", () => {
    expect(shouldBroadcastActivity(undefined, 1_000)).toBe(true);
    expect(shouldBroadcastActivity(1_000, 5_999)).toBe(false);
    expect(shouldBroadcastActivity(1_000, 6_000)).toBe(true);
  });
});

describe("parseStoredTask", () => {
  it("parses valid JSON and ignores corrupt/legacy rows", () => {
    expect(parseStoredTask(JSON.stringify({ title: "Build", state: "RUNNING" }))?.title).toBe("Build");
    expect(parseStoredTask("{not json")).toBeNull();
    expect(parseStoredTask(null)).toBeNull();
    expect(parseStoredTask(JSON.stringify({ title: "" }))).toBeNull();
  });
});
