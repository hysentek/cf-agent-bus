import type { Env } from "../env.ts";
import { errorToMessage, log } from "../lib/log.ts";

export interface DeliveryResult {
  delivered: boolean;
  provider: string;
  error?: string;
}

const FROM_FALLBACK = "noreply@example.com";

export function emailProviderName(env: Env): string {
  return env.EMAIL ? "cloudflare-email-sending" : "console";
}

/**
 * Sends the OTP through the Cloudflare Email Sending binding when available.
 * The console provider is a documented fallback: it logs a structured event and,
 * when OTP_DEBUG=true, the code is also returned to the caller by the route.
 */
export async function sendOtpEmail(
  env: Env,
  input: { email: string; otp: string; ttlSeconds: number },
): Promise<DeliveryResult> {
  const from = env.EMAIL_FROM ?? FROM_FALLBACK;
  if (!env.EMAIL) {
    log({ event: "otp_email_console_fallback", email: input.email, provider: "console", level: "WARN" });
    return { delivered: false, provider: "console" };
  }
  try {
    await env.EMAIL.send({
      to: input.email,
      from: { email: from, name: "Hysen Agent Bus" },
      subject: `Your Hysen Agent Bus code: ${input.otp}`,
      text: `Your verification code is ${input.otp}. It expires in ${Math.round(input.ttlSeconds / 60)} minutes.`,
      html: `<p>Your verification code is</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${input.otp}</p><p>It expires in ${Math.round(input.ttlSeconds / 60)} minutes.</p>`,
    });
    log({ event: "otp_email_sent", email: input.email, provider: "cloudflare-email-sending" });
    return { delivered: true, provider: "cloudflare-email-sending" };
  } catch (err) {
    log({
      event: "otp_email_failed",
      level: "ERROR",
      email: input.email,
      provider: "cloudflare-email-sending",
      reason: errorToMessage(err),
    });
    return { delivered: false, provider: "cloudflare-email-sending", error: errorToMessage(err) };
  }
}
