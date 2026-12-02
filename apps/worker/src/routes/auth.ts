import type { RequestContext } from "../env.ts";
import type { Role } from "@hysen/shared";
import { requestOtpSchema, verifyOtpSchema } from "@hysen/shared";
import { hashApiKey, hashOtp, generateApiKey } from "../auth/apikey.ts";
import { signToken, verifyToken } from "../auth/tokens.ts";
import { bearerToken, badRequest, json, ok, rateLimit, readJson, tooMany, unauthorized, clientIp, nowIso } from "../lib/http.ts";
import { isApiKey, randomDigits, sha256Hex, uuid } from "../lib/crypto.ts";
import { intEnv } from "../env.ts";
import { bumpAttempts, consumeAllOtp, consumeOtp, createOtp, lastOtpAt, latestOtp } from "../db/otp.ts";
import { getUserByEmail, insertUser, toUser, updateApiKeyHash } from "../db/users.ts";
import { insertToken, revokeAllTokens, revokeToken } from "../db/tokens.ts";
import { sendOtpEmail } from "../email/provider.ts";
import { audit } from "../db/audit.ts";
import { log } from "../lib/log.ts";

const TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;

export async function requestOtp(ctx: RequestContext): Promise<Response> {
  const body = requestOtpSchema.parse(await readJson(ctx.req));
  const ttl = intEnv(ctx.env.OTP_TTL_SECONDS, 300);
  const cooldown = intEnv(ctx.env.OTP_RESEND_COOLDOWN_SECONDS, 60);

  rateLimit(`otp:ip:${clientIp(ctx)}`, 15, 60);
  rateLimit(`otp:email:${body.email}`, 5, 600);

  const last = await lastOtpAt(ctx.env.DB, body.email);
  if (last && Date.now() - Date.parse(last) < cooldown * 1000) {
    const retryAfter = Math.ceil((cooldown * 1000 - (Date.now() - Date.parse(last))) / 1000);
    throw tooMany(`Please wait ${retryAfter}s before requesting another code`);
  }

  const otp = randomDigits(6);
  await createOtp(ctx.env.DB, {
    id: uuid(),
    email: body.email,
    otpHash: await hashOtp(ctx.env, body.email, otp),
    expiresAt: new Date(Date.now() + ttl * 1000).toISOString(),
  });

  const delivery = await sendOtpEmail(ctx.env, { email: body.email, otp, ttlSeconds: ttl });
  const debug = ctx.env.OTP_DEBUG === "true";
  if (debug) log({ event: "otp_debug_code", level: "WARN", email: body.email, otp });

  return ok({
    sent: true,
    email: body.email,
    expires_in: ttl,
    provider: delivery.provider,
    delivered: delivery.delivered,
    ...(debug ? { debug_otp: otp } : {}),
    hint: delivery.delivered ? undefined : "Email provider unavailable: set OTP_DEBUG=true or configure a sending domain.",
  });
}

export async function verifyOtp(ctx: RequestContext): Promise<Response> {
  const body = verifyOtpSchema.parse(await readJson(ctx.req));
  const maxAttempts = intEnv(ctx.env.OTP_MAX_ATTEMPTS, 5);
  const row = await latestOtp(ctx.env.DB, body.email);
  if (!row) throw badRequest("No active code. Request a new one.");
  if (Date.parse(row.expires_at) < Date.now()) throw badRequest("Code expired. Request a new one.");
  if (row.attempts >= maxAttempts) throw tooMany("Too many attempts. Request a new code.");

  const expected = await hashOtp(ctx.env, body.email, body.otp);
  if (expected !== row.otp_hash) {
    const attempts = await bumpAttempts(ctx.env.DB, row.id);
    throw unauthorized(`Invalid code (${maxAttempts - attempts} attempts left)`);
  }

  await consumeOtp(ctx.env.DB, row.id);
  await consumeAllOtp(ctx.env.DB, body.email);

  let userRow = await getUserByEmail(ctx.env.DB, body.email);
  let plaintextApiKey: string | undefined;
  if (!userRow) {
    const adminEmails = (ctx.env.ADMIN_EMAIL ?? "")
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const role: Role = adminEmails.includes(body.email.toLowerCase()) ? "ADMIN" : "USER";
    const generated = await generateApiKey(ctx.env);
    plaintextApiKey = generated.plaintext;
    userRow = await insertUser(ctx.env.DB, {
      email: body.email,
      name: body.email.split("@")[0] ?? "Agent",
      role,
      apiKeyHash: generated.hash,
    });
  }

  const user = toUser(userRow);
  const jti = uuid();
  const accessToken = await signToken(ctx.env, {
    sub: user.email,
    agent_id: user.agent_id,
    role: user.role,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
    jti,
  });
  await insertToken(ctx.env.DB, {
    tokenId: jti,
    userEmail: user.email,
    tokenHash: await sha256Hex(accessToken),
    expiresAt: new Date(Date.now() + TOKEN_TTL_SECONDS * 1000).toISOString(),
  });

  await audit(ctx.env.DB, { actorEmail: user.email, action: "auth.login", resourceType: "account", resourceId: user.email });
  return ok({
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: TOKEN_TTL_SECONDS,
    user,
    ...(plaintextApiKey ? { api_key: plaintextApiKey } : {}),
    is_new_account: Boolean(plaintextApiKey),
  });
}

export async function logout(ctx: RequestContext): Promise<Response> {
  const token = bearerToken(ctx.req);
  if (!token) throw unauthorized();
  if (isApiKey(token)) throw badRequest("API keys cannot be logged out. Regenerate the key instead.");
  const verified = await verifyToken(ctx.env, token);
  if (verified) {
    await revokeToken(ctx.env.DB, verified.payload.jti, verified.payload.sub);
    await audit(ctx.env.DB, { actorEmail: verified.payload.sub, action: "auth.logout", resourceType: "token", resourceId: verified.payload.jti });
  }
  return ok({ revoked: true });
}

export async function regenerateApiKey(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const generated = await generateApiKey(ctx.env);
  await updateApiKeyHash(ctx.env.DB, user.email, generated.hash);
  await revokeAllTokens(ctx.env.DB, user.email);
  await audit(ctx.env.DB, { actorEmail: user.email, action: "api_key.regenerate", resourceType: "account", resourceId: user.email });
  return ok({ api_key: generated.plaintext, message: "Previous API key invalidated. Store this key now; it is shown once." });
}

export async function revokeTokenRoute(ctx: RequestContext): Promise<Response> {
  const user = ctx.user!;
  const body = (await readJson(ctx.req).catch(() => ({}))) as { token_id?: string };
  const token = bearerToken(ctx.req);
  if (body.token_id) {
    const changed = await revokeToken(ctx.env.DB, body.token_id, user.email);
    if (!changed) throw badRequest("Token not found or already revoked");
    return ok({ revoked: true, token_id: body.token_id });
  }
  if (token && !isApiKey(token)) {
    const verified = await verifyToken(ctx.env, token);
    if (verified) {
      await revokeToken(ctx.env.DB, verified.payload.jti, user.email);
      return ok({ revoked: true, token_id: verified.payload.jti });
    }
  }
  await revokeAllTokens(ctx.env.DB, user.email);
  return ok({ revoked: true, all: true });
}
