import { describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { signToken, verifyToken } from "../src/auth/tokens.ts";
import { hashApiKey } from "../src/auth/apikey.ts";

const env = { TOKEN_SIGNING_SECRET: "test-secret", ENVIRONMENT: "test" } as Env;

const payload = {
  sub: "agent@example.com",
  agent_id: "11111111-1111-4111-8111-111111111111",
  role: "USER" as const,
  iat: Math.floor(Date.now() / 1000),
  exp: Math.floor(Date.now() / 1000) + 3600,
  jti: "22222222-2222-4222-8222-222222222222",
};

describe("bearer tokens", () => {
  it("signs and verifies a token", async () => {
    const token = await signToken(env, payload);
    expect(token.split(".")).toHaveLength(3);
    const verified = await verifyToken(env, token);
    expect(verified?.payload.sub).toBe(payload.sub);
    expect(verified?.payload.role).toBe("USER");
    expect(verified?.signatureValid).toBe(true);
  });

  it("rejects tampered payloads", async () => {
    const token = await signToken(env, payload);
    const [header, body, signature] = token.split(".") as [string, string, string];
    const forgedBody = btoa(JSON.stringify({ ...payload, role: "ADMIN" })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect(await verifyToken(env, `${header}.${forgedBody}.${signature}`)).toBeNull();
    expect(await verifyToken(env, `${header}.${body}.deadbeef`)).toBeNull();
  });

  it("rejects a token signed with another secret", async () => {
    const other = { TOKEN_SIGNING_SECRET: "different", ENVIRONMENT: "test" } as Env;
    const token = await signToken(other, payload);
    expect(await verifyToken(env, token)).toBeNull();
  });

  it("rejects expired tokens", async () => {
    const expired = { ...payload, exp: Math.floor(Date.now() / 1000) - 10 };
    const token = await signToken(env, expired);
    expect(await verifyToken(env, token)).toBeNull();
  });

  it("rejects malformed tokens", async () => {
    expect(await verifyToken(env, "not-a-token")).toBeNull();
    expect(await verifyToken(env, "a.b")).toBeNull();
  });
});

describe("api key hashing", () => {
  it("is deterministic and pepper dependent", async () => {
    const a = await hashApiKey(env, "hysen_sk_abc");
    const b = await hashApiKey(env, "hysen_sk_abc");
    const c = await hashApiKey(env, "hysen_sk_abd");
    const other = await hashApiKey({ ...env, TOKEN_SIGNING_SECRET: "pepper2" } as Env, "hysen_sk_abc");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toBe(other);
  });
});
