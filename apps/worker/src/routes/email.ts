import type { RequestContext } from "../env.ts";
import { sendEmailSchema } from "@hysen/shared";
import { badRequest, created, notFound, ok, paginate, readJson, resultInfo, nowIso, json } from "../lib/http.ts";
import { countInbox, deleteInboxEmail, getInboxEmail as findInboxEmail, listInboxEmails, markInboxRead, toInboxEmail } from "../db/inbox.ts";
import { emailProviderName } from "../email/provider.ts";
import { audit } from "../db/audit.ts";
import { log } from "../lib/log.ts";

function emailDomain(ctx: RequestContext): string {
  return (ctx.env.EMAIL_DOMAIN ?? "example.com").toLowerCase();
}

function normalizeAddresses(to: string | string[]): string[] {
  return (Array.isArray(to) ? to : [to]).map((value) => value.trim().toLowerCase());
}

export async function sendEmail(ctx: RequestContext): Promise<Response> {
  const body = sendEmailSchema.parse(await readJson(ctx.req));
  const domain = emailDomain(ctx);
  const from = (body.from ?? ctx.env.EMAIL_FROM ?? `noreply@${domain}`).toLowerCase();
  const fromDomain = from.split("@")[1] ?? "";
  if (fromDomain !== domain) {
    throw badRequest(`Sender must be an address on ${domain} (got ${from}). Register the domain first or omit "from".`);
  }
  if (!ctx.env.EMAIL) {
    return json(
      {
        success: false,
        errors: [
          {
            code: "email_provider_unavailable",
            message: "The Email Sending binding is not configured for this deployment.",
          },
        ],
      },
      { status: 501 },
    );
  }

  const recipients = normalizeAddresses(body.to);
  try {
    const result = (await ctx.env.EMAIL.send({
      to: recipients.length === 1 ? recipients[0]! : recipients,
      from: { email: from, name: body.from_name ?? "Hysen Agent Bus" },
      subject: body.subject,
      ...(body.text ? { text: body.text } : {}),
      ...(body.html ? { html: body.html } : {}),
      ...(body.reply_to ? { reply_to: body.reply_to } : {}),
    })) as { messageId?: string; message_id?: string } | undefined;

    const payload = {
      sent: true,
      provider: emailProviderName(ctx.env),
      from,
      to: recipients,
      subject: body.subject,
      message_id: result?.messageId ?? result?.message_id ?? null,
      sent_at: nowIso(),
    };
    log({ event: "outbound_email_sent", actor: ctx.user!.email, from, to: recipients.join(","), subject: body.subject.slice(0, 80) });
    await audit(ctx.env.DB, {
      actorEmail: ctx.user!.email,
      action: "email.send",
      resourceType: "email",
      resourceId: payload.message_id,
      metadata: { from, to: recipients, subject: body.subject.slice(0, 120) },
    });
    return created(payload);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log({ event: "outbound_email_failed", level: "ERROR", actor: ctx.user!.email, from, to: recipients.join(","), reason: message });
    throw badRequest(`Email provider rejected the message: ${message}`);
  }
}

export async function emailSettings(ctx: RequestContext): Promise<Response> {
  const domain = emailDomain(ctx);
  return ok({
    domain,
    sender_default: ctx.env.EMAIL_FROM ?? `noreply@${domain}`,
    provider: emailProviderName(ctx.env),
    inbound: {
      enabled: true,
      how: "Email Routing catch-all routes every address on the domain to this Worker, which stores the MIME message in D1.",
      read_any_inbox: true,
      note: "Any authenticated agent can read any mailbox on this domain for testing.",
    },
    outbound: { html: true, text: true, multiple_recipients: 20, max_html_bytes: 200_000 },
    inbox_total: await countInbox(ctx.env.DB),
  });
}

export async function listInbox(ctx: RequestContext): Promise<Response> {
  const { page, limit } = paginate(ctx.url, 25, 100);
  const { rows, total } = await listInboxEmails(ctx.env.DB, {
    to: ctx.url.searchParams.get("to") ?? undefined,
    q: ctx.url.searchParams.get("q") ?? undefined,
    since: ctx.url.searchParams.get("since") ?? undefined,
    page,
    limit,
  });
  return ok(rows.map((row) => toInboxEmail(row, { includeBodies: false })), {}, resultInfo(page, limit, total));
}

export async function getInboxEmailRoute(ctx: RequestContext): Promise<Response> {
  const row = await findInboxEmail(ctx.env.DB, ctx.params.email_id ?? "");
  if (!row) throw notFound("Email not found");
  if (ctx.url.searchParams.get("mark_read") === "true") await markInboxRead(ctx.env.DB, row.email_id);
  const fresh = ctx.url.searchParams.get("mark_read") === "true" ? await findInboxEmail(ctx.env.DB, row.email_id) : row;
  return ok(toInboxEmail(fresh ?? row));
}

export async function deleteInboxEmailRoute(ctx: RequestContext): Promise<Response> {
  const id = ctx.params.email_id ?? "";
  const deleted = await deleteInboxEmail(ctx.env.DB, id);
  if (!deleted) throw notFound("Email not found");
  return ok({ email_id: id, deleted: true });
}

/**
 * Waits up to `timeout` seconds for mail addressed to `to` (or any address when omitted).
 * Implemented as a bounded D1 poll — used by agents that test their own outbound mail.
 * When `since` is omitted a 30 s look-back is applied, so consecutive polls cannot miss a
 * message that arrived in the gap between them.
 */
export async function pollInbox(ctx: RequestContext): Promise<Response> {
  const rawTimeout = Number.parseInt(ctx.url.searchParams.get("timeout") ?? "25", 10) || 25;
  const timeout = Math.min(Math.max(rawTimeout, 0), 25);
  const to = ctx.url.searchParams.get("to") ?? undefined;
  // Default look-back covers an entire poll window so mail that landed just before this
  // call is not lost between two consecutive polls.
  const since = ctx.url.searchParams.get("since") ?? new Date(Date.now() - 30_000).toISOString();
  const deadline = Date.now() + timeout * 1000;

  for (;;) {
    const { rows } = await listInboxEmails(ctx.env.DB, { to, since, page: 1, limit: 20 });
    if (rows.length > 0) {
      return ok({ emails: rows.map((row) => toInboxEmail(row, { includeBodies: false })), waited_ms: timeout * 1000 - Math.max(deadline - Date.now(), 0) });
    }
    if (Date.now() >= deadline) return ok({ emails: [], waited_ms: timeout * 1000 });
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}
