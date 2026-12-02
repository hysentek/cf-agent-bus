#!/usr/bin/env node
/**
 * DeepSeek usage backfill + reconciliation for DSH session logs (epic #92 §94).
 *
 * DSH writes one `assistant/message` event per DeepSeek call with `data.usage`. This tool maps
 * those numbers to the `/me/usage` contract using the canonical mapping shared with #77
 * (`dsh:<session_id>:t<turn>:s<step>` report ids), so backfill and live capture can never
 * double count. It never reads or prints prompts/completions, and never prints the bus key.
 *
 * Usage:
 *   dsh-usage scan      [--dsh-home ~/.dsh] [--since 2026-11-01] [--session <id>] [--workspace hysen] [--json]
 *   dsh-usage backfill  [...filters] [--dry-run] [--yes] [--base URL] [--from-dsh-credentials]
 *   dsh-usage reconcile [...filters] [--base URL] [--from-dsh-credentials]
 *
 * Env: HYSEN_KEY (bus API key), HYSEN_BASE (default https://cf-agent-bus.example.workers.dev).
 * Requires `zstd` on PATH (only to decompress session logs).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_BASE = process.env.HYSEN_BASE ?? "https://cf-agent-bus.example.workers.dev";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** Canonical DSH → `/me/usage` mapping (#92). Shared with the plugin (#77) — change both sides. */
export function dshUsageToEntry(sessionId, event) {
  const usage = event?.data?.usage;
  if (!usage) return null;
  const inputTokens = num(usage.inputTokens) + num(usage.cacheReadTokens) + num(usage.cacheWriteTokens);
  const outputTokens = num(usage.outputTokens);
  const turn = num(event?.data?.turn);
  const step = num(event?.data?.step);
  const time = Number(event?.time);
  return {
    report_id: `dsh:${sessionId}:t${turn}:s${step}`,
    request_id: event?.data?.message?.id ?? undefined,
    occurred_at: new Date(Number.isFinite(time) ? time : Date.now()).toISOString(),
    provider: "deepseek",
    model: event?.data?.model ?? event?.model ?? "deepseek",
    input_tokens: inputTokens,
    cache_hit_tokens: num(usage.cacheReadTokens),
    output_tokens: outputTokens,
    reasoning_tokens: 0,
    total_tokens: inputTokens + outputTokens,
    requests: 1,
  };
}

function num(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Decompress one `.jsonl.zstd` session log into parsed events (never keeps message content). */
export function readSessionEvents(file) {
  // A session that is still being written has a truncated last frame; zstd exits non-zero but
  // still emits every complete frame, which is exactly what we want.
  const result = spawnSync("zstd", ["-dc", file], { maxBuffer: 512 * 1024 * 1024 });
  if (result.error) throw result.error;
  const stdout = result.stdout ?? Buffer.alloc(0);
  if (stdout.length === 0 && result.status !== 0) throw new Error(`zstd failed for ${file}: ${result.stderr?.toString().slice(0, 200)}`);
  const events = [];
  for (const line of stdout.toString("utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      // Deliberately keep only routing fields: no text is retained in memory.
      if (event?.type === "assistant/message" && event?.data?.usage) {
        events.push({ type: event.type, time: event.time, data: { usage: event.data.usage, turn: event.data.turn, step: event.data.step, message: event.data.message ? { id: event.data.message.id } : undefined, model: event.data.model } });
      }
    } catch {
      // A truncated last line is normal for a live session; ignore it.
    }
  }
  return events;
}

/** Enumerate session logs under `~/.dsh/sessions`, applying workspace/session/since filters. */
export function findSessions(options = {}) {
  const dshHome = options.dshHome ?? join(homedir(), ".dsh");
  const root = join(dshHome, "sessions");
  if (!existsSync(root)) return [];
  const sinceMs = options.since ? Date.parse(options.since) : undefined;
  const sessions = [];
  for (const workspaceDir of readdirSync(root).sort()) {
    const workspacePath = workspaceDir.replace(/^--/, "").replace(/--$/, "").replaceAll("-", "/");
    if (options.workspace && !workspacePath.toLowerCase().includes(String(options.workspace).toLowerCase())) continue;
    const workspaceRoot = join(root, workspaceDir);
    for (const sessionDir of readdirSync(workspaceRoot).sort()) {
      if (options.session && sessionDir !== options.session && !sessionDir.includes(options.session)) continue;
      const file = join(workspaceRoot, sessionDir, "session.v4.jsonl.zstd");
      if (!existsSync(file)) continue;
      const events = readSessionEvents(file);
      const calls = events
        .map((event) => ({ event, entry: dshUsageToEntry(sessionDir, event), dshTotal: num(event.data.usage.totalTokens) }))
        .filter((call) => call.entry)
        .filter((call) => !sinceMs || Date.parse(call.entry.occurred_at) >= sinceMs)
        .sort((a, b) => Date.parse(a.entry.occurred_at) - Date.parse(b.entry.occurred_at));
      if (calls.length === 0) continue;
      sessions.push({ sessionId: sessionDir, workspace: workspacePath, file, calls });
    }
  }
  return sessions;
}

export function summarizeSession(session) {
  const totals = session.calls.reduce(
    (acc, call) => ({
      mapped: acc.mapped + call.entry.total_tokens,
      dsh: acc.dsh + call.dshTotal,
    }),
    { mapped: 0, dsh: 0 },
  );
  return {
    sessionId: session.sessionId,
    workspace: session.workspace,
    calls: session.calls.length,
    dsh_total_tokens: totals.dsh,
    mapped_total_tokens: totals.mapped,
    first_at: session.calls[0].entry.occurred_at,
    last_at: session.calls[session.calls.length - 1].entry.occurred_at,
  };
}

/** Pure comparison used by `reconcile`; returns per-session deltas. */
export function compareSession(log, bus) {
  return {
    sessionId: log.sessionId,
    calls: log.calls,
    rows: bus.rows,
    call_delta: log.calls - bus.rows,
    log_total: log.mapped_total_tokens,
    bus_total: bus.total_tokens,
    total_delta: log.mapped_total_tokens - bus.total_tokens,
  };
}

/** Read `HYSEN_BUS_KEY` from ~/.dsh/.credentials.yaml without printing it. */
export function keyFromDshCredentials(dshHome = join(homedir(), ".dsh")) {
  const file = join(dshHome, ".credentials.yaml");
  if (!existsSync(file)) throw new Error(`no credentials file at ${file}`);
  const match = /HYSEN_BUS_KEY:\s*(\S+)/.exec(readFileSync(file, "utf8"));
  if (!match) throw new Error("HYSEN_BUS_KEY not found in ~/.dsh/.credentials.yaml");
  return match[1];
}

function resolveKey(options) {
  if (process.env.HYSEN_KEY) return process.env.HYSEN_KEY;
  if (options.fromDshCredentials) return keyFromDshCredentials(options.dshHome);
  throw new Error("set HYSEN_KEY or pass --from-dsh-credentials");
}

/** HTTP through curl so Cloudflare's bot rules treat us like the documented client. */
export function httpJson(base, method, path, key, body) {
  const args = ["-sS", "-X", method, `${base}${path}`, "-H", `authorization: Bearer ${key}`, "-H", "content-type: application/json", "-w", "\n%{http_code}"];
  if (body !== undefined) {
    args.push("--data-binary", "@-");
  }
  const result = spawnSync("curl", args, { input: body === undefined ? undefined : JSON.stringify(body), maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  const raw = result.stdout.toString();
  const index = raw.lastIndexOf("\n");
  const status = Number(raw.slice(index + 1));
  const text = raw.slice(0, index);
  let parsed = {};
  try {
    parsed = JSON.parse(text || "{}");
  } catch {
    parsed = { raw: text.slice(0, 300) };
  }
  return { status, body: parsed };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, dryRun: false, yes: false, json: false, fromDshCredentials: false, base: DEFAULT_BASE };
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    switch (arg) {
      case "--dsh-home": options.dshHome = rest[++i]; break;
      case "--since": options.since = rest[++i]; break;
      case "--session": options.session = rest[++i]; break;
      case "--workspace": options.workspace = rest[++i]; break;
      case "--base": options.base = rest[++i]; break;
      case "--dry-run": options.dryRun = true; break;
      case "--yes": options.yes = true; break;
      case "--json": options.json = true; break;
      case "--from-dsh-credentials": options.fromDshCredentials = true; break;
      case "--help": options.help = true; break;
      default: throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function formatNumber(value) {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function printScan(sessions) {
  console.log("session\tworkspace\tcalls\tdsh_total\tmapped_total\tfirst\tlast");
  for (const session of sessions.map(summarizeSession)) {
    console.log([session.sessionId, session.workspace, session.calls, formatNumber(session.dsh_total_tokens), formatNumber(session.mapped_total_tokens), session.first_at, session.last_at].join("\t"));
  }
  const totals = sessions.map(summarizeSession).reduce((acc, row) => ({ calls: acc.calls + row.calls, dsh: acc.dsh + row.dsh_total_tokens, mapped: acc.mapped + row.mapped_total_tokens }), { calls: 0, dsh: 0, mapped: 0 });
  console.log(`\ntotal: ${totals.calls} calls · DSH ${formatNumber(totals.dsh)} tokens · mapped ${formatNumber(totals.mapped)} tokens`);
}

async function confirm(question) {
  process.stdout.write(`${question} [y/N] `);
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
    if (chunks.join("").includes("\n")) break;
  }
  return /^y(es)?$/i.test(chunks.join("").trim());
}

function batch(entries, size) {
  const out = [];
  for (let i = 0; i < entries.length; i += size) out.push(entries.slice(i, i + size));
  return out;
}

async function backfill(options) {
  const key = resolveKey(options);
  const sessions = findSessions(options);
  const now = Date.now();
  const entries = [];
  let tooOld = 0;
  for (const session of sessions) {
    for (const call of session.calls) {
      if (now - Date.parse(call.entry.occurred_at) > MAX_AGE_MS) tooOld += 1;
      else entries.push(call.entry);
    }
  }
  const me = httpJson(options.base, "GET", "/api/v1/me", key);
  if (me.status !== 200) throw new Error(`GET /me failed: ${me.status} ${JSON.stringify(me.body).slice(0, 200)}`);
  const identity = me.body?.result?.user?.email ?? "unknown";
  console.log(`identity: ${identity}`);
  console.log(`sessions: ${sessions.length} · entries: ${entries.length} · skipped (>30 days): ${tooOld}`);
  if (options.dryRun) {
    console.log(`dry-run: would send ${batch(entries, 100).length} batch(es) of ≤100`);
    return 0;
  }
  if (!options.yes && !(await confirm(`Send ${entries.length} usage entries to ${options.base}?`))) {
    console.log("aborted");
    return 1;
  }
  let accepted = 0;
  let duplicates = 0;
  for (const [index, chunk] of batch(entries, 100).entries()) {
    let attempt = 0;
    for (;;) {
      const response = httpJson(options.base, "POST", "/api/v1/me/usage", key, { entries: chunk });
      if (response.status === 200) {
        accepted += num(response.body?.result?.accepted);
        duplicates += num(response.body?.result?.duplicates);
        console.log(`batch ${index + 1}: accepted ${num(response.body?.result?.accepted)}, duplicates ${num(response.body?.result?.duplicates)}`);
        break;
      }
      if (response.status === 429 && attempt < 5) {
        const wait = Number(/(\d+)s/.exec(JSON.stringify(response.body))?.[1] ?? 5);
        console.log(`429 — waiting ${wait}s`);
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        attempt += 1;
        continue;
      }
      throw new Error(`POST /me/usage failed: ${response.status} ${JSON.stringify(response.body).slice(0, 300)}`);
    }
  }
  console.log(`\naccepted: ${accepted} · duplicates: ${duplicates}`);
  return 0;
}

async function reconcile(options) {
  const key = resolveKey(options);
  const sessions = findSessions(options).map(summarizeSession);
  if (sessions.length === 0) {
    console.log("no sessions matched");
    return 1;
  }
  console.log("session\tcalls\trows\tΔcalls\tlog_total\tbus_total\tΔtotal");
  let failures = 0;
  for (const session of sessions) {
    const response = httpJson(options.base, "GET", `/api/v1/me/usage/reconcile?report_prefix=${encodeURIComponent(`dsh:${session.sessionId}:`)}`, key);
    if (response.status !== 200) throw new Error(`reconcile failed: ${response.status} ${JSON.stringify(response.body).slice(0, 300)}`);
    const bus = response.body.result;
    const comparison = compareSession(session, bus);
    const bad = comparison.call_delta !== 0 || comparison.total_delta !== 0;
    if (bad) failures += 1;
    console.log([
      comparison.sessionId,
      comparison.calls,
      comparison.rows,
      comparison.call_delta,
      formatNumber(comparison.log_total),
      formatNumber(comparison.bus_total),
      comparison.total_delta,
    ].join("\t"));
  }
  console.log(failures === 0 ? "\nOK: every session matches" : `\nFAIL: ${failures} session(s) differ`);
  return failures === 0 ? 0 : 1;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !["scan", "backfill", "reconcile"].includes(options.command ?? "")) {
    console.log("usage: dsh-usage scan|backfill|reconcile [--dsh-home DIR] [--since YYYY-MM-DD] [--session ID] [--workspace NAME] [--dry-run] [--yes] [--base URL] [--from-dsh-credentials] [--json]");
    return options.help ? 0 : 2;
  }
  if (options.command === "scan") {
    const sessions = findSessions(options);
    if (options.json) console.log(JSON.stringify(sessions.map(summarizeSession), null, 2));
    else printScan(sessions);
    return 0;
  }
  if (options.command === "backfill") return backfill(options);
  return reconcile(options);
}

if (process.argv[1] && process.argv[1].endsWith("dsh-usage.mjs")) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`dsh-usage: ${error.message}`);
      process.exit(1);
    });
}
