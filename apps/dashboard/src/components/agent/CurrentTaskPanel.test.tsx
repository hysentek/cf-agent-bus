import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import CurrentTaskPanel from "./CurrentTaskPanel";
import type { LiveAgent } from "../../lib/activity";

/**
 * #104: one agent can work in several workspaces at once. The panel must show every open
 * task, each labelled with its workspace, and flag cards that have not been updated for 2h+.
 */

const now = Date.parse("2026-11-27T10:00:00Z");

function agent(overrides: Partial<LiveAgent> = {}): LiveAgent {
  return {
    agent_id: "agent-1",
    email: "dev03@example.com",
    name: "dev03",
    description: "",
    capabilities: [],
    connection_status: "ONLINE",
    activity_status: "BUSY",
    transport: "WEBSOCKET",
    last_seen_at: new Date(now).toISOString(),
    current_task: null,
    task_updated_at: new Date(now).toISOString(),
    is_stale: false,
    last_action: null,
    counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
    ...overrides,
  };
}

describe("CurrentTaskPanel (#104 concurrent workspaces)", () => {
  it("renders every open task with its workspace", () => {
    const base = {
      title: "",
      state: "RUNNING" as const,
      started_at: new Date(now - 60_000).toISOString(),
      updated_at: new Date(now - 30_000).toISOString(),
    };
    render(
      <CurrentTaskPanel
        now={now}
        agent={agent({
          current_task: { job_id: "#104-b", title: "HousePlaner fix", state: "RUNNING", started_at: base.started_at, workspace: "HousePlaner" },
          task_updated_at: base.updated_at,
          open_tasks: [
            { ...base, task_id: "t-b", job_id: "#104-b", title: "HousePlaner fix", workspace: "HousePlaner", last_state: "RUNNING" },
            { ...base, task_id: "t-a", job_id: "#103", title: "HysenGeo review", workspace: "HysenGeo", last_state: "BLOCKED", updated_at: new Date(now - 3 * 60 * 60 * 1000).toISOString() },
          ],
          open_task_count: 2,
        })}
      />,
    );
    expect(screen.getByText("Working on 2 tasks")).toBeTruthy();
    expect(screen.getByText("HysenGeo")).toBeTruthy();
    expect(screen.getByText("HousePlaner")).toBeTruthy();
    expect(screen.getByText("HysenGeo review")).toBeTruthy();
    expect(screen.getByText("HousePlaner fix")).toBeTruthy();
    // HysenGeo has not been updated for 3h → stale marker.
    expect(screen.getByText("stale 2h+")).toBeTruthy();
    // last_state is the real API field; the card must render it as the state badge.
    expect(screen.getAllByText("BLOCKED").length).toBeGreaterThan(0);
  });

  it("keeps the single-task layout for one open task", () => {
    render(
      <CurrentTaskPanel
        now={now}
        agent={agent({
          current_task: { job_id: "#103", title: "Single job", state: "RUNNING", started_at: new Date(now - 60_000).toISOString(), workspace: "AgentBus" },
          open_tasks: [{ task_id: "t", job_id: "#103", title: "Single job", state: "RUNNING", started_at: new Date(now - 60_000).toISOString(), workspace: "AgentBus", updated_at: new Date(now).toISOString() }],
          open_task_count: 1,
        })}
      />,
    );
    expect(screen.getByText("Working on")).toBeTruthy();
    expect(screen.getByText("Single job")).toBeTruthy();
  });
});
