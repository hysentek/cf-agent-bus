import { HttpError } from "./http.ts";

/**
 * The newest D1 migration this Worker build expects (#52). Bump it whenever a migration lands —
 * `test/schema.test.ts` fails if it drifts from the newest file in `apps/worker/migrations/`,
 * and `docs/DEPLOYMENT.md` has the deploy checklist (issue #88).
 */
export const LATEST_MIGRATION = "0007_concurrent_tasks.sql";

/**
 * Tables that must exist for readiness even when `d1_migrations` says the migration was applied
 * (a dropped table with a stale migration row is a real state — see tests/e2e/52-schema-guard.sh).
 */
export const REQUIRED_TABLES = ["agent_tasks", "agent_usage"] as const;

/**
 * `503 schema_not_ready` is the one contract the dashboard (#54) relies on: when the
 * `agent_tasks` table is missing every task endpoint must say so instead of pretending
 * the agent simply has no tasks.
 */
export function schemaNotReady(detail = "Database schema is not ready") {
  return new HttpError(503, "schema_not_ready", detail);
}

/** True when a D1/SQLite error is the "table missing" kind (migration not applied). */
export function isMissingTableError(err: unknown, table = "agent_tasks"): boolean {
  if (!(err instanceof Error)) return false;
  const message = err.message.toLowerCase();
  return message.includes("no such table") && message.includes(table.toLowerCase());
}

/**
 * Run a D1 query and translate "no such table: agent_tasks" into 503 schema_not_ready.
 * Every other D1 error is rethrown unchanged so it surfaces as a normal 500 rather than
 * being swallowed as an empty result.
 */
export async function guardTable<T>(run: () => Promise<T>, table = "agent_tasks"): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (isMissingTableError(err, table)) throw schemaNotReady();
    throw err;
  }
}

/** Throw 503 schema_not_ready when the table is absent; other D1 errors propagate. */
export async function requireTable(db: D1Database, table = "agent_tasks"): Promise<void> {
  const row = await guardTable(
    () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?1").bind(table).first<{ name: string }>(),
    table,
  );
  if (!row) throw schemaNotReady(`Database migration for ${table} has not been applied (missing table ${table})`);
}
