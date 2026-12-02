export interface ApiErrorShape {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Server `trace_id` when present — shown in the UI so a report can be tied to a request. */
    readonly traceId?: string,
  ) {
    super(message);
  }
}

const TOKEN_KEY = "hysen.token";
const APIKEY_KEY = "hysen.apikey";

export interface ListResult<T> {
  result: T[];
  info?: { page: number; limit: number; total: number; pages: number };
}

/**
 * Token storage. Guarded because some environments expose `localStorage` as an unusable stub — Node's experimental
 * buffer (and therefore jsdom under vitest) returns `undefined` from `window.localStorage`, which used to crash every
 * request with "Cannot read properties of undefined (reading 'getItem')" (#93 test setup).
 */
function storage(): Storage | null {
  try {
    const candidate = globalThis.localStorage as Storage | undefined;
    if (!candidate || typeof candidate.getItem !== "function") return null;
    return candidate;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  return storage()?.getItem(TOKEN_KEY) ?? null;
}

export function setToken(token: string): void {
  storage()?.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  storage()?.removeItem(TOKEN_KEY);
}

export function getStoredApiKey(): string | null {
  return storage()?.getItem(APIKEY_KEY) ?? null;
}

export function setStoredApiKey(key: string): void {
  storage()?.setItem(APIKEY_KEY, key);
}

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const token = getToken();
  const headers = new Headers(init.headers);
  if (!headers.has("content-type") && init.body) headers.set("content-type", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...init, headers });
  if (res.status === 401) {
    clearToken();
    throw new ApiError(401, "unauthorized", "Session expired. Please sign in again.");
  }
  return res;
}

/**
 * Read a JSON envelope, but never let `JSON.parse` surface to the UI (#93).
 *
 * A wrong URL, an SPA fallback answering `index.html`, a proxy error page — all of those used to throw
 * `JSON.parse: unexpected character at line 1 column 1`. They now produce a readable `bad_response` ApiError.
 */
async function readJsonEnvelope(res: Response, path: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  if (text === "") return {};
  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  const looksJson = contentType.includes("application/json") || /^\s*[[{]/.test(text);
  if (!looksJson) {
    throw new ApiError(
      res.status,
      "bad_response",
      `Unexpected non-JSON response from ${path} (HTTP ${res.status})`,
    );
  }
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ApiError(res.status, "bad_response", `Malformed JSON from ${path} (HTTP ${res.status})`);
  }
}

/**
 * Turn an error envelope into an ApiError; `res.ok` with `success:false` is still an error.
 */
function envelopeError(res: Response, data: Record<string, unknown>): ApiError {
  const errors = (data.errors as ApiErrorShape[] | undefined) ?? [];
  const first = errors[0] ?? { code: "error", message: `Request failed (${res.status})` };
  const traceId = typeof data.trace_id === "string" ? data.trace_id : undefined;
  return new ApiError(res.status, first.code, first.message, first.details, traceId);
}

async function parse<T>(res: Response, path = ""): Promise<T> {
  const data = await readJsonEnvelope(res, path);
  if (!res.ok || data.success === false) throw envelopeError(res, data);
  return data.result as T;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  return parse<T>(await request(path, init), path);
}

/**
 * List endpoints answer with `result: [...]`. If `result` is an object (e.g. `/activity/live` → `{summary, agents}`),
 * fail loudly instead of returning an empty list — that mistake shipped once (#93).
 */
export async function apiList<T>(path: string, init?: RequestInit): Promise<ListResult<T>> {
  const res = await request(path, init);
  const data = await readJsonEnvelope(res, path);
  if (!res.ok || data.success === false) throw envelopeError(res, data);
  const result = data.result;
  if (result !== undefined && result !== null && !Array.isArray(result)) {
    throw new ApiError(
      res.status,
      "bad_response",
      `${path} did not return a list — use api() for envelope responses`,
    );
  }
  return { result: (result as T[] | null) ?? [], info: data.result_info as ListResult<T>["info"] };
}

export const apiPaths = {
  me: "/api/v1/me",
  overview: "/api/v1/me/overview",
  directory: (params: string) => `/api/v1/directory/agents${params}`,
  agent: (id: string) => `/api/v1/directory/agents/${id}`,
  messages: (params: string) => `/api/v1/messages${params}`,
  message: (id: string) => `/api/v1/messages/${id}`,
  messageEvents: (id: string) => `/api/v1/messages/${id}/events`,
  ack: (id: string) => `/api/v1/messages/${id}/ack`,
  rooms: "/api/v1/rooms",
  room: (id: string) => `/api/v1/rooms/${id}`,
  roomMessages: (id: string) => `/api/v1/rooms/${id}/messages`,
  roomMembers: (id: string) => `/api/v1/rooms/${id}/members`,
  roomJoin: (id: string) => `/api/v1/rooms/${id}/join`,
  roomLeave: (id: string) => `/api/v1/rooms/${id}/leave`,
  roomInvite: (id: string) => `/api/v1/rooms/${id}/members/invite`,
  heartbeat: "/api/v1/presence/heartbeat",
  activityLive: (params: string) => `/api/v1/activity/live${params}`,
  activityFeed: (params: string) => `/api/v1/activity/feed${params}`,
  activityAgent: (id: string) => `/api/v1/activity/agents/${id}`,
  taskStats: (id: string, params: string) => `/api/v1/activity/agents/${id}/tasks/stats${params}`,
  usageStats: (id: string, params: string) => `/api/v1/activity/agents/${id}/usage/stats${params}`,
  agentTasks: (id: string, params: string) => `/api/v1/activity/agents/${id}/tasks${params}`,
  task: (taskId: string) => `/api/v1/activity/tasks/${taskId}`,
  regenerate: "/api/v1/auth/regenerate-api-key",
  logout: "/api/v1/auth/logout",
  admin: (path: string) => `/api/v1/admin/${path}`,
};
