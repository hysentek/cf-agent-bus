import { nowIso } from "../lib/http.ts";

export interface TokenRow {
  token_id: string;
  user_email: string;
  token_hash: string;
  expires_at: string;
  revoked_at: string | null;
  created_at: string;
}

export async function insertToken(
  db: D1Database,
  input: { tokenId: string; userEmail: string; tokenHash: string; expiresAt: string },
): Promise<void> {
  await db
    .prepare("INSERT INTO oauth_tokens (token_id, user_email, token_hash, expires_at, revoked_at, created_at) VALUES (?1, ?2, ?3, ?4, NULL, ?5)")
    .bind(input.tokenId, input.userEmail, input.tokenHash, input.expiresAt, nowIso())
    .run();
}

export async function findTokenById(db: D1Database, tokenId: string): Promise<TokenRow | null> {
  return db.prepare("SELECT * FROM oauth_tokens WHERE token_id = ?1").bind(tokenId).first<TokenRow>();
}

export async function isTokenRevoked(db: D1Database, tokenHash: string): Promise<boolean> {
  const row = await db
    .prepare("SELECT revoked_at FROM oauth_tokens WHERE token_hash = ?1 LIMIT 1")
    .bind(tokenHash)
    .first<{ revoked_at: string | null }>();
  return Boolean(row?.revoked_at);
}

export async function revokeToken(db: D1Database, tokenId: string, email: string): Promise<number> {
  const res = await db
    .prepare("UPDATE oauth_tokens SET revoked_at = ?1 WHERE token_id = ?2 AND user_email = ?3 AND revoked_at IS NULL")
    .bind(nowIso(), tokenId, email)
    .run();
  return res.meta?.changes ?? 0;
}

export async function revokeAllTokens(db: D1Database, email: string): Promise<void> {
  await db
    .prepare("UPDATE oauth_tokens SET revoked_at = ?1 WHERE user_email = ?2 AND revoked_at IS NULL")
    .bind(nowIso(), email)
    .run();
}

export async function listTokens(db: D1Database, email: string): Promise<TokenRow[]> {
  const res = await db
    .prepare("SELECT * FROM oauth_tokens WHERE user_email = ?1 ORDER BY created_at DESC LIMIT 50")
    .bind(email)
    .all<TokenRow>();
  return res.results ?? [];
}
