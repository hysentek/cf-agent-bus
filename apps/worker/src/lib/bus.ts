import type { Env } from "../env.ts";
import { getBus } from "../env.ts";
import type { CurrentTask } from "@hysen/shared";

async function busPost<T>(env: Env, path: string, body: unknown): Promise<T> {
  const stub = getBus(env);
  const res = await stub.fetch(`https://bus${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`bus ${path} failed with ${res.status}`);
  return (await res.json()) as T;
}

export function deliverToAgent(env: Env, agentId: string, event: unknown) {
  return busPost<{ delivered: boolean; transport: string | null }>(env, "/deliver", { agentId, event });
}

export function broadcastEvent(env: Env, event: unknown) {
  return busPost<{ recipients: number }>(env, "/broadcast", { event });
}

/**
 * Broadcast an `agent.activity` event. Progress-only changes are throttled by the
 * Bus Durable Object to one event per agent per window (spec #1 §5.1).
 */
export function broadcastActivity(env: Env, agentId: string, event: unknown, progressOnly = false) {
  return busPost<{ recipients: number }>(env, "/broadcast", {
    event,
    progressOnly,
    throttleKey: agentId,
    snapshotAgentId: agentId,
  });
}

/**
 * Broadcast an `agent.task` completion event with a fresh agent snapshot
 * (epic #26 §4.3). Not throttled: one event per closed task.
 */
export function broadcastTask(env: Env, agentId: string, event: unknown) {
  return busPost<{ recipients: number }>(env, "/broadcast", { event, snapshotAgentId: agentId });
}

/** Queue an `agent.usage` delta; the DO coalesces and broadcasts at most once per 10 s. */
/** Deliver several frames to one agent's connections in a single DO call (bulk read). */
export function deliverMany(env: Env, agentId: string, events: unknown[]) {
  return busPost<{ delivered: number }>(env, "/deliver-many", { agentId, events });
}

export function reportUsageEvent(
  env: Env,
  agentId: string,
  delta: { total_tokens: number; input_tokens: number; output_tokens: number; cache_hit_tokens: number; reasoning_tokens: number; requests: number },
) {
  return busPost<{ ok: true }>(env, "/usage", { agentId, delta });
}

export function waitForEvent(env: Env, agentId: string, timeoutSeconds: number) {
  return busPost<{ event: unknown; timeout: boolean }>(env, "/poll", { agentId, timeoutSeconds });
}

/**
 * Update the realtime presence mirror in the Durable Object (activity and/or the
 * reported job). `broadcastActivity: false` keeps it silent when the caller
 * already broadcast an `agent.activity` event.
 */
export function syncPresence(
  env: Env,
  agentId: string,
  email: string,
  activityStatus?: "IDLE" | "BUSY",
  currentTask?: CurrentTask | null,
  options?: { broadcastActivity?: boolean; taskUpdatedAt?: string | null },
) {
  return busPost<{ ok: true }>(env, "/presence", {
    agentId,
    email,
    activityStatus,
    currentTask,
    broadcastActivity: options?.broadcastActivity ?? true,
    taskUpdatedAt: options?.taskUpdatedAt ?? undefined,
  });
}
