import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import AgentCard from "./AgentCard";
import type { LiveAgent } from "../../lib/activity";

/**
 * #104 chip regression: a leader merge once dropped the `+N more` marker from the card.
 * The chip must appear only when several tasks are open, and never for a single job.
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
    current_task: { job_id: "#104", title: "Concurrent tasks", state: "RUNNING", started_at: new Date(now - 60_000).toISOString(), workspace: "AgentBus" },
    task_updated_at: new Date(now).toISOString(),
    is_stale: false,
    last_action: null,
    counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
    open_tasks: [],
    open_task_count: 1,
    ...overrides,
  };
}

describe("AgentCard concurrent-task chip (#104)", () => {
  it("shows +N more when several tasks are open", () => {
    render(<AgentCard agent={agent({ open_task_count: 3 })} now={now} onMessage={() => {}} />);
    expect(screen.getByText("+2 more")).toBeTruthy();
  });

  it("hides the chip for a single task", () => {
    render(<AgentCard agent={agent({ open_task_count: 1 })} now={now} onMessage={() => {}} />);
    expect(screen.queryByText(/more$/)).toBeNull();
  });
});
