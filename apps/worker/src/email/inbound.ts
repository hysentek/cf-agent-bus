import PostalMime from "postal-mime";
import type { Env } from "../env.ts";
import { insertInboundEmail } from "../db/inbox.ts";
import { log } from "../lib/log.ts";

/**
 * Receives mail for the configured EMAIL_DOMAIN (Email Routing catch-all -> this Worker)
 * and stores a searchable copy in D1 so agents can read any inbox for testing.
 */
export async function handleInboundEmail(
  message: ForwardableEmailMessage,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  const raw = await new Response(message.raw).arrayBuffer();
  let parsed: Awaited<ReturnType<typeof PostalMime.parse>> | null = null;
  try {
    parsed = await PostalMime.parse(raw);
  } catch (err) {
    log({ event: "inbound_email_parse_failed", level: "WARN", reason: err instanceof Error ? err.message : String(err) });
  }

  const headers = (parsed?.headers ?? []).map((h) => ({ key: h.key, value: typeof h.value === "string" ? h.value : String(h.value) }));
  const text = parsed?.text ?? "";
  const html = typeof parsed?.html === "string" ? parsed.html : "";

  try {
    await insertInboundEmail(env.DB, {
      messageId: parsed?.messageId ?? null,
      from: parsed?.from?.address ?? message.from,
      fromName: parsed?.from?.name ?? "",
      to: parsed?.to?.[0]?.address ?? message.to,
      envelopeTo: message.to,
      subject: parsed?.subject ?? "",
      text,
      html,
      headers,
      sizeBytes: raw.byteLength,
      raw: new TextDecoder().decode(raw.slice(0, 120_000)),
    });
    log({
      event: "inbound_email_stored",
      to: message.to,
      from: message.from,
      subject: parsed?.subject ?? "",
      size: raw.byteLength,
    });
  } catch (err) {
    log({
      event: "inbound_email_store_failed",
      level: "ERROR",
      to: message.to,
      from: message.from,
      reason: err instanceof Error ? err.message : String(err),
    });
    // Let the sending MTA retry instead of silently dropping mail.
    throw err;
  }
}
