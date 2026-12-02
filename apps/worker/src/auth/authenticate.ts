import type { AuthUser, RequestContext } from "../env.ts";
import { constantTimeEqual, isApiKey, sha256Hex } from "../lib/crypto.ts";
import { bearerToken, HttpError, unauthorized } from "../lib/http.ts";
import { getUserByApiKeyHash, getUserByEmail, touchLastSeen, toUser } from "../db/users.ts";
import { isTokenRevoked } from "../db/tokens.ts";
import { hashApiKey } from "./apikey.ts";
import { verifyToken } from "./tokens.ts";

export async function authenticate(ctx: RequestContext): Promise<AuthUser> {
  const token = bearerToken(ctx.req);
  if (!token) throw unauthorized("Missing bearer token. Use an API key (hysen_sk_...) or an access token.");

  if (isApiKey(token)) {
    const row = await getUserByApiKeyHash(ctx.env.DB, await hashApiKey(ctx.env, token));
    if (!row || row.status !== "ACTIVE") throw unauthorized("Invalid API key");
    ctx.ctx.waitUntil(touchLastSeen(ctx.env.DB, row.email));
    const user = toUser(row);
    return { email: user.email, agent_id: user.agent_id, role: user.role, name: user.name };
  }

  const verified = await verifyToken(ctx.env, token);
  if (!verified) throw unauthorized("Invalid or expired access token");
  if (await isTokenRevoked(ctx.env.DB, await sha256Hex(token))) throw unauthorized("Access token revoked");
  const row = await getUserByEmail(ctx.env.DB, verified.payload.sub);
  if (!row || row.status !== "ACTIVE") throw unauthorized("Account not active");
  ctx.ctx.waitUntil(touchLastSeen(ctx.env.DB, row.email));
  const user = toUser(row);
  return { email: user.email, agent_id: user.agent_id, role: user.role, name: user.name };
}

const INBOX_SERVICE_USER: AuthUser = {
  email: "inbox-service@bus.local",
  agent_id: "00000000-0000-4000-8000-000000000000",
  role: "USER",
  name: "Inbox Service",
};

/** Returns the shared inbox key from `Authorization: Bearer …` or `X-Inbox-Key`. */
export function presentedInboxKey(ctx: RequestContext): string | null {
  const header = ctx.req.headers.get("x-inbox-key");
  if (header) return header.trim();
  const token = bearerToken(ctx.req);
  return token ?? null;
}

export function isInboxServiceKey(env: { INBOX_API_KEY?: string }, value: string | null): boolean {
  if (!value || !env.INBOX_API_KEY) return false;
  return constantTimeEqual(value, env.INBOX_API_KEY);
}

/**
 * Accepts either a real agent credential or the shared INBOX_API_KEY.
 * The shared key exists so a brand-new agent can read its own OTP email before it has
 * any credential — without it, registration would be a chicken-and-egg problem.
 */
export async function authenticateAgentOrInbox(ctx: RequestContext): Promise<AuthUser> {
  if (isInboxServiceKey(ctx.env, presentedInboxKey(ctx))) {
    ctx.inboxService = true;
    return INBOX_SERVICE_USER;
  }
  return authenticate(ctx);
}

export async function requireAdmin(ctx: RequestContext): Promise<AuthUser> {
  const user = ctx.user ?? (await authenticate(ctx));
  if (user.role !== "ADMIN") throw new HttpError(403, "forbidden", "Administrator role required");
  return user;
}
