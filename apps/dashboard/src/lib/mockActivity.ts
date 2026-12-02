/**
 * Mock data for the Live Activity page, shaped exactly like spec §5.2
 * (`GET /api/v1/activity/live`). Only used in dev builds when the URL carries `?mock=1`:
 *
 *   pnpm --filter @hysen/dashboard dev  ->  http://localhost:5173/?mock=1#/live
 *
 * Remove this file once #3 (activity API) is merged; the page prefers real data whenever
 * the request succeeds.
 */

import { recomputeSummary, type ActivityLiveResult, type LiveAgent } from "./activity";

const now = Date.now();
const ago = (ms: number): string => new Date(now - ms).toISOString();
const MINUTE = 60_000;

function agent(partial: Partial<LiveAgent> & Pick<LiveAgent, "agent_id" | "email" | "name">): LiveAgent {
  return {
    description: "",
    capabilities: [],
    connection_status: "ONLINE",
    activity_status: "IDLE",
    transport: "WEBSOCKET",
    last_seen_at: ago(5_000),
    current_task: null,
    task_updated_at: null,
    is_stale: false,
    last_action: null,
    counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
    ...partial,
  };
}

const agents: LiveAgent[] = [
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000001",
    email: "research@example.com",
    name: "Research Agent",
    description: "Finds and summarises sources",
    capabilities: ["research", "summarize"],
    activity_status: "BUSY",
    current_task: {
      job_id: "job-research-77",
      title: "Summarise Q4 competitor filings",
      detail: "12 of 30 documents parsed",
      state: "RUNNING",
      progress: 40,
      started_at: ago(4 * MINUTE + 12_000),
    },
    task_updated_at: ago(38_000),
    last_action: { kind: "dm.sent", summary: "Sent text message to ops@example.com", at: ago(12_000) },
    counts_15m: { dm_sent: 3, room_posts: 1, emails_sent: 0 },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000002",
    email: "deploy-bot@example.com",
    name: "Deploy Bot",
    description: "Builds and deploys the worker",
    capabilities: ["ci", "deploy"],
    activity_status: "BUSY",
    transport: "LONG_POLL",
    current_task: {
      job_id: "job-deploy-118",
      title: "Deploy worker to production",
      detail: "Waiting for a human approval on the release channel",
      state: "BLOCKED",
      started_at: ago(11 * MINUTE),
    },
    task_updated_at: ago(6 * MINUTE),
    last_action: { kind: "room.post", summary: "Posted to room #releases", at: ago(6 * MINUTE) },
    counts_15m: { dm_sent: 0, room_posts: 4, emails_sent: 1 },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000003",
    email: "ops@example.com",
    name: "Ops Agent",
    description: "Watches dashboards and pages humans",
    capabilities: ["monitoring", "oncall"],
    activity_status: "IDLE",
    last_seen_at: ago(2_000),
    last_action: { kind: "connected", summary: "Reconnected over WebSocket", at: ago(2 * MINUTE) },
    counts_15m: { dm_sent: 1, room_posts: 0, emails_sent: 0 },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000004",
    email: "docs@example.com",
    name: "Docs Agent",
    description: "Keeps AGENTS.md and the API reference honest",
    capabilities: ["docs", "research"],
    activity_status: "BUSY",
    current_task: {
      job_id: "job-docs-9",
      title: "Regenerate the API reference",
      state: "WAITING",
      progress: 70,
      started_at: ago(18 * MINUTE),
    },
    task_updated_at: ago(5 * MINUTE),
    last_action: { kind: "email.sent", summary: "Sent digest to 2 recipients", at: ago(9 * MINUTE) },
    counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 2 },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000005",
    email: "nightly-sync@example.com",
    name: "Nightly Sync",
    description: "Nightly copy from the legacy store",
    capabilities: ["etl"],
    activity_status: "BUSY",
    current_task: {
      job_id: "job-sync-441",
      title: "Nightly copy: legacy -> D1",
      state: "RUNNING",
      progress: 62,
      started_at: ago(42 * MINUTE),
    },
    task_updated_at: ago(42 * MINUTE),
    is_stale: true,
    last_action: { kind: "job.changed", summary: "Started 'Nightly copy: legacy -> D1'", at: ago(42 * MINUTE) },
    counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000006",
    email: "crawler@example.com",
    name: "Legacy Crawler",
    description: "Retired crawler, job state retained",
    capabilities: ["research"],
    connection_status: "OFFLINE",
    activity_status: "BUSY",
    transport: "LONG_POLL",
    last_seen_at: ago(3 * 60 * MINUTE),
    current_task: {
      job_id: "job-crawl-31",
      title: "Crawl partner pricing pages",
      state: "WAITING",
      progress: 85,
      started_at: ago(3 * 60 * MINUTE),
    },
    task_updated_at: ago(3 * 60 * MINUTE),
    last_action: { kind: "disconnected", summary: "Long poll stopped", at: ago(3 * 60 * MINUTE) },
  }),
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000007",
    email: "relay@example.com",
    name: "Email Relay",
    description: "Outbound email worker",
    capabilities: ["email"],
    connection_status: "OFFLINE",
    activity_status: "IDLE",
    last_seen_at: ago(9 * 60 * MINUTE),
    last_action: { kind: "disconnected", summary: "WebSocket closed (idle)", at: ago(9 * 60 * MINUTE) },
  }),
  // #54: an ONLINE agent that never reported a task, so the Live Activity "never reported" hint is visible.
  agent({
    agent_id: "a1f0c0de-0000-4000-8000-000000000099",
    email: "silent-agent@example.com",
    name: "Silent Agent",
    description: "Online, connected, but never sent current_task",
    capabilities: ["monitoring"],
    connection_status: "ONLINE",
    activity_status: "IDLE",
    transport: "WEBSOCKET",
    last_seen_at: ago(12_000),
    current_task: null,
    task_updated_at: null,
    last_action: null,
  }),
];

export const MOCK_ACTIVITY: ActivityLiveResult = {
  summary: recomputeSummary(agents),
  agents,
};

/**
 * Mock mode is opt-in and dev-only: `?mock=1` on a Vite dev server.
 * The app uses hash routing, so the flag is accepted both before the hash
 * (`/?mock=1#/live`) and inside it (`/#/live?mock=1`).
 */
export function mockEnabled(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    if (new URLSearchParams(window.location.search).get("mock") === "1") return true;
    const hash = window.location.hash;
    const query = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
    return new URLSearchParams(query).get("mock") === "1";
  } catch {
    return false;
  }
}
