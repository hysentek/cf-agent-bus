import { uuid } from "../lib/crypto.ts";
import { jsonColumn, nowIso } from "../lib/http.ts";

export interface InboxRow {
  email_id: string;
  message_id: string | null;
  from_addr: string;
  from_name: string;
  to_addr: string;
  envelope_to: string;
  subject: string;
  text_body: string;
  html_body: string;
  headers: string;
  size_bytes: number;
  raw_preview: string;
  received_at: string;
  read_at: string | null;
}

export interface InboxEmail {
  email_id: string;
  message_id: string | null;
  from: string;
  from_name: string;
  to: string;
  envelope_to: string;
  subject: string;
  text: string;
  html: string;
  headers: { key: string; value: string }[];
  size_bytes: number;
  received_at: string;
  read_at: string | null;
}

export function toInboxEmail(row: InboxRow, options: { includeBodies?: boolean; includeRaw?: boolean } = {}): InboxEmail {
  return {
    email_id: row.email_id,
    message_id: row.message_id,
    from: row.from_addr,
    from_name: row.from_name,
    to: row.to_addr,
    envelope_to: row.envelope_to,
    subject: row.subject,
    text: options.includeBodies === false ? "" : row.text_body,
    html: options.includeBodies === false ? "" : row.html_body,
    headers: jsonColumn<{ key: string; value: string }[]>(row.headers, []),
    size_bytes: row.size_bytes,
    received_at: row.received_at,
    read_at: row.read_at,
  };
}

const MAX_BODY = 200_000;
const MAX_RAW = 120_000;

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n…[truncated ${value.length - max} chars]` : value;
}

export async function insertInboundEmail(
  db: D1Database,
  input: {
    messageId: string | null;
    from: string;
    fromName: string;
    to: string;
    envelopeTo: string;
    subject: string;
    text: string;
    html: string;
    headers: { key: string; value: string }[];
    sizeBytes: number;
    raw: string;
  },
): Promise<InboxRow> {
  const id = uuid();
  await db
    .prepare(
      `INSERT INTO inbox_emails (email_id, message_id, from_addr, from_name, to_addr, envelope_to, subject, text_body, html_body, headers, size_bytes, raw_preview, received_at, read_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL)`,
    )
    .bind(
      id,
      input.messageId,
      input.from,
      input.fromName,
      input.to,
      input.envelopeTo,
      input.subject,
      clip(input.text, MAX_BODY),
      clip(input.html, MAX_BODY),
      JSON.stringify(input.headers.slice(0, 50)),
      input.sizeBytes,
      clip(input.raw, MAX_RAW),
      nowIso(),
    )
    .run();
  const row = await getInboxEmail(db, id);
  if (!row) throw new Error("inbox insert failed");
  return row;
}

export async function getInboxEmail(db: D1Database, id: string): Promise<InboxRow | null> {
  return db.prepare("SELECT * FROM inbox_emails WHERE email_id = ?1").bind(id).first<InboxRow>();
}

export async function listInboxEmails(
  db: D1Database,
  query: { to?: string; q?: string; since?: string; page: number; limit: number },
): Promise<{ rows: InboxRow[]; total: number }> {
  const where: string[] = [];
  const binds: unknown[] = [];
  const param = (v: unknown) => `?${binds.push(v)}`;
  if (query.to) where.push(`(lower(to_addr) = lower(${param(query.to)}) OR lower(envelope_to) = lower(${param(query.to)}))`);
  if (query.q) {
    const like = `%${query.q.toLowerCase()}%`;
    where.push(`(lower(subject) LIKE ${param(like)} OR lower(text_body) LIKE ${param(like)} OR lower(from_addr) LIKE ${param(like)})`);
  }
  if (query.since) where.push(`received_at >= ${param(query.since)}`);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const totalRow = await db.prepare(`SELECT COUNT(*) AS c FROM inbox_emails ${whereSql}`).bind(...binds).first<{ c: number }>();
  const rows = await db
    .prepare(`SELECT * FROM inbox_emails ${whereSql} ORDER BY received_at DESC LIMIT ${param(query.limit)} OFFSET ${param((query.page - 1) * query.limit)}`)
    .bind(...binds)
    .all<InboxRow>();
  return { rows: rows.results ?? [], total: totalRow?.c ?? 0 };
}

export async function markInboxRead(db: D1Database, id: string): Promise<void> {
  await db.prepare("UPDATE inbox_emails SET read_at = ?1 WHERE email_id = ?2 AND read_at IS NULL").bind(nowIso(), id).run();
}

export async function deleteInboxEmail(db: D1Database, id: string): Promise<number> {
  const res = await db.prepare("DELETE FROM inbox_emails WHERE email_id = ?1").bind(id).run();
  return res.meta?.changes ?? 0;
}

export async function countInbox(db: D1Database): Promise<number> {
  const row = await db.prepare("SELECT COUNT(*) AS c FROM inbox_emails").first<{ c: number }>();
  return row?.c ?? 0;
}
