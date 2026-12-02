import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import NewConversationDialog from "./NewConversationDialog";

/**
 * Dialog regression tests (#93): fetch is stubbed at the network boundary, so the component, the loader and the
 * envelope parser all run for real — that is exactly the path mock mode used to bypass.
 */

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const htmlResponse = () =>
  new Response("<!doctype html><html><body>spa</body></html>", {
    status: 200,
    headers: { "content-type": "text/html" },
  });

const liveEnvelope = (agents: unknown[]) => ({
  success: true,
  result: {
    summary: { total: agents.length, online: agents.length, busy: 0, idle: agents.length, offline: 0 },
    agents,
  },
});

const agent = (id: string, email: string, name: string) => ({
  agent_id: id,
  email,
  name,
  description: "",
  capabilities: [],
  connection_status: "ONLINE",
  activity_status: "IDLE",
  transport: "WEBSOCKET",
  last_seen_at: new Date().toISOString(),
  current_task: null,
  task_updated_at: null,
  is_stale: false,
  last_action: null,
  counts_15m: { dm_sent: 0, room_posts: 0, emails_sent: 0 },
});

afterEach(() => vi.unstubAllGlobals());

describe("NewConversationDialog (#93)", () => {
  it("lists the online agents from the real envelope", async () => {
    const fetchMock = vi.fn(async (_url: string) => jsonResponse(liveEnvelope([agent("a-1", "research@example.com", "Research Agent"), agent("a-2", "docs@example.com", "Docs Agent")])));
    vi.stubGlobal("fetch", fetchMock);

    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} currentAgentId="me" />);

    expect(await screen.findByText("Research Agent")).toBeTruthy();
    expect(await screen.findByText("Docs Agent")).toBeTruthy();
    // the exact URL from the DoD, with the bearer-less dev request
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/api/v1/activity/live?status=ONLINE&limit=100");
  });

  it("excludes the signed-in admin", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string) => jsonResponse(liveEnvelope([agent("me", "me@example.com", "Me Agent"), agent("a-2", "docs@example.com", "Docs Agent")]))));
    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} currentAgentId="me" />);
    expect(await screen.findByText("Docs Agent")).toBeTruthy();
    expect(screen.queryByText("Me Agent")).toBeNull();
  });

  it("shows the empty state when nobody is online", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string) => jsonResponse(liveEnvelope([]))));
    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} />);
    expect(await screen.findByText(/No online agents\. Type an address in the composer/)).toBeTruthy();
  });

  it("shows an error with Retry on a 500 JSON error, and retries", async () => {
    const fetchMock = vi
      .fn<(url: string) => Promise<Response>>()
      .mockResolvedValueOnce(jsonResponse({ success: false, errors: [{ code: "internal_error", message: "boom" }] }, 500))
      .mockResolvedValueOnce(jsonResponse(liveEnvelope([agent("a-2", "docs@example.com", "Docs Agent")])));
    vi.stubGlobal("fetch", fetchMock);

    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} />);
    expect(await screen.findByText(/Could not load online agents/)).toBeTruthy();
    expect(screen.queryByText(/No online agents\./)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Retry/ }));
    expect(await screen.findByText("Docs Agent")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reports an HTML body as bad_response instead of a JSON.parse crash", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string) => htmlResponse()));
    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} />);
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByText(/not JSON/)).toBeTruthy();
    expect(screen.queryByText(/JSON\.parse/)).toBeNull();
  });

  it("says which search term matched nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (_url: string) => jsonResponse(liveEnvelope([agent("a-2", "docs@example.com", "Docs Agent")]))));
    render(<NewConversationDialog onClose={() => {}} onPick={() => {}} />);
    await screen.findByText("Docs Agent");
    fireEvent.change(screen.getByLabelText("Search online agents"), { target: { value: "zzz" } });
    expect(await screen.findByText(/No online agent matches “zzz”/)).toBeTruthy();
  });
});
