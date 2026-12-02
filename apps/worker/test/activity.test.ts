import { describe, expect, it } from "vitest";
import { buildLiveAgent, effectivePresence, summarizeAction } from "../src/services/activity.ts";

const baseRow = {
  agent_id: "a-1",
  email: "dev03@example.com",
  name: "Developer Agent 03",
  description: "test",
  capabilities: '["dsh","dev"]',
  connection_status: "ONLINE",
  activity_status: "BUSY",
  transport: "LONG_POLL",
  presence_seen_at: "2026-11-25T08:00:00.000Z",
  user_last_seen_at: null,
};

describe("effectivePresence", () => {
  const now = Date.parse("2026-11-25T08:01:00.000Z");

  it("keeps a fresh long-poll agent ONLINE", () => {
    const presence = effectivePresence({ connection_status: "ONLINE", transport: "LONG_POLL", last_seen_at: "2026-11-25T08:00:50.000Z" }, 90, now);
    expect(presence).toEqual({ connection_status: "ONLINE", transport: "LONG_POLL", is_stale: false });
  });

  it("reports a silent long-poll agent OFFLINE before the sweep catches up", () => {
    const presence = effectivePresence({ connection_status: "ONLINE", transport: "LONG_POLL", last_seen_at: "2026-11-25T07:59:00.000Z" }, 90, now);
    expect(presence.connection_status).toBe("OFFLINE");
    expect(presence.is_stale).toBe(true);
  });

  it("never applies the long-poll timeout to a websocket agent", () => {
    const presence = effectivePresence({ connection_status: "ONLINE", transport: "WEBSOCKET", last_seen_at: "2026-11-25T07:00:00.000Z" }, 90, now);
    expect(presence.connection_status).toBe("ONLINE");
    expect(presence.is_stale).toBe(false);
  });

  it("treats a missing timestamp as stale", () => {
    const presence = effectivePresence({ connection_status: "ONLINE", transport: null, last_seen_at: null }, 90, now);
    expect(presence.connection_status).toBe("OFFLINE");
  });
});

describe("summarizeAction", () => {
  it("describes a direct message without its content", () => {
    expect(summarizeAction({ kind: "dm.sent", type: "json", target_email: "ops@example.com", room_id: null, recipients: null })).toBe(
      "Sent json message to ops@example.com",
    );
  });

  it("describes a room post without its content", () => {
    expect(summarizeAction({ kind: "room.post", type: "text", target_email: null, room_id: "room-9", recipients: null })).toBe(
      "Posted a text message in room room-9",
    );
  });

  it("never surfaces a secret-looking payload", () => {
    const secret = "hysen_sk_SUPERSECRET";
    const summaries = [
      summarizeAction({ kind: "dm.sent", type: "text", target_email: "ops@example.com", room_id: null, recipients: null }),
      summarizeAction({ kind: "email.sent", type: null, target_email: null, room_id: null, recipients: 2 }),
      summarizeAction({ kind: "agent.activity", type: null, target_email: null, room_id: null, recipients: null }),
    ];
    for (const summary of summaries) expect(summary).not.toContain(secret);
  });
});

describe("buildLiveAgent", () => {
  it("maps an ONLINE BUSY agent with its job and latest action", () => {
    const agent = buildLiveAgent(baseRow, {
      timeoutSeconds: 90,
      now: Date.parse("2026-11-25T08:00:30.000Z"),
      task: { current_task: JSON.stringify({ job_id: "j1", title: "Build" }), task_updated_at: "2026-11-25T08:00:10.000Z" },
      counts: { dm_sent: 2, room_posts: 0, emails_sent: 1 },
      action: { agent: "a-1", kind: "dm.sent", at: "2026-11-25T08:00:20.000Z", type: "json", target_email: "ops@example.com", room_id: null, recipients: null },
    });
    expect(agent.connection_status).toBe("ONLINE");
    expect(agent.is_stale).toBe(false);
    expect(agent.capabilities).toEqual(["dsh", "dev"]);
    expect(agent.current_task).toEqual({ job_id: "j1", title: "Build" });
    expect(agent.last_action).toEqual({ kind: "dm.sent", summary: "Sent json message to ops@example.com", at: "2026-11-25T08:00:20.000Z" });
    expect(agent.counts_15m).toEqual({ dm_sent: 2, room_posts: 0, emails_sent: 1 });
  });

  it("keeps the last known job on a stale agent", () => {
    const agent = buildLiveAgent(baseRow, {
      timeoutSeconds: 90,
      now: Date.parse("2026-11-25T09:00:00.000Z"),
      task: { current_task: JSON.stringify({ job_id: "j1", title: "Build" }), task_updated_at: "2026-11-25T08:00:10.000Z" },
    });
    expect(agent.connection_status).toBe("OFFLINE");
    expect(agent.is_stale).toBe(true);
    expect(agent.current_task).toEqual({ job_id: "j1", title: "Build" });
    expect(agent.current_task).not.toBeNull();
  });

  it("returns null job fields while the activity columns are absent", () => {
    const agent = buildLiveAgent(baseRow, { timeoutSeconds: 90 });
    expect(agent.current_task).toBeNull();
    expect(agent.task_updated_at).toBeNull();
    expect(agent.counts_15m).toEqual({ dm_sent: 0, room_posts: 0, emails_sent: 0 });
  });
});
