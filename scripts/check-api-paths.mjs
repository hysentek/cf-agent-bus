#!/usr/bin/env node
/**
 * Guard against interpolating an `apiPaths` *function* instead of calling it (issue #93).
 *
 * `` `${apiPaths.activityLive}?status=ONLINE` `` stringifies the function source, so the browser requests a garbage URL
 * and the SPA answers with HTML — which then exploded as `JSON.parse: unexpected character at line 1`. TypeScript
 * accepts it because every value is valid inside a template literal, so this needs its own check.
 *
 * Usage: node scripts/check-api-paths.mjs [files…]   (defaults to apps/dashboard/src)
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const CODE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);
/** Test files keep the bad pattern as a fixture on purpose — the guard must not flag its own fixtures. */
const TEST_FILE = /\.test\.(?:ts|tsx|js|jsx)$/u;
/** Interpolating the helper without calling it: `${apiPaths.someName}` (no parentheses, no arguments). */
const BAD_INTERPOLATION = /\$\{\s*apiPaths\.(\w+)\s*\}/gu;

async function* walk(target) {
  const info = await stat(target).catch(() => null);
  if (!info) return;
  if (info.isFile()) {
    yield target;
    return;
  }
  for (const entry of await readdir(target, { withFileTypes: true })) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      yield* walk(child);
    } else if (CODE_EXTENSIONS.has(path.extname(entry.name)) && !TEST_FILE.test(entry.name)) {
      yield child;
    }
  }
}

/** Returns one finding per offending line. */
export function findBadApiPathInterpolations(source, file = "<input>") {
  const findings = [];
  source.split("\n").forEach((line, index) => {
    for (const match of line.matchAll(BAD_INTERPOLATION)) {
      findings.push({ file, line: index + 1, name: match[1], text: line.trim() });
    }
  });
  return findings;
}

export async function check(targets = ["apps/dashboard/src"]) {
  const findings = [];
  for (const target of targets) {
    for await (const file of walk(target)) {
      const source = await readFile(file, "utf8");
      findings.push(...findBadApiPathInterpolations(source, file));
    }
  }
  return findings;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const targets = process.argv.slice(2);
  const findings = await check(targets.length > 0 ? targets : ["apps/dashboard/src"]);
  if (findings.length === 0) {
    console.log(`apiPaths guard passed (${targets.length > 0 ? targets.join(", ") : "apps/dashboard/src"})`);
  } else {
    for (const finding of findings) {
      console.error(
        `${finding.file}:${finding.line} — \`${finding.text}\` interpolates apiPaths.${finding.name} without calling it (#93)`,
      );
    }
    console.error(`\n${findings.length} bad interpolation(s). Call the helper: \`apiPaths.${findings[0].name}("?…")\`.`);
    process.exit(1);
  }
}
