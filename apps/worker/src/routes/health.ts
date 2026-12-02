import type { RequestContext } from "../env.ts";
import { json } from "../lib/http.ts";
import { emailProviderName } from "../email/provider.ts";
import { countOnline } from "../db/presence.ts";
import { LATEST_MIGRATION, REQUIRED_TABLES } from "../lib/schema.ts";

const startedAt = Date.now();

export async function health(ctx: RequestContext): Promise<Response> {
  return json({
    status: "ok",
    service: "hysen-agent-bus",
    environment: ctx.env.ENVIRONMENT,
    version: "1.0.0",
    uptime_seconds: Math.round((Date.now() - startedAt) / 1000),
  });
}

export async function healthLive(): Promise<Response> {
  return json({ status: "ok" });
}

export async function healthReady(ctx: RequestContext): Promise<Response> {
  const checks: Record<string, { status: string; detail?: string }> = {};
  let ready = true;

  try {
    const row = await ctx.env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
    checks.database = { status: row?.ok === 1 ? "ok" : "degraded" };
    if (row?.ok !== 1) ready = false;
  } catch (err) {
    ready = false;
    checks.database = { status: "error", detail: err instanceof Error ? err.message : String(err) };
  }

  // Schema check (issue #52): production must have run the newest bundled migration.
  try {
    const applied = await ctx.env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>();
    const names = new Set((applied.results ?? []).map((row) => row.name));
    const pending = [LATEST_MIGRATION].filter((name) => !names.has(name));
    // Also verify the physical tables: a migration row without its table is not ready.
    const tableRows = await ctx.env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('agent_tasks', 'agent_usage')",
    ).all<{ name: string }>();
    const present = new Set((tableRows.results ?? []).map((row) => row.name));
    const missingTables = REQUIRED_TABLES.filter((table) => !present.has(table));
    if (pending.length === 0 && missingTables.length === 0) {
      checks.schema = { status: "ok", detail: `${LATEST_MIGRATION} applied` };
    } else {
      ready = false;
      const parts: string[] = [];
      if (pending.length) parts.push(`pending migration(s): ${pending.join(", ")}`);
      if (missingTables.length) parts.push(`missing table(s): ${missingTables.join(", ")}`);
      checks.schema = { status: "degraded", detail: parts.join("; ") };
    }
  } catch (err) {
    ready = false;
    checks.schema = { status: "degraded", detail: `d1_migrations unreadable: ${err instanceof Error ? err.message : String(err)}` };
  }

  const provider = emailProviderName(ctx.env);
  checks.email_provider =
    provider === "console"
      ? { status: "degraded", detail: "console fallback — OTPs are logged, not emailed" }
      : { status: "ok", detail: `${provider} (sending as ${ctx.env.EMAIL_FROM ?? "unknown sender"})` };

  if (ctx.env.OTP_DEBUG === "true") {
    checks.otp_debug = {
      status: "degraded",
      detail: "OTP_DEBUG=true returns login codes in API responses — disable it in production",
    };
  }

  try {
    checks.online_agents = { status: "ok", detail: String(await countOnline(ctx.env.DB)) };
  } catch {
    checks.online_agents = { status: "degraded" };
  }

  return json({ status: ready ? "ready" : "not_ready", checks }, { status: ready ? 200 : 503 });
}
