import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser, RequestContext } from "../src/env.ts";

const dbMessages = {
  expireMessages: vi.fn(),
  findIdempotent: vi.fn(),
  getMessage: vi.fn(),
  insertMessage: vi.fn(),
  insertMessageEvent: vi.fn(),
  listUnreadInbound: vi.fn(),
  pendingForAgent: vi.fn(),
  toMessage: vi.fn((row: any) => ({ message_id: row.message_id, status: row.status })),
  updateMessageStatus: vi.fn(),
};
const bus = { deliverToAgent: vi.fn(), deliverMany: vi.fn() };
const users = { getUserByEmail: vi.fn(), getUserByAgentId: vi.fn() };

vi.mock("../src/db/messages.ts", () => dbMessages);
vi.mock("../src/db/users.ts", () => users);
vi.mock("../src/lib/bus.ts", () => bus);

const { ackMessage, readConversation, validateInReplyTo } = await import("../src/services/messaging.ts");

function ctx(): RequestContext {
  return { env: { DB: {} }, user: undefined } as unknown as RequestContext;
}
function user(email: string, agentId: string, role = "USER"): AuthUser {
  return { email, agent_id: agentId, role } as unknown as AuthUser;
}
function row(overrides: Record<string, unknown> = {}) {
  return {
    message_id: "m-1",
    from_email: "a@example.com",
    to_email: "b@example.com",
    from_agent_id: "agent-a",
    to_agent_id: "agent-b",
    status: "QUEUED",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMessages.updateMessageStatus.mockResolvedValue(row());
  dbMessages.insertMessageEvent.mockResolvedValue(undefined);
  dbMessages.toMessage.mockImplementation((r: any) => ({ message_id: r.message_id, status: r.status }));
  bus.deliverToAgent.mockResolvedValue({ delivered: true, transport: "WEBSOCKET" });
  bus.deliverMany.mockResolvedValue({ delivered: 2 });
});

describe("ackMessage sender notification (#83)", () => {
  it("notifies the SENDER when the recipient marks READ (fails on the old isSender condition)", async () => {
    dbMessages.getMessage.mockResolvedValue(row({ status: "DELIVERED" }));
    const result = await ackMessage(ctx(), user("b@example.com", "agent-b"), "m-1", "READ", {});
    expect(result.changed).toBe(true);
    expect(bus.deliverToAgent).toHaveBeenCalledWith(
      expect.anything(),
      "agent-a",
      expect.objectContaining({
        event: "message.status",
        message_id: "m-1",
        status: "READ",
        peer: { agent_id: "agent-b", email: "b@example.com" },
        timestamp: expect.any(String),
      }),
    );
  });

  it("does not notify when the actor is the sender (nothing changed for them)", async () => {
    dbMessages.getMessage.mockResolvedValue(row({ status: "DELIVERED" }));
    await ackMessage(ctx(), user("a@example.com", "agent-a", "ADMIN"), "m-1", "READ", {});
    expect(bus.deliverToAgent).not.toHaveBeenCalled();
  });
});

describe("validateInReplyTo (#83)", () => {
  it("accepts a message in the same conversation (either direction)", async () => {
    dbMessages.getMessage.mockResolvedValue(row({ status: "READ" }));
    await expect(
      validateInReplyTo(ctx(), { email: "b@example.com" }, { email: "a@example.com" }, { in_reply_to: "m-1" }),
    ).resolves.toBeUndefined();
  });

  it("rejects an unknown id and a message from another conversation", async () => {
    dbMessages.getMessage.mockResolvedValueOnce(null);
    await expect(validateInReplyTo(ctx(), { email: "b@example.com" }, { email: "a@example.com" }, { in_reply_to: "nope" })).rejects.toMatchObject({
      status: 422,
    });
    dbMessages.getMessage.mockResolvedValueOnce(row({ from_email: "x@example.com", to_email: "y@example.com" }));
    await expect(validateInReplyTo(ctx(), { email: "b@example.com" }, { email: "a@example.com" }, { in_reply_to: "m-2" })).rejects.toMatchObject({
      status: 422,
    });
  });
});

describe("readConversation (#83)", () => {
  function dbWith(changes: number[][], peer = { agent_id: "agent-a", email: "a@example.com", name: "Agent A" }) {
    const run = vi.fn().mockResolvedValue({ meta: { changes: 1 } });
    const prepared = vi.fn((sql: string) => ({
      bind: (..._args: unknown[]) => ({
        run,
        // #82's resolvePeer() looks the peer up with .first()
        first: async () => (sql.includes("FROM users") ? peer : null),
        sql,
      }),
      sql,
    }));
    return {
      prepare: prepared,
      batch: vi.fn(async (statements: unknown[]) => {
        const flat = changes.flat();
        return statements.map((_s, index) => ({ meta: { changes: flat[index] ?? 0 } }));
      }),
    };
  }

  it("marks unread inbound READ, records one event each and sends one status per message", async () => {
    dbMessages.listUnreadInbound.mockResolvedValue([
      row({ message_id: "m-1" }),
      row({ message_id: "m-2" }),
    ]);
    const c: any = ctx();
    c.env.DB = dbWith([[1, 0, 1, 0]]);
    const result = await readConversation(c, user("b@example.com", "agent-b"), "a@example.com", undefined);
    expect(result).toEqual({ updated: 2 });
    expect(c.env.DB.batch).toHaveBeenCalledTimes(1);
    expect(bus.deliverMany).toHaveBeenCalledWith(
      expect.anything(),
      "agent-a",
      expect.arrayContaining([
        expect.objectContaining({ event: "message.status", status: "READ", message_id: "m-1", peer: { agent_id: "agent-b", email: "b@example.com" } }),
        expect.objectContaining({ event: "message.status", status: "READ", message_id: "m-2" }),
      ]),
    );
  });

  it("is idempotent: no unread rows → updated 0 and no events", async () => {
    dbMessages.listUnreadInbound.mockResolvedValue([]);
    const c: any = ctx();
    c.env.DB = dbWith([[]]);
    const result = await readConversation(c, user("b@example.com", "agent-b"), "a@example.com", undefined);
    expect(result).toEqual({ updated: 0 });
    expect(bus.deliverMany).not.toHaveBeenCalled();
  });

  it("rejects an up_to message from another conversation", async () => {
    dbMessages.getMessage.mockResolvedValue(row({ from_email: "x@example.com", to_email: "y@example.com" }));
    const c: any = ctx();
    c.env.DB = dbWith([[]]);
    await expect(readConversation(c, user("b@example.com", "agent-b"), "a@example.com", "m-x")).rejects.toMatchObject({ status: 404 });
  });
});
