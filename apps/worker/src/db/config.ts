import { nowIso } from "../lib/http.ts";

export async function getConfigMap(db: D1Database): Promise<Record<string, string>> {
  const res = await db.prepare("SELECT config_key, config_value FROM system_configs").all<{ config_key: string; config_value: string }>();
  const out: Record<string, string> = {};
  for (const row of res.results ?? []) out[row.config_key] = row.config_value;
  return out;
}

export async function setConfig(db: D1Database, entries: Record<string, string | number | boolean>, updatedBy: string): Promise<void> {
  const at = nowIso();
  const stmts = Object.entries(entries).map(([key, value]) =>
    db
      .prepare(
        "INSERT INTO system_configs (config_key, config_value, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(config_key) DO UPDATE SET config_value = ?2, updated_by = ?3, updated_at = ?4",
      )
      .bind(key, String(value), updatedBy, at),
  );
  if (stmts.length) await db.batch(stmts);
}

export async function isMaintenanceMode(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT config_value FROM system_configs WHERE config_key = 'maintenance_mode'").first<{ config_value: string }>();
  return row?.config_value === "true";
}
