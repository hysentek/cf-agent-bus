import { uuid } from "../lib/crypto.ts";
import { nowIso } from "../lib/http.ts";

export interface AuditRow {
  audit_id: string;
  actor_email: string;
  action: string;
  resource_type: string;
  resource_id: string | null;
  metadata: string;
  created_at: string;
}

export async function audit(
  db: D1Database,
  entry: { actorEmail: string; action: string; resourceType: string; resourceId?: string | null; metadata?: Record<string, unknown> },
): Promise<void> {
  await db
    .prepare("INSERT INTO audit_logs (audit_id, actor_email, action, resource_type, resource_id, metadata, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
    .bind(
      uuid(),
      entry.actorEmail,
      entry.action,
      entry.resourceType,
      entry.resourceId ?? null,
      JSON.stringify(entry.metadata ?? {}),
      nowIso(),
    )
    .run();
}

export async function listAudit(db: D1Database, page: number, limit: number): Promise<{ rows: AuditRow[]; total: number }> {
  const offset = (page - 1) * limit;
  const totalRow = await db.prepare("SELECT COUNT(*) AS c FROM audit_logs").first<{ c: number }>();
  const res = await db
    .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?1 OFFSET ?2")
    .bind(limit, offset)
    .all<AuditRow>();
  return { rows: res.results ?? [], total: totalRow?.c ?? 0 };
}
