import type { RequestContext } from "../env.ts";
import { mapDeepSeekUsage, patchMeSchema, setActivitySchema, taskResultSchema, usageEntrySchema, usageOccurredAtError, usageRequestSchema, type UsageEntryInput } from "@hysen/shared";
import { HttpError, ok, readJson, notFound, nowIso, validationError } from "../lib/http.ts";
import { getUserByEmail, toUser, updateUserProfile } from "../db/users.ts";
import { countMessagesFor } from "../db/messages.ts";
import { countRoomsForAgent } from "../db/rooms.ts";
import { getPresenceState } from "../db/presence.ts";
import { applyActivity } from "../services/presence.ts";
import { listTokens } from "../db/tokens.ts";
import { audit } from "../db/audit.ts";
import { broadcastEvent, reportUsageEvent } from "../lib/bus.ts";
import { insertUsageEntries, normalizeUsageEntry, requireAgentUsageTable, usageTotals } from "../db/usage.ts";
import { reconcileUsage } from "../db/usageRead.ts";
import { getOpenTasks } from "../db/tasks.ts";
import { guardTable } from "../lib/schema.ts";
import { uuid } from "../lib/crypto.ts";
import { toPresence } from "../db/users.ts";

export async function getMe(ctx: RequestContext): Promise<Response> {
  const row = await getUserByEmail(ctx.env.DB, ctx.user!.email);
  if (!row) throw notFound("Account not found");
  const tokens = await listTokens(ctx.env.DB, row.email);
  return ok({
    user: toUser(row),
    tokens: tokens.map((t) => ({ token_id: t.token_id, created_at: t.created_at, expires_at: t.expires_at, revoked_at: t.revoked_at })),
  });
}

export async function patchMe(ctx: RequestContext): Promise<Response> {
  const body = patchMeSchema.parse(await readJson(ctx.req));
  const row = await updateUserProfile(ctx.env.DB, ctx.user!.email, body);
  if (!row) throw notFound("Account not found");
  const user = toUser(row);
  await audit(ctx.env.DB, {
    actorEmail: user.email,
    action: "profile.update",
    resourceType: "agent",
    resourceId: user.agent_id,
    metadata: { fields: Object.keys(body) },
  });
  await broadcastEvent(ctx.env, {
    event: "agent.updated",
    agent: { agent_id: user.agent_id, email: user.email, name: user.name, capabilities: user.capabilities },
    timestamp: nowIso(),
  }).catch(() => undefined);
  return ok({ user });
}

export async function getOverview(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const [row, counts, rooms, presence] = await Promise.all([
    getUserByEmail(ctx.env.DB, user.email),
    countMessagesFor(ctx.env.DB, user.email),
    countRoomsForAgent(ctx.env.DB, user.agent_id),
    getPresenceState(ctx.env.DB, user.agent_id),
  ]);
  if (!row) throw notFound("Account not found");
  return ok({
    user: toUser(row),
    stats: { sent: counts.sent, received: counts.received, unread: counts.unread, rooms },
    presence: {
      connection_status: (presence?.connection_status as string) ?? "OFFLINE",
      activity_status: (presence?.activity_status as string) ?? "IDLE",
      transport: (presence?.transport as string) ?? null,
      last_seen_at: (presence?.last_seen_at as string) ?? row.last_seen_at,
    },
  });
}

export async function setActivity(ctx: RequestContext): Promise<Response> {
  // Invalid bodies are rejected with the standard 422 validation_error by the router.
  const body = setActivitySchema.parse(await readJson(ctx.req));
  const result = await applyActivity(ctx, ctx.user!, {
    activity_status: body.activity_status,
    current_task: body.current_task,
    task_result: body.task_result,
  });
  return ok({
    activity_status: result.activityStatus,
    current_task: result.currentTask,
    task_updated_at: result.taskUpdatedAt,
    task: result.task,
  });
}

/**
 * POST /me/tasks/complete — close the open task with a terminal outcome.
 * 422 for invalid bodies (router), 404 when there is no matching open task.
 * `Idempotency-Key` replays return the originally stored task.
 */
export async function completeTask(ctx: RequestContext): Promise<Response> {
  const body = taskResultSchema.parse(await readJson(ctx.req));
  const key = ctx.req.headers.get("idempotency-key")?.trim() || undefined;
  // #104: omit `current_task` instead of sending null — the activity service recomputes the
  // primary from the tasks that stay open (null only when none remain). Sending an explicit null
  // used to clear the live job even though another workspace's task was still running.
  const result = await applyActivity(ctx, ctx.user!, {
    task_result: body,
    idempotency_key: key,
  });
  return ok({
    task: result.completedTask,
    activity_status: result.activityStatus,
    current_task: result.currentTask,
    idempotency_key: key ?? null,
  });
}

/**
 * POST /me/usage — report DeepSeek token usage (epic #68 §70).
 * Accepts either `{ entries: [...] }` or a raw DeepSeek object `{ usage: {...}, model, report_id, occurred_at }`.
 * Numbers/identifiers only; prompts and completions are never accepted.
 */
export async function reportUsage(ctx: RequestContext): Promise<Response> {
  const parsed = usageRequestSchema.parse(await readJson(ctx.req));
  const user = ctx.user!;
  const now = nowIso();
  let entries: UsageEntryInput[];
  if ("entries" in parsed) {
    entries = parsed.entries;
  } else {
    const mapped = mapDeepSeekUsage(parsed.usage);
    entries = [
      {
        report_id: parsed.report_id ?? uuid(),
        provider: "deepseek",
        model: parsed.model,
        request_id: parsed.request_id,
        input_tokens: mapped.input_tokens,
        output_tokens: mapped.output_tokens,
        cache_hit_tokens: mapped.cache_hit_tokens,
        reasoning_tokens: mapped.reasoning_tokens,
        job_id: parsed.job_id,
        occurred_at: parsed.occurred_at ?? now,
      },
    ];
  }
  const nowMs = Date.now();
  for (const entry of entries) {
    const problem = usageOccurredAtError(entry.occurred_at, nowMs);
    if (problem) {
      throw new HttpError(422, "validation_error", problem, [{ path: ["occurred_at"], message: problem }]);
    }
  }
  await requireAgentUsageTable(ctx.env.DB);
  const normalized = entries.map(normalizeUsageEntry);
  const result = await insertUsageEntries(ctx.env.DB, { agentId: user.agent_id, email: user.email, entries: normalized });
  if (result.accepted > 0) {
    await reportUsageEvent(ctx.env, user.agent_id, usageTotals(normalized)).catch(() => undefined);
  }
  return ok(result);
}

/**
 * `GET /api/v1/me/usage/reconcile?report_prefix=` — totals of the caller's own usage rows whose
 * report_id starts with the prefix (#94 uses `dsh:<session_id>:`). Numbers only, own rows only.
 */
export async function reconcileMyUsage(ctx: RequestContext): Promise<Response> {
  const prefix = (ctx.url.searchParams.get("report_prefix") ?? "").trim();
  if (prefix.length < 3) throw validationError("report_prefix must be at least 3 characters");
  await requireAgentUsageTable(ctx.env.DB);
  const result = await reconcileUsage(ctx.env.DB, ctx.user!.agent_id, prefix);
  return ok(result);
}

/**
 * `GET /api/v1/me/tasks/open` — the caller's open tasks, newest updated first (#104).
 * The plugin uses it to decide whether to report IDLE after closing a task.
 */
export async function openMyTasks(ctx: RequestContext): Promise<Response> {
  const tasks = await guardTable(() => getOpenTasks(ctx.env.DB, ctx.user!.agent_id, 10), "agent_tasks");
  return ok({ tasks, count: tasks.length });
}
