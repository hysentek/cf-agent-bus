import { describe, expect, it } from "vitest";
import { previewOf } from "../src/services/conversations.ts";
import { decodeConversationCursor, encodeConversationCursor } from "../src/db/conversations.ts";

describe("conversation preview (#82)", () => {
  it("uses content.text when present", () => {
    expect(previewOf("text", JSON.stringify({ text: "hello there" }))).toBe("hello there");
  });

  it("collapses whitespace and JSON payloads into one short line", () => {
    expect(previewOf("text", JSON.stringify({ text: "line one\nline   two" }))).toBe("line one line two");
    expect(previewOf("json", JSON.stringify({ task: "review", pr: 47 }))).toBe('{"task":"review","pr":47}');
  });

  it("truncates previews to 140 characters", () => {
    const preview = previewOf("text", JSON.stringify({ text: "x".repeat(400) }));
    expect(preview).toHaveLength(140);
    expect(preview.endsWith("…")).toBe(true);
  });

  it("handles malformed content and empty text", () => {
    expect(previewOf("text", "not json")).toBe("not json");
    expect(previewOf("text", "")).toBe("");
  });
});

describe("conversation cursor (#82)", () => {
  it("round-trips (last_at, peer_email)", () => {
    const cursor = { lastAt: "2026-11-26T06:00:00.000Z", peerEmail: "peer@example.com" };
    expect(decodeConversationCursor(encodeConversationCursor({ last_created_at: cursor.lastAt, peer_email: cursor.peerEmail }))).toEqual(cursor);
  });

  it("rejects malformed cursors instead of paging from the start", () => {
    expect(decodeConversationCursor(undefined)).toBeUndefined();
    expect(decodeConversationCursor("")).toBeUndefined();
    expect(decodeConversationCursor("bm90LWEtY3Vyc29y")).toBeUndefined();
    expect(decodeConversationCursor(Buffer.from("2026-11-26T00:00:00Z|", "utf8").toString("base64url"))).toBeUndefined();
  });
});
