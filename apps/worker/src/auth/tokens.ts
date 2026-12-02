import type { Env } from "../env.ts";
import { base64url, constantTimeEqual, fromBase64url, hmacHex } from "../lib/crypto.ts";
import { log } from "../lib/log.ts";

export interface TokenPayload {
  sub: string;
  agent_id: string;
  role: "USER" | "ADMIN";
  iat: number;
  exp: number;
  jti: string;
  scopes?: string[];
}

const DEV_SECRET = "dev-insecure-token-signing-secret-change-me";

function secret(env: Env): string {
  if (env.TOKEN_SIGNING_SECRET) return env.TOKEN_SIGNING_SECRET;
  log({ event: "token_signing_secret_missing", level: "WARN", environment: env.ENVIRONMENT });
  return DEV_SECRET;
}

/** OAuth-compatible signed bearer token: base64url(header).base64url(payload).base64url(hmac). */
export async function signToken(env: Env, payload: TokenPayload): Promise<string> {
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(payload));
  const signature = base64url(await hmacHex(secret(env), `${header}.${body}`));
  return `${header}.${body}.${signature}`;
}

export async function verifyToken(
  env: Env,
  token: string,
): Promise<{ payload: TokenPayload; signatureValid: boolean } | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];
  const expected = base64url(await hmacHex(secret(env), `${header}.${body}`));
  const valid = constantTimeEqual(expected, signature);
  if (!valid) return null;
  let payload: TokenPayload;
  try {
    payload = JSON.parse(fromBase64url(body)) as TokenPayload;
  } catch {
    return null;
  }
  if (typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) return null;
  return { payload, signatureValid: true };
}
