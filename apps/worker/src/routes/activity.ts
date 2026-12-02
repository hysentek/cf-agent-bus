import type { RequestContext } from "../env.ts";
import { badRequest, ok, paginate, resultInfo } from "../lib/http.ts";
import { agentActivityPage, feedPage, livePage } from "../services/activity.ts";
import { taskDetailPage, taskListPage, taskStatsPage } from "../services/taskHistory.ts";
import { usageStatsPage } from "../services/usage.ts";

/** `GET /api/v1/activity/live` — every agent with its current job (spec §5.2). */
export async function live(ctx: RequestContext): Promise<Response> {
  const { page, limit, offset } = paginate(ctx.url, 100, 100);
  const result = await livePage(ctx.env, {
    q: ctx.url.searchParams.get("q") ?? undefined,
    status: ctx.url.searchParams.get("status") ?? undefined,
    capability: ctx.url.searchParams.get("capability") ?? undefined,
    page,
    limit,
    offset,
  });
  return ok({ summary: result.summary, agents: result.agents }, {}, resultInfo(page, limit, result.total));
}

/** `GET /api/v1/activity/feed` — merged activity stream, newest first. */
export async function feed(ctx: RequestContext): Promise<Response> {
  const limit = Math.min(100, Math.max(1, Number.parseInt(ctx.url.searchParams.get("limit") ?? "50", 10) || 50));
  const sinceRaw = ctx.url.searchParams.get("since");
  const since = sinceRaw ?? new Date(Date.now() - 15 * 60 * 1000).toISOString();
  if (Number.isNaN(Date.parse(since))) throw badRequest("since must be an ISO timestamp");
  const events = await feedPage(ctx.env, {
    since: new Date(Date.parse(since)).toISOString(),
    limit,
    agentId: ctx.url.searchParams.get("agent_id") ?? undefined,
  });
  return ok({ events });
}

/** `GET /api/v1/activity/agents/{agent_id}` — one agent card with job/action history. */
export async function agentDetail(ctx: RequestContext): Promise<Response> {
  const result = await agentActivityPage(ctx.env, ctx.params.agent_id ?? "");
  return ok(result);
}

/** `GET /api/v1/activity/agents/{id}/tasks/stats` — day/week/month task statistics (§5.1). */
export async function agentTaskStats(ctx: RequestContext): Promise<Response> {
  const result = await taskStatsPage(ctx.env, ctx.params.agent_id ?? "", {
    period: ctx.url.searchParams.get("period") ?? undefined,
    date: ctx.url.searchParams.get("date") ?? undefined,
    tz: ctx.url.searchParams.get("tz") ?? undefined,
  });
  return ok(result);
}

/** `GET /api/v1/activity/agents/{id}/tasks` — cursor page of tasks (§5.2). */
export async function agentTasks(ctx: RequestContext): Promise<Response> {
  const result = await taskListPage(ctx.env, ctx.params.agent_id ?? "", {
    from: ctx.url.searchParams.get("from") ?? undefined,
    to: ctx.url.searchParams.get("to") ?? undefined,
    outcome: ctx.url.searchParams.get("outcome") ?? undefined,
    workspace: ctx.url.searchParams.get("workspace") ?? undefined,
    q: ctx.url.searchParams.get("q") ?? undefined,
    limit: ctx.url.searchParams.get("limit") ?? undefined,
    cursor: ctx.url.searchParams.get("cursor") ?? undefined,
  });
  return ok(result);
}

/** `GET /api/v1/activity/tasks/{task_id}` — one task with its timeline (§5.3). */
export async function taskDetail(ctx: RequestContext): Promise<Response> {
  const result = await taskDetailPage(ctx.env, ctx.params.task_id ?? "");
  return ok(result);
}

/** `GET /api/v1/activity/agents/{id}/usage/stats` — DeepSeek token usage for one period (§71). */
export async function agentUsageStats(ctx: RequestContext): Promise<Response> {
  const result = await usageStatsPage(ctx.env, ctx.params.agent_id ?? "", {
    period: ctx.url.searchParams.get("period") ?? undefined,
    date: ctx.url.searchParams.get("date") ?? undefined,
    tz: ctx.url.searchParams.get("tz") ?? undefined,
  });
  return ok(result);
}
