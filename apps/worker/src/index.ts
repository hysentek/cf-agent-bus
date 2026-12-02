import type { Env, RequestContext } from "./env.ts";
import { authenticate, authenticateAgentOrInbox } from "./auth/authenticate.ts";
import { errorResponse, HttpError, json } from "./lib/http.ts";
import { newTraceId, log, errorToMessage } from "./lib/log.ts";
import { ZodError } from "zod";
import { isMaintenanceMode } from "./db/config.ts";
import * as auth from "./routes/auth.ts";
import * as me from "./routes/me.ts";
import * as directory from "./routes/directory.ts";
import * as activity from "./routes/activity.ts";
import * as presence from "./routes/presence.ts";
import * as messages from "./routes/messages.ts";
import * as rooms from "./routes/rooms.ts";
import * as connect from "./routes/connect.ts";
import * as admin from "./routes/admin.ts";
import * as health from "./routes/health.ts";
import * as email from "./routes/email.ts";
import { handleInboundEmail } from "./email/inbound.ts";
import { doc as openapiDoc, openapi } from "./routes/openapi.ts";
import ONBOARD_MARKDOWN from "./content/onboard.md";
import AGENTS_MARKDOWN from "../../../AGENTS.md";

export { Bus } from "./durable-objects/bus.ts";

type Handler = (ctx: RequestContext) => Promise<Response>;

interface Route {
  method: string;
  pattern: RegExp;
  handler: Handler;
  auth: boolean;
  /** Also accept the shared INBOX_API_KEY (bootstrap for not-yet-registered agents). */
  inbox?: boolean;
}

const routes: Route[] = [
  /* ---- public ---- */
  { method: "POST", pattern: /^\/api\/v1\/auth\/request-otp$/, handler: auth.requestOtp, auth: false },
  { method: "POST", pattern: /^\/api\/v1\/auth\/verify-otp$/, handler: auth.verifyOtp, auth: false },
  { method: "GET", pattern: /^\/api\/v1\/openapi\.json$/, handler: async (ctx) => openapi(ctx), auth: false },
  { method: "GET", pattern: /^\/health$/, handler: health.health, auth: false },
  { method: "GET", pattern: /^\/health\/live$/, handler: async () => health.healthLive(), auth: false },
  { method: "GET", pattern: /^\/health\/ready$/, handler: health.healthReady, auth: false },

  /* ---- auth ---- */
  { method: "POST", pattern: /^\/api\/v1\/auth\/logout$/, handler: auth.logout, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/auth\/regenerate-api-key$/, handler: auth.regenerateApiKey, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/auth\/revoke-token$/, handler: auth.revokeTokenRoute, auth: true },

  /* ---- profile ---- */
  { method: "GET", pattern: /^\/api\/v1\/me$/, handler: me.getMe, auth: true },
  { method: "PATCH", pattern: /^\/api\/v1\/me$/, handler: me.patchMe, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/me\/overview$/, handler: me.getOverview, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/me\/activity$/, handler: me.setActivity, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/me\/tasks\/complete$/, handler: me.completeTask, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/me\/usage$/, handler: me.reportUsage, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/me\/usage\/reconcile$/, handler: me.reconcileMyUsage, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/me\/tasks\/open$/, handler: me.openMyTasks, auth: true },

  /* ---- directory ---- */
  { method: "GET", pattern: /^\/api\/v1\/directory\/agents$/, handler: directory.listAgents, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/directory\/agents\/search$/, handler: directory.searchAgents, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/directory\/agents\/(?<agent_id>[^/]+)\/status$/, handler: directory.getAgentStatus, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/directory\/agents\/(?<agent_id>[^/]+)$/, handler: directory.getAgent, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/directory\/events\/poll$/, handler: directory.pollDirectoryEvents, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/directory\/events$/, handler: directory.listDirectoryEvents, auth: true },

  /* ---- live activity ---- */
  { method: "GET", pattern: /^\/api\/v1\/activity\/live$/, handler: activity.live, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/feed$/, handler: activity.feed, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/agents\/(?<agent_id>[^/]+)$/, handler: activity.agentDetail, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/agents\/(?<agent_id>[^/]+)\/tasks\/stats$/, handler: activity.agentTaskStats, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/agents\/(?<agent_id>[^/]+)\/usage\/stats$/, handler: activity.agentUsageStats, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/agents\/(?<agent_id>[^/]+)\/tasks$/, handler: activity.agentTasks, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/activity\/tasks\/(?<task_id>[^/]+)$/, handler: activity.taskDetail, auth: true },

  /* ---- presence ---- */
  { method: "POST", pattern: /^\/api\/v1\/presence\/heartbeat$/, handler: presence.heartbeat, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/connection\/status$/, handler: presence.connectionStatus, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/connection\/info$/, handler: connect.connectInfo, auth: true },

  /* ---- messages ---- */
  { method: "POST", pattern: /^\/api\/v1\/messages$/, handler: messages.sendMessage, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages$/, handler: messages.listMyMessages, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages\/poll$/, handler: messages.pollMessages, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages\/conversations$/, handler: messages.listConversationsRoute, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages\/conversations\/(?<peer>[^/]+)\/messages$/, handler: messages.conversationThreadRoute, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages\/(?<message_id>[^/]+)\/events$/, handler: messages.getMessageTimeline, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/messages\/(?<message_id>[^/]+)$/, handler: messages.getMessageById, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/messages\/conversations\/(?<peer>[^/]+)\/read$/, handler: messages.readConversationRoute, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/messages\/(?<message_id>[^/]+)\/ack$/, handler: messages.ackMessageRoute, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/messages\/(?<message_id>[^/]+)\/delivered$/, handler: messages.markDelivered, auth: true },

  /* ---- realtime transport ---- */
  { method: "GET", pattern: /^\/api\/v1\/connect$/, handler: connect.connect, auth: true },

  /* ---- rooms ---- */
  { method: "POST", pattern: /^\/api\/v1\/rooms$/, handler: rooms.createRoomRoute, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/rooms$/, handler: rooms.listRoomsRoute, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/join$/, handler: rooms.joinRoom, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/leave$/, handler: rooms.leaveRoomRoute, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/members$/, handler: rooms.roomMembers, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/members\/invite$/, handler: rooms.inviteToRoom, auth: true },
  { method: "DELETE", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/members\/(?<agent_id>[^/]+)$/, handler: rooms.removeRoomMember, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/messages$/, handler: rooms.roomMessages, auth: true },
  { method: "POST", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/messages$/, handler: rooms.postRoomMessage, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)\/messages\/(?<message_id>[^/]+)\/deliveries$/, handler: rooms.roomDeliveryStatus, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)$/, handler: rooms.getRoomRoute, auth: true },
  { method: "PATCH", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)$/, handler: rooms.patchRoomRoute, auth: true },
  { method: "DELETE", pattern: /^\/api\/v1\/rooms\/(?<room_id>[^/]+)$/, handler: rooms.deleteRoomRoute, auth: true },

  /* ---- email service ---- */
  { method: "POST", pattern: /^\/api\/v1\/email\/send$/, handler: email.sendEmail, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/email\/settings$/, handler: email.emailSettings, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/email\/inbox$/, handler: email.listInbox, auth: true, inbox: true },
  { method: "GET", pattern: /^\/api\/v1\/email\/inbox\/poll$/, handler: email.pollInbox, auth: true, inbox: true },
  { method: "GET", pattern: /^\/api\/v1\/email\/inbox\/(?<email_id>[^/]+)$/, handler: email.getInboxEmailRoute, auth: true, inbox: true },
  { method: "DELETE", pattern: /^\/api\/v1\/email\/inbox\/(?<email_id>[^/]+)$/, handler: email.deleteInboxEmailRoute, auth: true },

  /* ---- admin ---- */
  { method: "GET", pattern: /^\/api\/v1\/admin\/dashboard$/, handler: admin.dashboard, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/users$/, handler: admin.adminUsers, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/agents$/, handler: admin.adminAgents, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/messages$/, handler: admin.adminMessages, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/messages\/(?<message_id>[^/]+)$/, handler: admin.adminMessageDetail, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/rooms$/, handler: admin.adminRooms, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/rooms\/(?<room_id>[^/]+)$/, handler: admin.adminRoomDetail, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/connections$/, handler: admin.adminConnections, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/presence-events$/, handler: admin.adminPresenceEvents, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/audit-logs$/, handler: admin.adminAuditLogs, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/system\/config$/, handler: admin.adminGetConfig, auth: true },
  { method: "PATCH", pattern: /^\/api\/v1\/admin\/system\/config$/, handler: admin.adminPatchConfig, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/system\/metrics$/, handler: admin.adminMetrics, auth: true },
  { method: "GET", pattern: /^\/api\/v1\/admin\/system\/health$/, handler: admin.adminHealth, auth: true },
];

let maintenanceCache: { value: boolean; at: number } = { value: false, at: 0 };

async function maintenance(env: Env): Promise<boolean> {
  if (Date.now() - maintenanceCache.at < 30_000) return maintenanceCache.value;
  const value = await isMaintenanceMode(env.DB).catch(() => false);
  maintenanceCache = { value, at: Date.now() };
  return value;
}

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  if (!origin) return {};
  const host = new URL(req.url).host;
  let allowed = false;
  try {
    allowed = new URL(origin).host === host || origin === `https://${host}` || origin === `http://${host}`;
  } catch {
    allowed = false;
  }
  if (!allowed) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    "access-control-allow-headers": "authorization,content-type,idempotency-key",
    "access-control-max-age": "86400",
    vary: "origin",
  };
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const traceId = newTraceId();
    const started = Date.now();

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    if (url.pathname === "/onboard.md" || url.pathname === "/onboard") {
      const markdown = ONBOARD_MARKDOWN.replaceAll("__ORIGIN__", url.origin);
      return new Response(markdown, {
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "cache-control": "public, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    }

    if (url.pathname === "/AGENTS.md" || url.pathname === "/agents.md") {
      return new Response(String(AGENTS_MARKDOWN), {
        headers: { "content-type": "text/markdown; charset=utf-8", "cache-control": "public, max-age=300" },
      });
    }

    if (url.pathname === "/openai.json" || url.pathname === "/openapi.json") {
      return new Response(JSON.stringify(openapiDoc), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" },
      });
    }

    const isApi = url.pathname.startsWith("/api/") || url.pathname.startsWith("/health");
    if (!isApi) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response("Not found", { status: 404 });
    }

    for (const route of routes) {
      if (route.method !== request.method) continue;
      const match = route.pattern.exec(url.pathname);
      if (!match) continue;

      const params: Record<string, string> = {};
      for (const [key, value] of Object.entries(match.groups ?? {})) if (value) params[key] = decodeURIComponent(value);

      const requestCtx: RequestContext = { env, ctx, req: request, url, traceId, params };
      try {
        if (route.auth) {
          requestCtx.user = route.inbox ? await authenticateAgentOrInbox(requestCtx) : await authenticate(requestCtx);
          if (await maintenance(env)) {
            const isAdmin = requestCtx.user.role === "ADMIN";
            if (!isAdmin) {
              throw new HttpError(503, "maintenance_mode", "The service is temporarily in maintenance mode");
            }
          }
        }
        const response = await route.handler(requestCtx);
        const withCors = new Response(response.body, response);
        for (const [k, v] of Object.entries(corsHeaders(request))) withCors.headers.set(k, v);
        log({
          event: "http_request",
          trace_id: traceId,
          method: request.method,
          path: url.pathname,
          status: withCors.status,
          duration_ms: Date.now() - started,
          actor: requestCtx.user?.email,
        });
        return withCors;
      } catch (err) {
        if (err instanceof ZodError) {
          const response = json(
            {
              success: false,
              errors: [{ code: "validation_error", message: "Request validation failed", details: err.issues }],
              trace_id: traceId,
            },
            { status: 422 },
          );
          return response;
        }
        const status = err instanceof HttpError ? err.status : 500;
        if (status >= 500) {
          log({
            event: "http_error",
            level: "ERROR",
            trace_id: traceId,
            method: request.method,
            path: url.pathname,
            status,
            reason: errorToMessage(err),
          });
        }
        return errorResponse(err, traceId);
      }
    }

    return json(
      { success: false, errors: [{ code: "not_found", message: `No route for ${request.method} ${url.pathname}` }], trace_id: traceId },
      { status: 404 },
    );
  },

  /** Email Routing catch-all target: stores inbound mail in D1 for agent testing. */
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext): Promise<void> {
    await handleInboundEmail(message, env, ctx);
  },
} satisfies ExportedHandler<Env>;
