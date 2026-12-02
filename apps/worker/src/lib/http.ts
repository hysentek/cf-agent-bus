import type { RequestContext } from "../env.ts";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new HttpError(400, "bad_request", message, details);
export const unauthorized = (message = "Authentication required") =>
  new HttpError(401, "unauthorized", message);
export const forbidden = (message = "Insufficient permissions") => new HttpError(403, "forbidden", message);
export const notFound = (message = "Resource not found") => new HttpError(404, "not_found", message);
export const conflict = (message: string) => new HttpError(409, "conflict", message);
export const tooMany = (message = "Too many requests") => new HttpError(429, "rate_limited", message);
export const notImplemented = (message: string) => new HttpError(501, "not_implemented", message);
/** HTTP 422 / `validation_error`, the shape the API uses for a bad query/body. */
export const validationError = (message: string, details?: unknown) =>
  new HttpError(422, "validation_error", message, details);

const BASE_HEADERS: Record<string, string> = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

export function json(data: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { ...BASE_HEADERS, ...(init.headers as Record<string, string> | undefined) },
  });
}

export function ok<T>(result: T, init: ResponseInit = {}, resultInfo?: Record<string, unknown>): Response {
  return json({ success: true, result, ...(resultInfo ? { result_info: resultInfo } : {}) }, init);
}

export function created<T>(result: T): Response {
  return json({ success: true, result }, { status: 201 });
}

export function fail(code: string, message: string, status = 400, details?: unknown): Response {
  return json({ success: false, errors: [{ code, message, ...(details ? { details } : {}) }] }, { status });
}

export function errorResponse(err: unknown, traceId: string): Response {
  if (err instanceof HttpError) {
    return json(
      { success: false, errors: [{ code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }], trace_id: traceId },
      { status: err.status },
    );
  }
  return json(
    { success: false, errors: [{ code: "internal_error", message: "Internal server error" }], trace_id: traceId },
    { status: 500 },
  );
}

export async function readJson(req: Request): Promise<unknown> {
  const type = req.headers.get("content-type") ?? "";
  if (!type.includes("application/json")) throw badRequest("Expected application/json body");
  const text = await req.text();
  if (text.length > 1_000_000) throw new HttpError(413, "payload_too_large", "Payload exceeds 1 MB");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw badRequest("Malformed JSON body");
  }
}

export function paginate(url: URL, defaultLimit = 25, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? String(defaultLimit), 10) || defaultLimit));
  return { page, limit, offset: (page - 1) * limit };
}

export function resultInfo(page: number, limit: number, total: number) {
  return { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) };
}

export function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  if (header) {
    const [scheme, value] = header.split(" ");
    if (value && scheme?.toLowerCase() === "bearer") return value.trim();
  }
  // Browsers cannot set headers on a WebSocket handshake; allow ?access_token= there.
  const upgrade = req.headers.get("upgrade");
  if (upgrade && upgrade.toLowerCase() === "websocket") {
    const token = new URL(req.url).searchParams.get("access_token");
    if (token) return token;
  }
  return null;
}

export function clientIp(ctx: RequestContext): string {
  return ctx.req.headers.get("cf-connecting-ip") ?? "unknown";
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addSeconds(seconds: number, from: number = Date.now()): string {
  return new Date(from + seconds * 1000).toISOString();
}

/** Minimal in-memory rate limiter (per Worker isolate). */
const buckets = new Map<string, { count: number; resetAt: number }>();
export function rateLimit(key: string, limit: number, windowSeconds: number): void {
  const now = Date.now();
  const entry = buckets.get(key);
  if (!entry || entry.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
    if (buckets.size > 5000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return;
  }
  entry.count += 1;
  if (entry.count > limit) throw tooMany();
}

export function jsonColumn<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
