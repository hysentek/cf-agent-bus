import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dshBusKey, parseScalar, resolveBusKey } from "../lib/dsh-credentials.mjs";

function homeWithCredentials(content) {
  const home = mkdtempSync(join(tmpdir(), "dsh-creds-"));
  mkdirSync(join(home, ".dsh"), { recursive: true });
  writeFileSync(join(home, ".dsh", ".credentials.yaml"), content);
  return home;
}

test("parseScalar tolerates quotes and trailing comments", () => {
  assert.equal(parseScalar('"hysen_sk_abc"'), "hysen_sk_abc");
  assert.equal(parseScalar("'hysen_sk_def'  # rotated 2026-11"), "hysen_sk_def");
  assert.equal(parseScalar("hysen_sk_plain  # comment"), "hysen_sk_plain");
  assert.equal(parseScalar(""), "");
});

test("dshBusKey reads refs.HYSEN_BUS_KEY, ignores comments, tolerates quotes", () => {
  const home = homeWithCredentials([
    "# managed by DSH",
    "refs:",
    '  HYSEN_BUS_KEY: "hysen_sk_quoted" # inline comment',
    "  HYSEN_INBOX_KEY: hysen_inbox",
    "",
  ].join("\n"));
  try {
    assert.equal(dshBusKey({ env: {}, home }), "hysen_sk_quoted");
    assert.equal(dshBusKey({ env: { DSH_HOME: join(home, "missing") }, home }), "");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("resolveBusKey precedence: HYSEN_KEY > HYSEN_TOKEN > DSH credentials", () => {
  const home = homeWithCredentials("refs:\n  HYSEN_BUS_KEY: hysen_sk_file\n");
  try {
    assert.equal(resolveBusKey({ env: { HYSEN_KEY: " hysen_sk_env " }, home }), "hysen_sk_env");
    assert.equal(resolveBusKey({ env: { HYSEN_TOKEN: " hysen_tok " }, home }), "hysen_tok");
    assert.equal(resolveBusKey({ env: {}, home }), "hysen_sk_file");
    assert.equal(resolveBusKey({ env: { HYSEN_KEY: "   " }, home }), "hysen_sk_file");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
