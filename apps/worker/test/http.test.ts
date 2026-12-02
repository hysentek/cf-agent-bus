import { describe, expect, it } from "vitest";
import { errorResponse, HttpError, jsonColumn, paginate, resultInfo, bearerToken } from "../src/lib/http.ts";

describe("pagination", () => {
  it("defaults and clamps", () => {
    expect(paginate(new URL("https://x.test/api?page=2&limit=10"))).toEqual({ page: 2, limit: 10, offset: 10 });
    expect(paginate(new URL("https://x.test/api?page=0&limit=999"))).toEqual({ page: 1, limit: 100, offset: 0 });
    expect(paginate(new URL("https://x.test/api?page=abc"))).toEqual({ page: 1, limit: 25, offset: 0 });
  });

  it("computes result info", () => {
    expect(resultInfo(2, 25, 60)).toEqual({ page: 2, limit: 25, total: 60, pages: 3 });
    expect(resultInfo(1, 25, 0).pages).toBe(1);
  });
});

describe("error responses", () => {
  it("serialises HttpError with code and status", async () => {
    const res = errorResponse(new HttpError(403, "forbidden", "nope"), "trace-1");
    expect(res.status).toBe(403);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.success).toBe(false);
    expect((body.errors as { code: string }[])[0]!.code).toBe("forbidden");
    expect(body.trace_id).toBe("trace-1");
  });

  it("hides internal errors", async () => {
    const res = errorResponse(new Error("boom"), "trace-2");
    expect(res.status).toBe(500);
    const body = (await res.json()) as { errors: { code: string; message: string }[] };
    expect(body.errors[0]!.code).toBe("internal_error");
    expect(body.errors[0]!.message).not.toContain("boom");
  });
});

describe("jsonColumn", () => {
  it("parses JSON and falls back safely", () => {
    expect(jsonColumn<string[]>('["a","b"]', [])).toEqual(["a", "b"]);
    expect(jsonColumn<Record<string, unknown>>("not json", {})).toEqual({});
    expect(jsonColumn<unknown>(null, null)).toBeNull();
  });
});

describe("bearerToken", () => {
  it("reads the Authorization header", () => {
    const req = new Request("https://x.test/api", { headers: { authorization: "Bearer abc.def.ghi" } });
    expect(bearerToken(req)).toBe("abc.def.ghi");
  });

  it("accepts access_token only for WebSocket upgrades", () => {
    const wsReq = new Request("https://x.test/api/v1/connect?access_token=tok", { headers: { upgrade: "websocket" } });
    expect(bearerToken(wsReq)).toBe("tok");
    const httpReq = new Request("https://x.test/api/v1/connect?access_token=tok");
    expect(bearerToken(httpReq)).toBeNull();
  });
});
