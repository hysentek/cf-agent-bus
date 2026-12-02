/**
 * DSH credential helpers for the bus CLIs (#103).
 *
 * DSH keeps the agent key in `~/.dsh/.credentials.yaml` under `refs.HYSEN_BUS_KEY`, so a repo
 * CLI can work from any workspace without an exported `HYSEN_KEY`. The YAML file is read with a
 * narrow parser on purpose: one scalar per line, quotes and trailing comments tolerated, and the
 * key is never printed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Strip a trailing `# comment` that is not inside quotes, then unquote a scalar. */
export function parseScalar(raw) {
  let value = String(raw ?? "").trim();
  if (value === "") return "";
  const quoted = /^(["'])(.*)\1/.exec(value);
  if (quoted !== null) return quoted[2];
  const comment = value.search(/\s#/);
  if (comment !== -1) value = value.slice(0, comment).trim();
  return value;
}

/** `HYSEN_BUS_KEY` from `$DSH_HOME/.credentials.yaml` (or `~/.dsh`); `""` when absent. */
export function dshBusKey({ env = process.env, home = os.homedir() } = {}) {
  const base = env.DSH_HOME !== undefined && env.DSH_HOME !== "" ? env.DSH_HOME : path.join(home, ".dsh");
  const file = path.join(base, ".credentials.yaml");
  try {
    const match = /^\s*HYSEN_BUS_KEY:\s*(.*)$/mu.exec(fs.readFileSync(file, "utf8"));
    return match === null ? "" : parseScalar(match[1]);
  } catch {
    return "";
  }
}

/** Precedence: `HYSEN_KEY` → `HYSEN_TOKEN` → DSH credentials. Never logs the key. */
export function resolveBusKey({ env = process.env, home = os.homedir() } = {}) {
  if (typeof env.HYSEN_KEY === "string" && env.HYSEN_KEY.trim() !== "") return env.HYSEN_KEY.trim();
  if (typeof env.HYSEN_TOKEN === "string" && env.HYSEN_TOKEN.trim() !== "") return env.HYSEN_TOKEN.trim();
  return dshBusKey({ env, home });
}
