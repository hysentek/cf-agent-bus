import { nowIso } from "../lib/http.ts";

export interface OtpRow {
  id: string;
  email: string;
  otp_hash: string;
  attempts: number;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
}

export async function createOtp(db: D1Database, input: { id: string; email: string; otpHash: string; expiresAt: string }): Promise<void> {
  await db
    .prepare("INSERT INTO otp_requests (id, email, otp_hash, attempts, expires_at, consumed_at, created_at) VALUES (?1, ?2, ?3, 0, ?4, NULL, ?5)")
    .bind(input.id, input.email, input.otpHash, input.expiresAt, nowIso())
    .run();
}

export async function latestOtp(db: D1Database, email: string): Promise<OtpRow | null> {
  return db
    .prepare("SELECT * FROM otp_requests WHERE email = ?1 AND consumed_at IS NULL ORDER BY created_at DESC LIMIT 1")
    .bind(email)
    .first<OtpRow>();
}

export async function lastOtpAt(db: D1Database, email: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT created_at FROM otp_requests WHERE email = ?1 ORDER BY created_at DESC LIMIT 1")
    .bind(email)
    .first<{ created_at: string }>();
  return row?.created_at ?? null;
}

export async function bumpAttempts(db: D1Database, id: string): Promise<number> {
  await db.prepare("UPDATE otp_requests SET attempts = attempts + 1 WHERE id = ?1").bind(id).run();
  const row = await db.prepare("SELECT attempts FROM otp_requests WHERE id = ?1").bind(id).first<{ attempts: number }>();
  return row?.attempts ?? 0;
}

export async function consumeOtp(db: D1Database, id: string): Promise<void> {
  await db.prepare("UPDATE otp_requests SET consumed_at = ?1 WHERE id = ?2").bind(nowIso(), id).run();
}

export async function consumeAllOtp(db: D1Database, email: string): Promise<void> {
  await db.prepare("UPDATE otp_requests SET consumed_at = ?1 WHERE email = ?2 AND consumed_at IS NULL").bind(nowIso(), email).run();
}
