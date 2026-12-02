import type { Env } from "../env.ts";
import { formatApiKey, hmacHex, randomToken, sha256Hex } from "../lib/crypto.ts";

export async function generateApiKey(env: Env): Promise<{ plaintext: string; hash: string }> {
  const secret = randomToken(24);
  const plaintext = formatApiKey(secret);
  return { plaintext, hash: await hashApiKey(env, plaintext) };
}

export async function hashApiKey(env: Env, key: string): Promise<string> {
  const pepper = env.TOKEN_SIGNING_SECRET ?? "dev-pepper";
  return hmacHex(pepper, `apikey:${key}`);
}

export async function hashOtp(env: Env, email: string, otp: string): Promise<string> {
  const pepper = env.TOKEN_SIGNING_SECRET ?? "dev-pepper";
  return sha256Hex(`otp:${pepper}:${email}:${otp}`);
}
