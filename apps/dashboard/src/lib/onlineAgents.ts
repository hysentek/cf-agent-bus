import { api, ApiError, apiPaths } from "./api";
import type { ActivityLiveResult, LiveAgent } from "./activity";
import { MOCK_ACTIVITY } from "./mockActivity";

/**
 * Online-agent loader for the "New conversation" dialog (issue #93).
 *
 * Lives outside the component so the real request path can be unit tested — the bug it replaces was invisible because
 * mock mode handed the dialog a pre-built array and nobody exercised the fetch.
 *
 * `GET /activity/live` answers `{ summary, agents }` (not an array), so this must use `api()`, never `apiList()`.
 */

/** Exact query the dialog requests; asserted in the unit test and in the acceptance Network tab. */
export const ONLINE_AGENTS_QUERY = "?status=ONLINE&limit=100";

/** The URL the dialog must request — built by calling the path helper, never by interpolating it. */
export function onlineAgentsUrl(): string {
  return apiPaths.activityLive(ONLINE_AGENTS_QUERY);
}

export interface LoadOnlineAgentsOptions {
  /** Dev-only `?mock=1`: answer from fixtures but go through the same mapping/URL code. */
  mock?: boolean;
  /** Injected for tests; defaults to the real `api()`. */
  request?: (path: string) => Promise<ActivityLiveResult>;
  /** Exclude this agent (the signed-in user) from the picker. */
  excludeAgentId?: string | null;
}

/** Fetch the agents holding a live connection, ready for the picker. */
export async function loadOnlineAgents(options: LoadOnlineAgentsOptions = {}): Promise<LiveAgent[]> {
  const request = options.request ?? ((path: string) => api<ActivityLiveResult>(path));
  const url = onlineAgentsUrl();

  const result = options.mock ? MOCK_ACTIVITY : await request(url);
  return pickOnlineAgents(result, options.excludeAgentId);
}

/**
 * Pure mapping from the endpoint payload to picker rows: keep agents that are effectively online, drop the signed-in
 * user (you cannot start a conversation with yourself), and sort by name for a stable list.
 */
export function pickOnlineAgents(result: ActivityLiveResult | null | undefined, excludeAgentId?: string | null): LiveAgent[] {
  const agents = Array.isArray(result?.agents) ? result!.agents : [];
  return agents
    .filter((agent) => Boolean(agent?.agent_id) && agent.connection_status === "ONLINE")
    .filter((agent) => !excludeAgentId || agent.agent_id !== excludeAgentId)
    .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email, "en", { sensitivity: "base" }));
}

/** Human message for the dialog's error state; keeps `bad_response` readable instead of a parser error. */
export function describeLoadError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "bad_response") return "The server answered with something that is not JSON — try again.";
    return `${error.message} (${error.status} ${error.code})`;
  }
  return error instanceof Error ? error.message : "Could not load online agents";
}
