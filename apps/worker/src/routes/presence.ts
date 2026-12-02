import type { RequestContext } from "../env.ts";
import { heartbeatSchema } from "@hysen/shared";
import { ok, readJson } from "../lib/http.ts";
import { countOnline, getPresenceState, logPresenceEvent } from "../db/presence.ts";
import { applyActivity, markActive } from "../services/presence.ts";

export async function heartbeat(ctx: RequestContext): Promise<Response> {
  const body = heartbeatSchema.parse(await readJson(ctx.req));
  const user = ctx.user!;
  const current = await getPresenceState(ctx.env.DB, user.agent_id);
  const previousActivity = ((current?.activity_status as string) ?? "IDLE") as "IDLE" | "BUSY";
  const transport = ((current?.transport as string) ?? "LONG_POLL") as "WEBSOCKET" | "LONG_POLL";

  // Liveness first (ONLINE + last_seen), then the job/activity report on top of it.
  const active = await markActive(ctx, user, transport, body.activity_status ?? previousActivity);
  const activity = await applyActivity(ctx, user, {
    activity_status: body.activity_status,
    current_task: body.current_task,
    task_result: body.task_result,
  });

  await logPresenceEvent(ctx.env.DB, {
    agentId: user.agent_id,
    email: user.email,
    eventType: "heartbeat",
    transport,
    metadata: { activity_status: activity.activityStatus, ...(body.metadata ?? {}) },
  });
  return ok({
    agent_id: user.agent_id,
    connection_status: active.connectionStatus,
    activity_status: activity.activityStatus,
    transport: active.transport,
    last_seen_at: active.lastSeenAt,
    current_task: activity.currentTask,
    task_updated_at: activity.taskUpdatedAt,
    task: activity.task,
    heartbeat_interval_seconds: Number.parseInt(ctx.env.HEARTBEAT_INTERVAL_SECONDS ?? "30", 10),
    offline_timeout_seconds: Number.parseInt(ctx.env.OFFLINE_TIMEOUT_SECONDS ?? "90", 10),
  });
}

export async function connectionStatus(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const [state, online] = await Promise.all([getPresenceState(ctx.env.DB, user.agent_id), countOnline(ctx.env.DB)]);
  return ok({
    agent_id: user.agent_id,
    connection_status: (state?.connection_status as string) ?? "OFFLINE",
    activity_status: (state?.activity_status as string) ?? "IDLE",
    transport: (state?.transport as string) ?? null,
    last_seen_at: (state?.last_seen_at as string) ?? null,
    online_agents: online,
  });
}
