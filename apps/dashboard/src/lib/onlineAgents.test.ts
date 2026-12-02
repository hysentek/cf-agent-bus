import { describe, expect, it, vi } from "vitest";
import { ONLINE_AGENTS_QUERY, loadOnlineAgents, onlineAgentsUrl, pickOnlineAgents } from "./onlineAgents";
import type { ActivityLiveResult, LiveAgent } from "./activity";

/**
 * Regression tests for #93: the dialog used to interpolate the apiPaths *function* and then read the wrong field.
 * These exercise the real loader with an injected request, so the URL and the envelope handling are both asserted.
 */

const agent = (overrides: Partial<LiveAgent> & Pick<LiveAgent, "agent_id" | "email">): LiveAgent => ({
  name: overrides.name ?? overrides.email,
  description: "",
  capabilities: [],
  connection_status: "ONLINE",
  activity_status: "IDLE",
  transport: "WEBSOCKET",
  last_seen_at: new Date().toISOString(),
  current_task: null,
  task_updated_at: null,
  is_stale: false,
  last_action: null,
  counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
  ...overrides,
});

const liveEnvelope: ActivityLiveResult = {
  summary: { total: 3, online: 2, busy: 1, idle: 1, offline: 1 },
  agents: [
    agent({ agent_id: "a-1", email: "research@example.com", name: "Research Agent" }),
    agent({ agent_id: "a-2", email: "docs@example.com", name: "Docs Agent", activity_status: "BUSY" }),
    agent({ agent_id: "a-3", email: "relay@example.com", name: "Email Relay", connection_status: "OFFLINE" }),
  ],
};

describe("loadOnlineAgents (#93)", () => {
  it("requests the documented URL, exactly once, and unwraps result.agents", async () => {
    const request = vi.fn(async (_path: string) => liveEnvelope);
    const rows = await loadOnlineAgents({ request });

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(onlineAgentsUrl());
    // The exact path from the DoD — a function interpolated into a template literal produced garbage here before.
    expect(request.mock.calls[0]?.[0]).toBe("/api/v1/activity/live?status=ONLINE&limit=100");
    expect(ONLINE_AGENTS_QUERY).toBe("?status=ONLINE&limit=100");
    // Offline agents are not offered, online ones keep their order-insensitive identity.
    expect(rows.map((row) => row.agent_id)).toEqual(["a-2", "a-1"]);
  });

  it("never includes the signed-in admin", async () => {
    const rows = await loadOnlineAgents({ request: async () => liveEnvelope, excludeAgentId: "a-1" });
    expect(rows.map((row) => row.agent_id)).toEqual(["a-2"]);
  });

  it("mock mode goes through the same mapping instead of returning a hand-made list", async () => {
    const request = vi.fn(async (_path: string) => {
      throw new Error("mock mode must not hit the network");
    });
    const rows = await loadOnlineAgents({ mock: true, request });
    expect(request).not.toHaveBeenCalled();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.connection_status === "ONLINE")).toBe(true);
  });

  it("tolerates a malformed payload rather than throwing on undefined", () => {
    expect(pickOnlineAgents(null)).toEqual([]);
    expect(pickOnlineAgents({} as ActivityLiveResult)).toEqual([]);
    expect(pickOnlineAgents({ agents: undefined } as unknown as ActivityLiveResult)).toEqual([]);
  });
});
