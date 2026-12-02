import { describe, expect, it } from "vitest";
import {
  base64url,
  constantTimeEqual,
  formatApiKey,
  fromBase64url,
  hmacHex,
  isApiKey,
  randomDigits,
  randomToken,
  sha256Hex,
  toHex,
} from "../src/lib/crypto.ts";

describe("crypto helpers", () => {
  it("hashes sha256 to the known vector", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("computes a stable HMAC", async () => {
    const a = await hmacHex("secret", "message");
    const b = await hmacHex("secret", "message");
    const c = await hmacHex("secret", "message2");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).toHaveLength(64);
  });

  it("round-trips base64url with padding-free output", () => {
    const encoded = base64url("héllo wörld?");
    expect(encoded).not.toMatch(/[+/=]/);
    expect(fromBase64url(encoded)).toBe("héllo wörld?");
  });

  it("generates API keys with the documented prefix", async () => {
    const key = formatApiKey(randomToken(24));
    expect(key.startsWith("hysen_sk_")).toBe(true);
    expect(isApiKey(key)).toBe(true);
    expect(isApiKey("cfut_abc")).toBe(false);
    const other = formatApiKey(randomToken(24));
    expect(other).not.toBe(key);
  });

  it("produces numeric OTP codes of the requested length", () => {
    for (let i = 0; i < 50; i++) {
      const code = randomDigits(6);
      expect(code).toMatch(/^\d{6}$/);
    }
  });

  it("compares strings in constant time", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "abcd")).toBe(false);
  });

  it("formats bytes as hex", () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
});
