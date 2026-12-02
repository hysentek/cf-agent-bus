import { describe, expect, it } from "vitest";
import { HttpError } from "../src/lib/http.ts";
import { LATEST_MIGRATION, isMissingTableError, requireTable, schemaNotReady } from "../src/lib/schema.ts";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { requireAgentTasksTable, tasksIntersecting } from "../src/db/taskHistory.ts";
import { taskCounts } from "../src/services/taskHistory.ts";
import { healthReady } from "../src/routes/health.ts";

/**
 * Minimal D1 stub: `prepare()` returns an object whose `first`/`all` behaviour is chosen by
 * the test. It is enough for the schema guard, which only needs to see the query result or
 * the error D1 would throw.
 */
function fakeDb(behaviour: {
  first?: () => Promise<unknown>;
  all?: (sql?: string) => Promise<{ results: unknown[] }>;
}): D1Database {
  const make = (sql?: string) => ({
    bind: () => ({
      first: behaviour.first ?? (async () => null),
      all: () => behaviour.all?.(sql) ?? Promise.resolve({ results: [] }),
    }),
    first: behaviour.first ?? (async () => null),
    all: () => behaviour.all?.(sql) ?? Promise.resolve({ results: [] }),
  });
  return {
    prepare: (sql?: string) => make(sql),
  } as unknown as D1Database;
}

const errorCode = (err: unknown): string | undefined => (err instanceof HttpError ? err.code : undefined);
const errorStatus = (err: unknown): number | undefined => (err instanceof HttpError ? err.status : undefined);

describe("schema guard (#52)", () => {
  it("answers 503 schema_not_ready when agent_tasks is missing", async () => {
    const db = fakeDb({ first: async () => null });
    await expect(requireAgentTasksTable(db)).rejects.toSatisfy(
      (err: unknown) => errorStatus(err) === 503 && errorCode(err) === "schema_not_ready",
    );
  });

  it("maps D1's 'no such table' error to 503 as well", async () => {
    const db = fakeDb({
      first: async () => {
        throw new Error("D1_ERROR: no such table: agent_tasks: SQLITE_ERROR");
      },
    });
    await expect(requireTable(db)).rejects.toSatisfy((err: unknown) => errorCode(err) === "schema_not_ready");
  });

  it("does not swallow other D1 errors", async () => {
    const boom = new Error("D1_ERROR: network unavailable");
    const db = fakeDb({
      first: async () => {
        throw boom;
      },
    });
    await expect(requireTable(db)).rejects.toBe(boom);
    expect(isMissingTableError(boom)).toBe(false);
  });

  it("does not cache a transient failure (no sticky 'table absent')", async () => {
    let calls = 0;
    const db = fakeDb({
      first: async () => {
        calls += 1;
        if (calls === 1) throw new Error("D1 transient hiccup");
        return { name: "agent_tasks" };
      },
    });
    await expect(requireTable(db)).rejects.toThrow("transient");
    await expect(requireTable(db)).resolves.toBeUndefined();
  });

  it("propagates 503 from a task query instead of returning []", async () => {
    const db = fakeDb({
      all: async () => {
        throw new Error("D1_ERROR: no such table: agent_tasks: SQLITE_ERROR");
      },
    });
    await expect(tasksIntersecting(db, "agent-1", "2026-11-01T00:00:00Z", "2026-12-01T00:00:00Z")).rejects.toSatisfy(
      (err: unknown) => errorCode(err) === "schema_not_ready",
    );
  });

  it("task_counts is null (not zeros) when the schema is missing", async () => {
    const env = { DB: fakeDb({ first: async () => null }) } as unknown as Parameters<typeof taskCounts>[0];
    await expect(taskCounts(env, "agent-1")).resolves.toBeNull();
  });
});

describe("health/ready schema check (#52)", () => {
  function ctxWith(migrations: { name: string }[] | Error, tables: { name: string }[] = [{ name: "agent_tasks" }, { name: "agent_usage" }]) {
    const db = fakeDb({
      first: async () => ({ ok: 1 }),
      all: async (sql?: string) => {
        if (sql?.includes("sqlite_master")) {
          return { results: tables };
        }
        if (migrations instanceof Error) throw migrations;
        return { results: migrations };
      },
    });
    return {
      env: { DB: db, ENVIRONMENT: "local", EMAIL_FROM: "noreply@example.com" },
      url: new URL("http://localhost/health/ready"),
    } as unknown as Parameters<typeof healthReady>[0];
  }

  it("reports ready with schema ok when the newest migration is applied", async () => {
    const response = await healthReady(ctxWith([{ name: "0004_agent_tasks.sql" }, { name: LATEST_MIGRATION }]));
    const body = (await response.json()) as { status: string; checks: Record<string, { status?: string; detail?: string }> };
    expect(body.checks.schema?.status).toBe("ok");
    expect(body.status).toBe("ready");
  });

  it("is not_ready with schema degraded while the newest migration is pending", async () => {
    const response = await healthReady(ctxWith([{ name: "0004_agent_tasks.sql" }]));
    const body = (await response.json()) as { status: string; checks: Record<string, { status?: string; detail?: string }> };
    expect(response.status).toBe(503);
    expect(body.status).toBe("not_ready");
    expect(body.checks.schema?.status).toBe("degraded");
    expect(body.checks.schema?.detail).toContain(LATEST_MIGRATION);
  });

  it("is not_ready when a required table is missing even though its migration row exists", async () => {
    const response = await healthReady(
      ctxWith([{ name: "0004_agent_tasks.sql" }, { name: LATEST_MIGRATION }], [{ name: "agent_tasks" }]),
    );
    const body = (await response.json()) as { status: string; checks: Record<string, { status?: string; detail?: string }> };
    expect(response.status).toBe(503);
    expect(body.checks.schema?.status).toBe("degraded");
    expect(body.checks.schema?.detail).toContain("missing table(s): agent_usage");
  });

  it("is not_ready when d1_migrations cannot be read", async () => {
    const response = await healthReady(ctxWith(new Error("no such table: d1_migrations")));
    const body = (await response.json()) as { checks: Record<string, { status?: string }> };
    expect(response.status).toBe(503);
    expect(body.checks.schema?.status).toBe("degraded");
  });

  it("LATEST_MIGRATION matches the newest file in apps/worker/migrations (#88)", () => {
    const dir = join(process.cwd(), "migrations");
    const newest = readdirSync(dir)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .at(-1);
    expect(LATEST_MIGRATION).toBe(newest);
  });

  it("schemaNotReady carries the contract code and status", () => {
    const err = schemaNotReady();
    expect(err.status).toBe(503);
    expect(err.code).toBe("schema_not_ready");
  });
});
