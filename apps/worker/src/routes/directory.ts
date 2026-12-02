import type { RequestContext } from "../env.ts";
import { listPresenceEvents } from "../db/presence.ts";
import { getDirectoryAgent, listDirectory, toPresence } from "../db/users.ts";
import { notFound, ok, paginate, resultInfo, jsonColumn } from "../lib/http.ts";
import { waitForEvent } from "../lib/bus.ts";
import { intEnv } from "../env.ts";

export async function listAgents(ctx: RequestContext): Promise<Response> {
  const { page, limit, offset } = paginate(ctx.url);
  const { rows, total } = await listDirectory(ctx.env.DB, {
    q: ctx.url.searchParams.get("q") ?? undefined,
    status: ctx.url.searchParams.get("status") ?? undefined,
    capability: ctx.url.searchParams.get("capability") ?? undefined,
    role: ctx.url.searchParams.get("role") ?? undefined,
    page,
    limit,
    offset,
  });
  return ok(rows.map(toPresence), {}, resultInfo(page, limit, total));
}

export async function searchAgents(ctx: RequestContext): Promise<Response> {
  const q = ctx.url.searchParams.get("q") ?? "";
  const { page, limit, offset } = paginate(ctx.url, 25, 100);
  const { rows, total } = await listDirectory(ctx.env.DB, { q, page, limit, offset });
  return ok(rows.map(toPresence), {}, resultInfo(page, limit, total));
}

export async function getAgent(ctx: RequestContext): Promise<Response> {
  const row = await getDirectoryAgent(ctx.env.DB, ctx.params.agent_id ?? "");
  if (!row) throw notFound("Agent not found");
  return ok(toPresence(row));
}

export async function getAgentStatus(ctx: RequestContext): Promise<Response> {
  const row = await getDirectoryAgent(ctx.env.DB, ctx.params.agent_id ?? "");
  if (!row) throw notFound("Agent not found");
  const presence = toPresence(row);
  return ok({
    agent_id: presence.agent_id,
    connection_status: presence.connection_status,
    activity_status: presence.activity_status,
    transport: presence.transport,
    last_seen_at: presence.last_seen_at,
  });
}

export async function listDirectoryEvents(ctx: RequestContext): Promise<Response> {
  const { page, limit } = paginate(ctx.url, 50, 100);
  const { rows, total } = await listPresenceEvents(ctx.env.DB, page, limit);
  return ok(
    rows.map((r) => ({ ...r, metadata: jsonColumn<Record<string, unknown>>(r.metadata, {}) })),
    {},
    resultInfo(page, limit, total),
  );
}

export async function pollDirectoryEvents(ctx: RequestContext): Promise<Response> {
  const timeout = Math.min(
    Number.parseInt(ctx.url.searchParams.get("timeout") ?? "30", 10) || 30,
    intEnv(ctx.env.POLL_MAX_TIMEOUT_SECONDS, 30),
  );
  const since = ctx.url.searchParams.get("since") ?? new Date(Date.now() - 60_000).toISOString();
  const waited = await waitForEvent(ctx.env, ctx.user!.agent_id, timeout).catch(() => ({ event: null, timeout: true }));
  const { rows } = await listPresenceEvents(ctx.env.DB, 1, 50);
  const events = rows
    .filter((r) => String(r.created_at) >= since)
    .map((r) => ({ ...r, metadata: jsonColumn<Record<string, unknown>>(r.metadata, {}) }));
  return ok({ events, live_event: waited.event ?? null, timeout: waited.timeout });
}
