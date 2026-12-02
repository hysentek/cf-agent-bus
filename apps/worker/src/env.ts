export interface EmailMessageLike {
  to: string | string[];
  from: { email: string; name?: string };
  subject: string;
  text?: string;
  html?: string;
  reply_to?: string;
}

/** Structural type for the `send_email` binding (kept loose so the worker typechecks without newer types). */
export interface SendEmailLike {
  send(message: EmailMessageLike): Promise<unknown>;
}

export interface Env {
  DB: D1Database;
  BUS: DurableObjectNamespace;
  ASSETS: Fetcher;
  EMAIL?: SendEmailLike;
  TOKEN_SIGNING_SECRET?: string;
  ENVIRONMENT: string;
  ADMIN_EMAIL: string;
  OTP_TTL_SECONDS: string;
  OTP_MAX_ATTEMPTS: string;
  OTP_RESEND_COOLDOWN_SECONDS: string;
  POLL_MAX_TIMEOUT_SECONDS: string;
  HEARTBEAT_INTERVAL_SECONDS: string;
  OFFLINE_TIMEOUT_SECONDS: string;
  MESSAGE_TTL_SECONDS: string;
  RETRY_MAX_ATTEMPTS: string;
  /** Set to "true" to return the OTP in the API response (local/dev only). */
  OTP_DEBUG?: string;
  /** Address used as the sender when the Email Sending binding is available. */
  EMAIL_FROM?: string;
  /** Domain onboarded for Email Sending / Email Routing; agents may send from any address on it. */
  EMAIL_DOMAIN?: string;
  /** Shared read-only key that lets a not-yet-registered agent read the inbound mailbox (OTP bootstrap). */
  INBOX_API_KEY?: string;
}

export interface AuthUser {
  email: string;
  agent_id: string;
  role: "USER" | "ADMIN";
  name: string;
}

export interface RequestContext {
  env: Env;
  ctx: ExecutionContext;
  req: Request;
  url: URL;
  traceId: string;
  user?: AuthUser;
  params: Record<string, string>;
  /** True when the request authenticated with the shared INBOX_API_KEY. */
  inboxService?: boolean;
}

export function intEnv(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function getBus(env: Env): DurableObjectStub {
  return env.BUS.get(env.BUS.idFromName("global"));
}
