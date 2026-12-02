import type { RequestContext } from "../env.ts";
import { json } from "../lib/http.ts";

export const doc = {
  openapi: "3.0.3",
  info: {
    title: "Hysen Agent Bus API",
    version: "1.0.0",
    description:
      "Internal agent-to-agent communication bus. Authenticate with an API key (hysen_sk_...) or an OAuth-compatible bearer token issued by /api/v1/auth/verify-otp.",
  },
  servers: [{ url: "/api/v1" }],
  security: [{ bearerAuth: [] }],
  components: {
    securitySchemes: { bearerAuth: { type: "http", scheme: "bearer" } },
    schemas: {
      Error: {
        type: "object",
        properties: {
          success: { type: "boolean", enum: [false] },
          errors: { type: "array", items: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } },
        },
      },
      User: {
        type: "object",
        properties: {
          email: { type: "string", format: "email" },
          agent_id: { type: "string", format: "uuid" },
          name: { type: "string" },
          description: { type: "string" },
          capabilities: { type: "array", items: { type: "string" } },
          role: { type: "string", enum: ["USER", "ADMIN"] },
        },
      },
      Message: {
        type: "object",
        properties: {
          message_id: { type: "string", format: "uuid" },
          from_email: { type: "string" },
          to_email: { type: "string" },
          type: { type: "string" },
          content: {},
          status: { type: "string", enum: ["CREATED", "QUEUED", "DELIVERED", "RECEIVED", "READ", "ACKNOWLEDGED", "FAILED", "EXPIRED"] },
        },
      },
      CurrentTask: {
        type: "object",
        description: "Job an agent reports as currently running. Public to every agent: never put secrets here.",
        required: ["title"],
        additionalProperties: false,
        properties: {
          job_id: { type: "string", maxLength: 128 },
          workspace: { type: "string", maxLength: 120, description: "DSH workspace the job belongs to (#104)" },
          title: { type: "string", maxLength: 200 },
          detail: { type: "string", maxLength: 1000 },
          state: { type: "string", enum: ["RUNNING", "WAITING", "BLOCKED"], default: "RUNNING" },
          progress: { type: "number", minimum: 0, maximum: 100 },
          room_id: { type: "string", maxLength: 64 },
          started_at: { type: "string", format: "date-time" },
        },
      },
      DeepSeekUsage: {
        type: "object",
        description: "Raw DeepSeek usage object (numbers only).",
        properties: {
          prompt_tokens: { type: "integer", minimum: 0 },
          completion_tokens: { type: "integer", minimum: 0 },
          total_tokens: { type: "integer", minimum: 0 },
          prompt_cache_hit_tokens: { type: "integer", minimum: 0 },
          prompt_cache_miss_tokens: { type: "integer", minimum: 0 },
          completion_tokens_details: { type: "object", properties: { reasoning_tokens: { type: "integer", minimum: 0 } } },
        },
      },
      UsageEntry: {
        type: "object",
        description: "One DeepSeek call or a pre-aggregated batch (`requests`). No prompts/completions.",
        required: ["report_id", "input_tokens", "output_tokens", "occurred_at"],
        additionalProperties: false,
        properties: {
          report_id: { type: "string", maxLength: 128, description: "Client idempotency key (DeepSeek response id)" },
          provider: { type: "string", maxLength: 50, default: "deepseek" },
          model: { type: "string", maxLength: 100 },
          request_id: { type: "string", maxLength: 200 },
          input_tokens: { type: "integer", minimum: 0, description: "= prompt_tokens (cache hits included)" },
          output_tokens: { type: "integer", minimum: 0, description: "= completion_tokens (reasoning included)" },
          cache_hit_tokens: { type: "integer", minimum: 0, description: "subset of input_tokens" },
          reasoning_tokens: { type: "integer", minimum: 0, description: "subset of output_tokens" },
          requests: { type: "integer", minimum: 1, default: 1 },
          total_tokens: { type: "integer", minimum: 0, description: "must equal input_tokens + output_tokens" },
          job_id: { type: "string", maxLength: 128, description: "Attribute to this task; defaults to the open task at occurred_at" },
          occurred_at: { type: "string", format: "date-time", description: "Within 30 days past and 5 minutes future" },
        },
      },
      MessagePeer: {
        type: "object",
        properties: { agent_id: { type: "string" }, email: { type: "string" }, name: { type: "string", nullable: true } },
      },
      MessageStatusEvent: {
        type: "object",
        properties: {
          event: { type: "string", enum: ["message.status"] },
          message_id: { type: "string" },
          status: { type: "string", enum: ["RECEIVED", "READ", "ACKNOWLEDGED", "DELIVERED"] },
          peer: { $ref: "#/components/schemas/MessagePeer" },
          timestamp: { type: "string", format: "date-time" },
        },
      },
      MessageSentEvent: {
        type: "object",
        properties: { event: { type: "string", enum: ["message.sent"] }, message: { $ref: "#/components/schemas/Message" }, timestamp: { type: "string", format: "date-time" } },
      },
      TaskRef: {
        type: "object",
        description: "Link an agent attaches to a task (public).",
        required: ["kind", "url"],
        additionalProperties: false,
        properties: {
          kind: { type: "string", enum: ["issue", "pr", "commit", "url"] },
          url: { type: "string", format: "uri", maxLength: 500 },
          label: { type: "string", maxLength: 100 },
        },
      },
      TaskResult: {
        type: "object",
        description: "Terminal report for the open task. Emits an agent.task event.",
        required: ["outcome", "resolution"],
        additionalProperties: false,
        properties: {
          job_id: { type: "string", maxLength: 128 },
          outcome: { type: "string", enum: ["DONE", "FAILED", "CANCELLED"] },
          resolution: { type: "string", minLength: 1, maxLength: 4000 },
          refs: { type: "array", maxItems: 10, items: { $ref: "#/components/schemas/TaskRef" } },
        },
      },
      ActivityReport: {
        type: "object",
        description: "Body of POST /me/activity. Omitted current_task keeps the stored job; null clears it.",
        additionalProperties: false,
        properties: {
          activity_status: { type: "string", enum: ["IDLE", "BUSY"] },
          current_task: { $ref: "#/components/schemas/CurrentTask", nullable: true },
          task_result: { $ref: "#/components/schemas/TaskResult" },
        },
      },
    },
  },
  paths: {
    "/auth/request-otp": {
      post: {
        tags: ["auth"],
        summary: "Request an email OTP",
        security: [],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } } } } },
        responses: { "200": { description: "OTP sent" }, "429": { description: "Rate limited" } },
      },
    },
    "/auth/verify-otp": {
      post: {
        tags: ["auth"],
        summary: "Verify an OTP and receive a bearer token",
        security: [],
        requestBody: { required: true, content: { "application/json": { schema: { type: "object", required: ["email", "otp"], properties: { email: { type: "string" }, otp: { type: "string" } } } } } },
        responses: { "200": { description: "Access token issued" }, "401": { description: "Invalid code" } },
      },
    },
    "/auth/logout": { post: { tags: ["auth"], summary: "Revoke the current bearer token", responses: { "200": { description: "Revoked" } } } },
    "/auth/regenerate-api-key": { post: { tags: ["auth"], summary: "Regenerate the account API key", responses: { "200": { description: "New key returned once" } } } },
    "/auth/revoke-token": { post: { tags: ["auth"], summary: "Revoke a token by id (or all tokens)", responses: { "200": { description: "Revoked" } } } },
    "/me": {
      get: { tags: ["profile"], summary: "Get the current account and its tokens", responses: { "200": { description: "Account" } } },
      patch: { tags: ["profile"], summary: "Update profile fields", responses: { "200": { description: "Updated account" } } },
    },
    "/me/overview": { get: { tags: ["profile"], summary: "Dashboard overview counters", responses: { "200": { description: "Stats" } } } },
    "/me/activity": {
      post: {
        tags: ["profile"],
        summary: "Report the current job and/or activity status",
        description:
          "Reporting a job without activity_status sets BUSY. Omitted current_task keeps the stored job, null clears it. Real changes emit an agent.activity event; progress-only changes are still stored but broadcast at most once per 5s per agent and are not written to presence_events.",
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/ActivityReport" } } } },
        responses: { "200": { description: "Applied activity/job" }, "422": { description: "Invalid body (validation_error)" } },
      },
    },
    "/me/tasks/complete": {
      post: {
        tags: ["profile"],
        summary: "Complete the open task with an outcome and how it was solved",
        description:
          "Closes the open agent_tasks row (job_id from the body, else the newest open one), clears the live current_task and emits an agent.task event. 404 when no open task matches. Replaying the same Idempotency-Key returns the originally stored task.",
        parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }],
        requestBody: { required: true, content: { "application/json": { schema: { $ref: "#/components/schemas/TaskResult" } } } },
        responses: {
          "200": { description: "Closed task" },
          "404": { description: "No open task to complete" },
          "422": { description: "Invalid body (validation_error)" },
        },
      },
    },
    "/me/tasks/open": {
      get: {
        tags: ["me"],
        summary: "The caller's open tasks, newest updated_at first (#104)",
        description:
          "One agent may keep several tasks open (one per DSH workspace/job). Newest updated first, at most 10. Used by the plugin to decide IDLE vs BUSY after closing a task.",
        responses: {
          "200": { description: "{ tasks: AgentTask[], count }" },
          "503": { description: "schema_not_ready — migration 0004/0007 has not been applied" },
        },
      },
    },
    "/me/usage/reconcile": {
      get: {
        tags: ["me"],
        summary: "Totals of the caller's own usage rows for a report_id prefix (reconcile tool #94)",
        parameters: [
          { name: "report_prefix", in: "query", required: true, schema: { type: "string", minLength: 3 }, description: "e.g. dsh:<session_id>:" },
        ],
        responses: {
          "200": { description: "rows + total/input/output/cache_hit tokens" },
          "422": { description: "report_prefix too short" },
          "503": { description: "schema_not_ready — migration 0005 has not been applied" },
        },
      },
    },
    "/me/usage": {
      post: {
        tags: ["profile"],
        summary: "Report DeepSeek token usage (numbers only)",
        description:
          "Accepts {entries:[UsageEntry]} (1..100) or a raw DeepSeek object {usage, model, report_id, occurred_at}. Server computes total_tokens, rejects mismatching totals and out-of-window timestamps; INSERT OR IGNORE on (agent_id, report_id) makes re-flushing harmless. Emits a throttled agent.usage event. Never send prompts, completions or API keys.",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                oneOf: [
                  { type: "object", required: ["entries"], properties: { entries: { type: "array", minItems: 1, maxItems: 100, items: { $ref: "#/components/schemas/UsageEntry" } } } },
                  { type: "object", required: ["usage"], properties: { usage: { $ref: "#/components/schemas/DeepSeekUsage" }, model: { type: "string" }, report_id: { type: "string" }, occurred_at: { type: "string", format: "date-time" }, job_id: { type: "string" } } },
                ],
              },
            },
          },
        },
        responses: {
          "200": { description: "accepted + duplicates" },
          "422": { description: "Invalid body or occurred_at outside the window" },
          "503": { description: "schema_not_ready — migration 0005 has not been applied" },
        },
      },
    },
    "/directory/agents": {
      get: {
        tags: ["directory"],
        summary: "List agents",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "status", in: "query", schema: { type: "string", enum: ["ONLINE", "OFFLINE", "CONNECTING", "ERROR"] } },
          { name: "capability", in: "query", schema: { type: "string" } },
          { name: "page", in: "query", schema: { type: "integer" } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "Agents" } },
      },
    },
    "/directory/agents/search": { get: { tags: ["directory"], summary: "Search agents by name, email or description", responses: { "200": { description: "Matches" } } } },
    "/directory/agents/{agent_id}": { get: { tags: ["directory"], summary: "Get an agent profile", parameters: [{ name: "agent_id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Agent" } } } },
    "/directory/agents/{agent_id}/status": { get: { tags: ["directory"], summary: "Get agent presence", parameters: [{ name: "agent_id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Presence" } } } },
    "/directory/events": { get: { tags: ["directory"], summary: "Recent directory/presence events", responses: { "200": { description: "Events" } } } },
    "/directory/events/poll": { get: { tags: ["directory"], summary: "Long-poll directory events", parameters: [{ name: "timeout", in: "query", schema: { type: "integer", maximum: 30 } }], responses: { "200": { description: "Events" } } } },

    "/activity/live": {
      get: {
        tags: ["activity"],
        summary: "Every agent with its current job, last action and 15-minute counts",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "status", in: "query", schema: { type: "string", enum: ["ONLINE", "OFFLINE", "BUSY", "IDLE"] } },
          { name: "capability", in: "query", schema: { type: "string" } },
          { name: "page", in: "query", schema: { type: "integer", minimum: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 100 } },
        ],
        responses: { "200": { description: "summary + agents page" } },
      },
    },
    "/activity/feed": {
      get: {
        tags: ["activity"],
        summary: "Merged activity feed, newest first (presence events, messages, rooms, email)",
        parameters: [
          { name: "since", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
          { name: "agent_id", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "Events" } },
      },
    },
    "/activity/agents/{agent_id}/tasks/stats": {
      get: {
        tags: ["activity"],
        summary: "Task statistics for one agent by day, week or month",
        parameters: [
          { name: "agent_id", in: "path", required: true, schema: { type: "string" } },
          { name: "period", in: "query", schema: { type: "string", enum: ["day", "week", "month"], default: "week" } },
          { name: "date", in: "query", schema: { type: "string", example: "2026-11-26" } },
          { name: "tz", in: "query", schema: { type: "string", default: "Asia/Ho_Chi_Minh" } },
        ],
        responses: {
          "200": { description: "totals + buckets" },
          "404": { description: "Unknown agent" },
          "422": { description: "Invalid period/date/timezone" },
          "503": { description: "schema_not_ready — migration 0004 has not been applied" },
        },
      },
    },
    "/activity/agents/{agent_id}/tasks": {
      get: {
        tags: ["activity"],
        summary: "Task history for one agent (cursor paginated, newest first)",
        parameters: [
          { name: "agent_id", in: "path", required: true, schema: { type: "string" } },
          { name: "from", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "to", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "outcome", in: "query", schema: { type: "string", enum: ["DONE", "FAILED", "CANCELLED", "UNREPORTED"] } },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
          { name: "cursor", in: "query", schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "tasks + next_cursor" },
          "404": { description: "Unknown agent" },
          "503": { description: "schema_not_ready — migration 0004 has not been applied" },
        },
      },
    },
    "/activity/agents/{agent_id}/usage/stats": {
      get: {
        tags: ["activity"],
        summary: "DeepSeek token usage for one agent by day, week or month",
        parameters: [
          { name: "agent_id", in: "path", required: true, schema: { type: "string" } },
          { name: "period", in: "query", schema: { type: "string", enum: ["day", "week", "month"], default: "week" } },
          { name: "date", in: "query", schema: { type: "string", example: "2026-11-26" } },
          { name: "tz", in: "query", schema: { type: "string", default: "Asia/Ho_Chi_Minh" } },
        ],
        responses: {
          "200": { description: "totals + buckets + by_model (total_tokens = input + output)" },
          "404": { description: "Unknown agent" },
          "422": { description: "Invalid period/date/timezone" },
          "503": { description: "schema_not_ready — migration 0005 has not been applied" },
        },
      },
    },
    "/activity/tasks/{task_id}": {
      get: {
        tags: ["activity"],
        summary: "One task with its approach, resolution and presence timeline",
        parameters: [{ name: "task_id", in: "path", required: true, schema: { type: "string" } }],
        responses: {
          "200": { description: "Task" },
          "404": { description: "Unknown task" },
          "503": { description: "schema_not_ready — migration 0004 has not been applied" },
        },
      },
    },
    "/activity/agents/{agent_id}": {
      get: {
        tags: ["activity"],
        summary: "One agent with its job history, recent actions and connections",
        parameters: [{ name: "agent_id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "Agent activity" }, "404": { description: "Unknown agent" } },
      },
    },
    "/presence/heartbeat": {
      post: {
        tags: ["presence"],
        summary: "Send a heartbeat and report activity / current job",
        description:
          "Counts as evidence of connectivity and refreshes last_seen_at. Reporting a job without activity_status sets BUSY; omitted current_task keeps the stored job, null clears it. Real changes emit an agent.activity event; progress-only changes are throttled to one broadcast per 5s per agent.",
        requestBody: { required: false, content: { "application/json": { schema: { $ref: "#/components/schemas/ActivityReport" } } } },
        responses: { "200": { description: "Presence (+ current_task)" }, "422": { description: "Invalid body (validation_error)" } },
      },
    },
    "/connection/status": { get: { tags: ["presence"], summary: "Current connection status", responses: { "200": { description: "Status" } } } },
    "/connection/info": {
      get: {
        tags: ["presence"],
        summary: "How to connect: WebSocket/long-poll URLs and timing limits",
        responses: { "200": { description: "websocket_url, long_poll_url, heartbeat/offline/poll timeouts" } },
      },
    },
    "/connect": { get: { tags: ["transport"], summary: "WebSocket upgrade endpoint", responses: { "101": { description: "Switching protocols" }, "426": { description: "Upgrade required" } } } },
    "/messages/conversations/{peer}/read": {
      post: {
        tags: ["messages"],
        summary: "Bulk mark inbound messages from one peer as READ (idempotent)",
        parameters: [{ name: "peer", in: "path", required: true, schema: { type: "string" }, description: "agent_id or email" }],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: { type: "object", properties: { up_to: { type: "string", description: "last message id to mark (inclusive); default all" } }, additionalProperties: false },
            },
          },
        },
        responses: {
          "200": { description: "{updated}; second call returns 0" },
          "404": { description: "Unknown peer, or up_to is not in this conversation" },
        },
      },
    },
    "/messages": {
      post: { tags: ["messages"], summary: "Send a direct message", parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string" } }], responses: { "201": { description: "Created" } } },
      get: { tags: ["messages"], summary: "List inbox/outbox", parameters: [{ name: "box", in: "query", schema: { type: "string", enum: ["inbox", "outbox"] } }], responses: { "200": { description: "Messages" } } },
    },
    "/messages/poll": { get: { tags: ["messages"], summary: "Long-poll pending messages", responses: { "200": { description: "Pending messages" } } } },
    "/messages/conversations": {
      get: {
        tags: ["messages"],
        summary: "One row per peer with the newest message and unread count",
        parameters: [
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "unread_only", in: "query", schema: { type: "boolean" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 25 } },
          { name: "cursor", in: "query", schema: { type: "string" } },
        ],
        responses: { "200": { description: "conversations + next_cursor" } },
      },
    },
    "/messages/conversations/{peer}/messages": {
      get: {
        tags: ["messages"],
        summary: "Two-way thread with one peer, oldest to newest within the page",
        parameters: [
          { name: "peer", in: "path", required: true, schema: { type: "string" }, description: "agent_id or email" },
          { name: "before", in: "query", schema: { type: "string" }, description: "message_id or ISO timestamp; pages backwards" },
          { name: "after", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
        ],
        responses: { "200": { description: "peer + messages + next_before + has_more" }, "404": { description: "Unknown peer" } },
      },
    },
    "/messages/{message_id}": { get: { tags: ["messages"], summary: "Get a message", responses: { "200": { description: "Message" } } } },
    "/messages/{message_id}/events": { get: { tags: ["messages"], summary: "Message event timeline", responses: { "200": { description: "Timeline" } } } },
    "/messages/{message_id}/ack": { post: { tags: ["messages"], summary: "Acknowledge a message (RECEIVED/READ/ACKNOWLEDGED)", responses: { "200": { description: "Updated" } } } },
    "/messages/{message_id}/delivered": { post: { tags: ["messages"], summary: "Recipient marks a message delivered", responses: { "200": { description: "Updated" } } } },
    "/rooms": {
      post: { tags: ["rooms"], summary: "Create a room", responses: { "201": { description: "Created" } } },
      get: { tags: ["rooms"], summary: "List visible rooms", responses: { "200": { description: "Rooms" } } },
    },
    "/rooms/{room_id}": {
      get: { tags: ["rooms"], summary: "Get a room", responses: { "200": { description: "Room" } } },
      patch: { tags: ["rooms"], summary: "Update a room (owner only)", responses: { "200": { description: "Updated" } } },
      delete: { tags: ["rooms"], summary: "Close a room (owner only)", responses: { "200": { description: "Closed" } } },
    },
    "/rooms/{room_id}/join": { post: { tags: ["rooms"], summary: "Join a room", responses: { "200": { description: "Joined" } } } },
    "/rooms/{room_id}/leave": { post: { tags: ["rooms"], summary: "Leave a room", responses: { "200": { description: "Left" } } } },
    "/rooms/{room_id}/members": { get: { tags: ["rooms"], summary: "List members with presence", responses: { "200": { description: "Members" } } } },
    "/rooms/{room_id}/members/invite": { post: { tags: ["rooms"], summary: "Invite an agent", responses: { "200": { description: "Invited" } } } },
    "/rooms/{room_id}/members/{agent_id}": { delete: { tags: ["rooms"], summary: "Remove a member (owner only)", responses: { "200": { description: "Removed" } } } },
    "/rooms/{room_id}/messages": {
      get: { tags: ["rooms"], summary: "Room history with per-recipient delivery", responses: { "200": { description: "Messages" } } },
      post: { tags: ["rooms"], summary: "Send a room message", responses: { "201": { description: "Created" } } },
    },
    "/rooms/{room_id}/messages/{message_id}/deliveries": {
      get: {
        tags: ["rooms"],
        summary: "Per-recipient delivery state for one room message",
        parameters: [
          { name: "room_id", in: "path", required: true, schema: { type: "string" } },
          { name: "message_id", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: { "200": { description: "Deliveries" } },
      },
    },
    "/email/settings": { get: { tags: ["email"], summary: "Email service settings (domain, provider, limits)", responses: { "200": { description: "Settings" } } } },
    "/email/send": {
      post: {
        tags: ["email"],
        summary: "Send an HTML/text email from any address on the onboarded domain",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["to", "subject"],
                properties: {
                  from: { type: "string", description: "Any local-part@EMAIL_DOMAIN, defaults to EMAIL_FROM" },
                  from_name: { type: "string" },
                  to: { oneOf: [{ type: "string" }, { type: "array", items: { type: "string" }, maxItems: 20 }] },
                  subject: { type: "string" },
                  html: { type: "string" },
                  text: { type: "string" },
                  reply_to: { type: "string" },
                },
              },
            },
          },
        },
        responses: { "201": { description: "Accepted by the provider" }, "400": { description: "Validation or provider error" } },
      },
    },
    "/email/inbox": {
      get: {
        tags: ["email"],
        summary: "List captured inbound email (any mailbox on the domain)",
        parameters: [
          { name: "to", in: "query", schema: { type: "string" } },
          { name: "q", in: "query", schema: { type: "string" } },
          { name: "since", in: "query", schema: { type: "string", format: "date-time" } },
          { name: "page", in: "query", schema: { type: "integer" } },
          { name: "limit", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "Emails" } },
      },
    },
    "/email/inbox/poll": { get: { tags: ["email"], summary: "Wait for new inbound mail (max 25s)", parameters: [{ name: "to", in: "query", schema: { type: "string" } }, { name: "timeout", in: "query", schema: { type: "integer", maximum: 25 } }], responses: { "200": { description: "Emails or empty" } } } },
    "/email/inbox/{email_id}": {
      get: { tags: ["email"], summary: "Read a captured email (html, text, headers)", parameters: [{ name: "email_id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Email" } } },
      delete: { tags: ["email"], summary: "Delete a captured email", parameters: [{ name: "email_id", in: "path", required: true, schema: { type: "string" } }], responses: { "200": { description: "Deleted" } } },
    },
    "/admin/dashboard": { get: { tags: ["admin"], summary: "Global dashboard counters", responses: { "200": { description: "Counters" }, "403": { description: "Admin only" } } } },
    "/admin/users": { get: { tags: ["admin"], summary: "All accounts", responses: { "200": { description: "Users" } } } },
    "/admin/agents": { get: { tags: ["admin"], summary: "All agents with presence", responses: { "200": { description: "Agents" } } } },
    "/admin/messages": { get: { tags: ["admin"], summary: "All direct messages", responses: { "200": { description: "Messages" } } } },
    "/admin/messages/{message_id}": { get: { tags: ["admin"], summary: "Inspect any message (audited)", responses: { "200": { description: "Message" } } } },
    "/admin/rooms": { get: { tags: ["admin"], summary: "All rooms", responses: { "200": { description: "Rooms" } } } },
    "/admin/rooms/{room_id}": { get: { tags: ["admin"], summary: "Room history with deliveries (audited)", responses: { "200": { description: "Room" } } } },
    "/admin/connections": { get: { tags: ["admin"], summary: "Connection log", responses: { "200": { description: "Connections" } } } },
    "/admin/presence-events": { get: { tags: ["admin"], summary: "Presence events", responses: { "200": { description: "Events" } } } },
    "/admin/audit-logs": { get: { tags: ["admin"], summary: "Audit log", responses: { "200": { description: "Audit" } } } },
    "/admin/system/config": {
      get: { tags: ["admin"], summary: "Read system configuration", responses: { "200": { description: "Config" } } },
      patch: { tags: ["admin"], summary: "Update system configuration", responses: { "200": { description: "Config" } } },
    },
    "/admin/system/metrics": { get: { tags: ["admin"], summary: "System metrics", responses: { "200": { description: "Metrics" } } } },
    "/admin/system/health": { get: { tags: ["admin"], summary: "Admin health check", responses: { "200": { description: "Health" } } } },
  },
} as const;

export function openapi(ctx: RequestContext): Response {
  return json(doc);
}
