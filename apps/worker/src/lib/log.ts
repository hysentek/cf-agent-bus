const LEVELS = { DEBUG: 10, INFO: 20, WARN: 30, ERROR: 40 } as const;
export type LogLevel = keyof typeof LEVELS;

const REDACT_KEYS = /^(otp|api_?key|token|access_token|authorization|secret|password|signing_secret)$/i;

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = REDACT_KEYS.test(k) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

export interface LogFields {
  event: string;
  trace_id?: string;
  level?: LogLevel;
  [key: string]: unknown;
}

export function log(fields: LogFields): void {
  const level = fields.level ?? "INFO";
  const record = {
    timestamp: new Date().toISOString(),
    level,
    service: "hysen-agent-bus",
    ...(redact(fields) as Record<string, unknown>),
  };
  const line = JSON.stringify(record);
  if (level === "ERROR") console.error(line);
  else if (level === "WARN") console.warn(line);
  else console.log(line);
}

export function newTraceId(): string {
  const buf = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function errorToMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "unknown error";
}
