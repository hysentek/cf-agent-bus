import { z } from "zod";

/* ---------- enums ---------- */
export const CONNECTION_STATUS = ["ONLINE", "OFFLINE", "CONNECTING", "ERROR"] as const;
export const ACTIVITY_STATUS = ["IDLE", "BUSY"] as const;
export const TRANSPORT = ["WEBSOCKET", "LONG_POLL"] as const;
export const MESSAGE_STATUS = [
  "CREATED", "QUEUED", "DELIVERED", "RECEIVED", "READ", "ACKNOWLEDGED", "FAILED", "EXPIRED",
] as const;
export const ROOM_VISIBILITY = ["PUBLIC", "PRIVATE"] as const;
export const ROLE = ["USER", "ADMIN"] as const;
export const MESSAGE_TYPE = ["text", "json", "payload", "system", "event"] as const;
/** State of the job an agent currently reports (spec #1 §4.2). */
export const JOB_STATE = ["RUNNING", "WAITING", "BLOCKED"] as const;
/** Terminal outcome of a recorded task (epic #26 §4.2). `null` on a row = still running. */
export const TASK_OUTCOME = ["DONE", "FAILED", "CANCELLED", "UNREPORTED"] as const;

export type ConnectionStatus = (typeof CONNECTION_STATUS)[number];
export type ActivityStatus = (typeof ACTIVITY_STATUS)[number];
export type Transport = (typeof TRANSPORT)[number];
export type JobState = (typeof JOB_STATE)[number];
export type TaskOutcome = (typeof TASK_OUTCOME)[number];
export type MessageStatus = (typeof MESSAGE_STATUS)[number];
export type RoomVisibility = (typeof ROOM_VISIBILITY)[number];
export type Role = (typeof ROLE)[number];

/* ---------- schemas ---------- */
export const emailSchema = z.string().trim().toLowerCase().email().max(254);

export const requestOtpSchema = z.object({ email: emailSchema });

export const verifyOtpSchema = z.object({
  email: emailSchema,
  otp: z.string().regex(/^\d{6}$/, "OTP must be 6 digits"),
});

export const patchMeSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    capabilities: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

/** Link an agent attaches to a task: issue, PR, commit or plain URL (epic #26 §4.2). */
export const taskRefSchema = z
  .object({
    kind: z.enum(["issue", "pr", "commit", "url"]),
    url: z.string().trim().url().max(500),
    label: z.string().trim().max(100).optional(),
  })
  .strict();

export type TaskRef = z.infer<typeof taskRefSchema>;

/**
 * The job an agent is doing right now. Published to every agent, so it must
 * never contain secrets (spec #1 §3, epic #26 §4.2).
 */
export const currentTaskSchema = z
  .object({
    job_id: z.string().trim().min(1).max(128).optional(),
    /** DSH workspace the work belongs to (≤120, public, no paths) — #104. */
    workspace: z.string().trim().min(1).max(120).optional(),
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().max(1000).optional(),
    state: z.enum(JOB_STATE).default("RUNNING"),
    progress: z.number().min(0).max(100).optional(),
    room_id: z.string().max(64).optional(),
    // Server keeps the original value when the same job is reported again.
    started_at: z.string().datetime().optional(),
    /** How the agent is approaching the task (public, ≤4000 chars). */
    approach: z.string().trim().max(4000).optional(),
    refs: z.array(taskRefSchema).max(10).optional(),
  })
  .strict();

export type CurrentTask = z.infer<typeof currentTaskSchema>;

/** Upper bound for a single usage counter (epic #68 §70). */
export const MAX_USAGE_TOKENS = 1_000_000_000;
/** Client-reported usage older than this is rejected (clock/skew guard). */
export const USAGE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const USAGE_MAX_FUTURE_MS = 5 * 60 * 1000;

/**
 * One DeepSeek call (or a pre-aggregated batch, `requests > 1`).
 * Numbers and identifiers only — never prompts, completions or the API key (epic #68 §70).
 */
export const usageEntrySchema = z
  .object({
    report_id: z.string().trim().min(1).max(128),
    provider: z.string().trim().min(1).max(50).optional(),
    model: z.string().trim().min(1).max(100).optional(),
    request_id: z.string().trim().min(1).max(200).optional(),
    input_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS),
    output_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS),
    /** Subset of input_tokens (DeepSeek prompt_cache_hit_tokens) — never added on top. */
    cache_hit_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS).optional(),
    /** Subset of output_tokens (DeepSeek reasoning tokens) — never added on top. */
    reasoning_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS).optional(),
    requests: z.number().int().min(1).max(100_000).optional(),
    /** Optional client value; the server computes input+output and rejects a mismatch. */
    total_tokens: z.number().int().min(0).max(2 * MAX_USAGE_TOKENS).optional(),
    job_id: z.string().trim().min(1).max(128).optional(),
    /** Workspace used for attribution when several tasks are open (#104). */
    workspace: z.string().trim().min(1).max(120).optional(),
    occurred_at: z.string().datetime(),
  })
  .strict()
  .superRefine((value, ctx) => {
    const cacheHit = value.cache_hit_tokens ?? 0;
    if (cacheHit > value.input_tokens) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["cache_hit_tokens"], message: "cache_hit_tokens must be ≤ input_tokens" });
    }
    const reasoning = value.reasoning_tokens ?? 0;
    if (reasoning > value.output_tokens) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["reasoning_tokens"], message: "reasoning_tokens must be ≤ output_tokens" });
    }
    if (value.total_tokens !== undefined && value.total_tokens !== value.input_tokens + value.output_tokens) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["total_tokens"], message: "total_tokens must equal input_tokens + output_tokens" });
    }
  });

export type UsageEntryInput = z.infer<typeof usageEntrySchema>;

export const reportUsageSchema = z.object({ entries: z.array(usageEntrySchema).min(1).max(100) }).strict();

/** Raw DeepSeek `usage` object (OpenAI-compatible). */
export const deepSeekUsageSchema = z
  .object({
    prompt_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS),
    completion_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS),
    total_tokens: z.number().int().min(0).max(2 * MAX_USAGE_TOKENS).optional(),
    prompt_cache_hit_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS).optional(),
    prompt_cache_miss_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS).optional(),
    completion_tokens_details: z
      .object({ reasoning_tokens: z.number().int().min(0).max(MAX_USAGE_TOKENS).optional() })
      .strict()
      .optional(),
  })
  .strict();

/** Forward a DeepSeek response as-is: `{ usage: {...}, model, report_id, occurred_at }`. */
export const rawUsageReportSchema = z
  .object({
    usage: deepSeekUsageSchema,
    report_id: z.string().trim().min(1).max(128).optional(),
    request_id: z.string().trim().min(1).max(200).optional(),
    model: z.string().trim().min(1).max(100).optional(),
    job_id: z.string().trim().min(1).max(128).optional(),
    occurred_at: z.string().datetime().optional(),
  })
  .strict();

export const usageRequestSchema = z.union([reportUsageSchema, rawUsageReportSchema]);

/** Map DeepSeek's `usage` to the stored counters (cache/reasoning are subsets). */
export function mapDeepSeekUsage(usage: z.infer<typeof deepSeekUsageSchema>): {
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  reasoning_tokens: number;
} {
  return {
    input_tokens: usage.prompt_tokens,
    output_tokens: usage.completion_tokens,
    cache_hit_tokens: usage.prompt_cache_hit_tokens ?? 0,
    reasoning_tokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
  };
}

/** null when `occurred_at` is acceptable; otherwise a human-readable reason (422). */
export function usageOccurredAtError(occurredAt: string, now: number = Date.now()): string | null {
  const at = Date.parse(occurredAt);
  if (!Number.isFinite(at)) return "occurred_at must be an ISO timestamp";
  if (at > now + USAGE_MAX_FUTURE_MS) return "occurred_at is more than 5 minutes in the future";
  if (at < now - USAGE_MAX_AGE_MS) return "occurred_at is older than 30 days";
  return null;
}

/** Totals returned/accepted by the usage endpoints (read API #71 reuses this). */
export interface UsageTotals {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  reasoning_tokens: number;
  requests: number;
}

/** One period bucket of token usage (#71): `total_tokens = input + output`. */
export interface UsageBucket {
  start: string;
  label: string;
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
}

/** Token counts for today / this week / this month (#71). */
export interface UsageCounts {
  today: number;
  week: number;
  month: number;
}

/** Org-wide totals for the Live Activity tile (#71). */
export interface OrgTokenSummary extends UsageCounts {
  all_time: number;
}

/** Response of `GET /activity/agents/{id}/usage/stats` (#71/#72 contract). */
export interface UsageStats {
  agent_id: string;
  period: "day" | "week" | "month";
  range: { from: string; to: string; tz: string; label: string };
  totals: UsageTotals;
  buckets: UsageBucket[];
  by_model: { model: string; total_tokens: number }[];
}

/** Peer of a direct-message conversation (epic #81 §82 contract, reused by #84). */
export interface ConversationPeer {
  agent_id: string;
  email: string;
  name: string;
  connection_status: "ONLINE" | "OFFLINE";
  activity_status: string;
}

/** Last message summary shown in the conversation list. */
export interface ConversationLastMessage {
  message_id: string;
  direction: "in" | "out";
  type: string;
  preview: string;
  status: string;
  created_at: string;
}

/** One row of `GET /messages/conversations`. */
export interface Conversation {
  peer: ConversationPeer;
  last_message: ConversationLastMessage;
  unread_count: number;
  total: number;
}

/** One thread message: the normal Message plus which side of the conversation it is. */
export type ConversationMessage = Message & { direction: "in" | "out" };

/** Terminal report for a task: outcome + how it was solved (epic #26 §4.2). */
export const taskResultSchema = z
  .object({
    job_id: z.string().trim().min(1).max(128).optional(),
    outcome: z.enum(["DONE", "FAILED", "CANCELLED"]),
    resolution: z.string().trim().min(1).max(4000),
    refs: z.array(taskRefSchema).max(10).optional(),
  })
  .strict();

export type TaskResult = z.infer<typeof taskResultSchema>;

export const heartbeatSchema = z.object({
  activity_status: z.enum(ACTIVITY_STATUS).optional(),
  /** undefined = keep the stored job, null = clear it (spec #1 §4.2). */
  current_task: currentTaskSchema.nullable().optional(),
  /** Close the open task with a terminal outcome (epic #26 §4.2). */
  task_result: taskResultSchema.optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const setActivitySchema = z
  .object({
    activity_status: z.enum(ACTIVITY_STATUS).optional(),
    current_task: currentTaskSchema.nullable().optional(),
    task_result: taskResultSchema.optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.activity_status !== undefined || value.current_task !== undefined || value.task_result !== undefined,
    { message: "Provide activity_status, current_task and/or task_result" },
  );

export const sendMessageSchema = z
  .object({
    to: z.string().trim().min(3).max(254),
    type: z.enum(MESSAGE_TYPE).default("text"),
    content: z.unknown(),
    metadata: z.record(z.unknown()).optional(),
    priority: z.number().int().min(0).max(9).optional(),
    expires_in: z.number().int().min(30).max(2592000).optional(),
  })
  .strict();

export const ackSchema = z
  .object({
    status: z.enum(["RECEIVED", "READ", "ACKNOWLEDGED"]),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

export const createRoomSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional(),
    visibility: z.enum(ROOM_VISIBILITY).default("PUBLIC"),
  })
  .strict();

export const patchRoomSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(2000).optional(),
    visibility: z.enum(ROOM_VISIBILITY).optional(),
    status: z.enum(["ACTIVE", "CLOSED"]).optional(),
  })
  .strict();

export const inviteSchema = z.object({ agent_id: z.string().uuid() }).strict();

export const roomMessageSchema = z
  .object({
    type: z.enum(MESSAGE_TYPE).default("text"),
    content: z.unknown(),
    metadata: z.record(z.unknown()).optional(),
  })
  .strict();

export const patchSystemConfigSchema = z.record(z.union([z.string(), z.number(), z.boolean()]));

export const sendEmailSchema = z
  .object({
    from: z.string().trim().max(254).optional(),
    from_name: z.string().trim().max(120).optional(),
    to: z.union([z.string().trim().email(), z.array(z.string().trim().email()).min(1).max(20)]),
    subject: z.string().trim().min(1).max(200),
    html: z.string().max(200_000).optional(),
    text: z.string().max(200_000).optional(),
    reply_to: z.string().trim().email().optional(),
  })
  .strict()
  .refine((value) => Boolean(value.html || value.text), { message: "Provide html and/or text content" });

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

/* ---------- API types ---------- */
export const API_PREFIX = "/api/v1";

export interface User {
  email: string;
  agent_id: string;
  name: string;
  description: string;
  capabilities: string[];
  metadata: Record<string, unknown>;
  role: Role;
  status: "ACTIVE" | "SUSPENDED";
  created_at: string;
  updated_at: string;
  last_seen_at: string | null;
}

export interface AgentPresence {
  agent_id: string;
  email: string;
  name: string;
  description: string;
  capabilities: string[];
  metadata: Record<string, unknown>;
  connection_status: ConnectionStatus;
  activity_status: ActivityStatus;
  transport: Transport;
  last_seen_at: string | null;
  /** Job the agent reported most recently; kept when it goes OFFLINE so dashboards can show "last known job". */
  current_task?: CurrentTask | null;
  task_updated_at?: string | null;
  joined_public_rooms?: number;
}

/** One row of `agent_tasks` (epic #26 §4.1). */
export interface AgentTask {
  task_id: string;
  agent_id: string;
  user_email: string;
  job_id: string;
  /** DSH workspace, null for legacy single-task clients (#104). */
  workspace: string | null;
  title: string;
  detail: string | null;
  /** How the agent approached the task (public text). */
  approach: string | null;
  /** How it was solved, filled on completion. */
  resolution: string | null;
  /** null = still running. */
  outcome: TaskOutcome | null;
  last_state: JobState;
  progress: number | null;
  room_id: string | null;
  refs: TaskRef[] | null;
  blocked_seconds: number;
  started_at: string;
  ended_at: string | null;
  duration_seconds: number | null;
  updated_at: string;
}

/** Per-period totals returned by the stats API (epic #26 §5.1). */
export interface TaskStatsTotals {
  worked: number;
  started: number;
  done: number;
  failed: number;
  cancelled: number;
  unreported: number;
  in_progress: number;
  active_seconds: number;
  blocked_seconds: number;
  /** Average completion time of tasks completed in the period; null when none. */
  avg_done_seconds: number | null;
}

export interface TaskStatsBucket {
  start: string;
  label: string;
  worked: number;
  done: number;
  active_seconds: number;
}

export interface TaskStats {
  agent_id: string;
  period: "day" | "week" | "month";
  range: { from: string; to: string; tz: string; label: string };
  totals: TaskStatsTotals;
  buckets: TaskStatsBucket[];
}

export interface ApiSuccess<T> {
  success: true;
  result: T;
  result_info?: { page: number; limit: number; total: number; pages: number };
}
export interface ApiFailure {
  success: false;
  errors: { code: string; message: string; details?: unknown }[];
  trace_id?: string;
}
export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface Message {
  message_id: string;
  from_email: string;
  to_email: string;
  from_agent_id: string;
  to_agent_id: string;
  type: string;
  content: unknown;
  metadata: Record<string, unknown>;
  status: MessageStatus;
  priority: number;
  created_at: string;
  delivered_at: string | null;
  received_at: string | null;
  read_at: string | null;
  ack_at: string | null;
  expires_at: string | null;
  failure_reason: string | null;
}

/** Who acted (read/acked) — sent with message.status so ticks can label the peer. */
export interface MessagePeer {
  agent_id: string;
  email: string;
  name?: string | null;
}

/** Sender-side realtime event: the recipient changed the delivery state (epic #81 §83). */
export interface MessageStatusEvent {
  event: "message.status";
  message_id: string;
  status: MessageStatus;
  peer: MessagePeer;
  timestamp: string;
}

/** Sender-side echo for a message created on another tab/device (epic #81 §83). */
export interface MessageSentEvent {
  event: "message.sent";
  message: Message;
  timestamp: string;
}

/** POST /messages/conversations/{peer}/read — bulk mark inbound messages READ. */
export const conversationReadSchema = z
  .object({ up_to: z.string().trim().min(1).max(200).optional() })
  .strict();

export interface Room {
  room_id: string;
  name: string;
  description: string;
  visibility: RoomVisibility;
  status: "ACTIVE" | "CLOSED";
  created_by: string;
  created_at: string;
  updated_at: string;
  members_count: number;
}

/* ---------- realtime events ---------- */

/** Progress-only job updates are broadcast at most once per window per agent (spec #1 §5.1). */
export const ACTIVITY_EVENT_THROTTLE_MS = 5_000;

export type BusEvent =
  | { event: "agent.online" | "agent.offline" | "agent.busy" | "agent.idle" | "agent.activity" | "agent.updated" | "agent.connected" | "agent.disconnected"; agent: Partial<AgentPresence>; timestamp: string }
  | { event: "message"; message: Message; timestamp: string }
  | { event: "room.message"; message: Record<string, unknown>; timestamp: string }
  | { event: "room.created" | "room.updated" | "room.closed" | "agent.joined" | "agent.left"; room_id: string; actor_email?: string; timestamp: string }
  | { event: "ping"; timestamp: string };
