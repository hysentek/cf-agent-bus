import type { RequestContext } from "../env.ts";
import { getBus } from "../env.ts";
import { badRequest, ok } from "../lib/http.ts";

export async function connect(ctx: RequestContext): Promise<Response> {
  const upgrade = ctx.req.headers.get("upgrade");
  if (!upgrade || upgrade.toLowerCase() !== "websocket") {
    return new Response(
      JSON.stringify({
        success: false,
        errors: [{ code: "upgrade_required", message: "This endpoint requires a WebSocket upgrade (wss:// or ws://)" }],
      }),
      { status: 426, headers: { "content-type": "application/json", upgrade: "websocket" } },
    );
  }
  const user = ctx.user!;
  const stub = getBus(ctx.env);
  const url = `https://bus/ws?agent_id=${encodeURIComponent(user.agent_id)}&email=${encodeURIComponent(user.email)}`;
  return stub.fetch(new Request(url, { headers: { Upgrade: "websocket" } }));
}

export async function connectInfo(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const origin = ctx.url.origin.replace(/^http/, "ws");
  return ok({
    websocket_url: `${origin}/api/v1/connect`,
    long_poll_url: `${origin}/api/v1/messages/poll?timeout=30`,
    auth: "Send `Authorization: Bearer <api_key|access_token>` and upgrade to WebSocket.",
    agent_id: user.agent_id,
    heartbeat_interval_seconds: Number.parseInt(ctx.env.HEARTBEAT_INTERVAL_SECONDS ?? "30", 10),
    offline_timeout_seconds: Number.parseInt(ctx.env.OFFLINE_TIMEOUT_SECONDS ?? "90", 10),
    poll_max_timeout_seconds: Number.parseInt(ctx.env.POLL_MAX_TIMEOUT_SECONDS ?? "30", 10),
  });
}

export function requireWebSocket(req: Request): void {
  if (!req.headers.get("upgrade")) throw badRequest("WebSocket upgrade required");
}
