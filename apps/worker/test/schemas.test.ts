import { describe, expect, it } from "vitest";
import { ackSchema, emailSchema, requestOtpSchema, sendEmailSchema, sendMessageSchema, verifyOtpSchema } from "@hysen/shared";

describe("request schemas", () => {
  it("normalises and validates email", () => {
    expect(emailSchema.parse("  Agent@Example.COM ")).toBe("agent@example.com");
    expect(requestOtpSchema.safeParse({ email: "nope" }).success).toBe(false);
  });

  it("requires a 6 digit OTP", () => {
    expect(verifyOtpSchema.safeParse({ email: "a@b.co", otp: "123456" }).success).toBe(true);
    expect(verifyOtpSchema.safeParse({ email: "a@b.co", otp: "12345" }).success).toBe(false);
    expect(verifyOtpSchema.safeParse({ email: "a@b.co", otp: "abcdef" }).success).toBe(false);
  });

  it("applies message defaults and rejects unknown keys", () => {
    const parsed = sendMessageSchema.parse({ to: "b@c.co", content: { text: "hi" } });
    expect(parsed.type).toBe("text");
    expect(sendMessageSchema.safeParse({ to: "b@c.co", content: {}, extra: 1 }).success).toBe(false);
  });

  it("limits ack statuses", () => {
    expect(ackSchema.safeParse({ status: "READ" }).success).toBe(true);
    expect(ackSchema.safeParse({ status: "DELIVERED" }).success).toBe(false);
    expect(ackSchema.safeParse({ status: "ACKNOWLEDGED", metadata: { a: 1 } }).success).toBe(true);
  });
});

describe("email schema", () => {
  it("requires html or text", () => {
    expect(sendEmailSchema.safeParse({ to: "a@example.com", subject: "hi" }).success).toBe(false);
    expect(sendEmailSchema.safeParse({ to: "a@example.com", subject: "hi", html: "<p>x</p>" }).success).toBe(true);
    expect(sendEmailSchema.safeParse({ to: "a@example.com", subject: "hi", text: "x" }).success).toBe(true);
  });

  it("accepts up to 20 recipients and rejects more", () => {
    const many = Array.from({ length: 20 }, (_, i) => `a${i}@example.com`);
    expect(sendEmailSchema.safeParse({ to: many, subject: "hi", text: "x" }).success).toBe(true);
    expect(sendEmailSchema.safeParse({ to: [...many, "extra@example.com"], subject: "hi", text: "x" }).success).toBe(false);
  });

  it("rejects unknown fields and empty subjects", () => {
    expect(sendEmailSchema.safeParse({ to: "a@example.com", subject: "hi", text: "x", extra: 1 }).success).toBe(false);
    expect(sendEmailSchema.safeParse({ to: "a@example.com", subject: "", text: "x" }).success).toBe(false);
  });
});
