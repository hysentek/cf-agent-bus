import type { Env } from "../env.ts";
import { log } from "../lib/log.ts";
import {
  closeConnection,
  getPresenceState,
  logPresenceEvent,
  markOffline,
  openConnection,
  setCurrentTask,
  upsertPresence,
} from "../db/presence.ts";
import { applyStartedAt, classifyActivity, parseStoredTask, shouldBroadcastActivity } from "../lib/activity.ts";
import { currentTaskSchema, taskResultSchema, type AgentTask, type CurrentTask, type TaskResult } from "@hysen/shared";
import { completeTaskForResult, ensureJobId, syncTaskReport, taskEventPayload } from "../services/tasks.ts";

interface PresenceMeta {
  agentId: string;
  email: string;
  connectionStatus: "ONLINE" | "OFFLINE" | "CONNECTING" | "ERROR";
  activityStatus: "IDLE" | "BUSY";
  transport: "WEBSOCKET" | "LONG_POLL";
  lastSeenAt: string;
  /** Job the agent reported; kept on disconnect so snapshots can carry the "last known job". */
  currentTask: CurrentTask | null;
  taskUpdatedAt: string | null;
}

/** Gap between two offline sweeps (spec §6). */
const ALARM_INTERVAL_MS = 30_000;
/** `agent.usage` is coalesced per agent and broadcast at most once per window (epic #68). */
const USAGE_EVENT_INTERVAL_MS = 10_000;

interface UsageDelta {
  total_tokens: number;
  input_tokens: number;
  output_tokens: number;
  cache_hit_tokens: number;
  reasoning_tokens: number;
  requests: number;
}

interface Waiter {
  resolve: (value: unknown) => void;
  timer: number;
}

interface DeliverRequest {
  agentId: string;
  event: unknown;
}

interface BroadcastPayload {
  event: unknown;
  exceptAgentId?: string;
  /** Set for agent.activity events that only advance progress; throttled per agent. */
  progressOnly?: boolean;
  throttleKey?: string;
  /** Replace `event.agent` with the current DO snapshot so every channel emits the same shape. */
  snapshotAgentId?: string;
}

interface PresenceUpdatePayload {
  agentId: string;
  email?: string;
  activityStatus?: "IDLE" | "BUSY";
  /** undefined = keep the stored job, null = clear it. */
  currentTask?: CurrentTask | null;
  /** false = the caller already broadcast the activity change. */
  broadcastActivity?: boolean;
  taskUpdatedAt?: string;
}

/**
 * Bus — single Durable Object that owns realtime state for the whole bus:
 * WebSocket sessions, presence metadata, long-poll waiters and event fan-out.
 * Message durability stays in D1; this object only transports live events.
 */
export class Bus {
  private readonly sessions = new Map<string, Set<WebSocket>>();
  private readonly presence = new Map<string, PresenceMeta>();
  private readonly waiters = new Map<string, Set<Waiter>>();
  /** Last progress-only agent.activity broadcast per agent (spec #1 §5.1 throttle). */
  private readonly activityBroadcastAt = new Map<string, number>();
  /** Pending `agent.usage` deltas per agent, flushed by a 10 s timer. */
  private readonly usagePending = new Map<string, { delta: UsageDelta; timer: number }>();

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {}

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    // G3: an alarm is not durable across a DO restart (crash, eviction, deploy).
    // Re-arm the offline sweep on every entry point so a fresh instance never
    // runs without one.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + ALARM_INTERVAL_MS);
    }
    try {
      switch (url.pathname) {
        case "/ws":
          return await this.handleWebSocket(url);
        case "/deliver":
          return this.json(await this.deliver((await request.json()) as DeliverRequest));
        case "/deliver-many":
          return this.json(await this.deliverMany((await request.json()) as { agentId: string; events: unknown[] }));
        case "/broadcast":
          return this.json(await this.broadcast((await request.json()) as BroadcastPayload));
        case "/poll":
          return this.json(await this.poll(await request.json()));
        case "/presence":
          return this.json(await this.updatePresence((await request.json()) as PresenceUpdatePayload));
        case "/usage":
          return this.json(await this.recordUsage((await request.json()) as { agentId: string; delta: UsageDelta }));
        case "/state":
          return this.json({ agents: [...this.presence.values()] });
        default:
          return new Response("not found", { status: 404 });
      }
    } catch (err) {
      log({ event: "bus_error", level: "ERROR", path: url.pathname, reason: err instanceof Error ? err.message : String(err) });
      return new Response("bus error", { status: 500 });
    }
  }

  private json(data: unknown): Response {
    return new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
  }

  /* ---------------- websockets ---------------- */

  private async handleWebSocket(url: URL): Promise<Response> {
    const agentId = url.searchParams.get("agent_id");
    const email = url.searchParams.get("email");
    if (!agentId || !email) return new Response("agent_id and email required", { status: 400 });

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();

    const wasOffline = !this.sessions.has(agentId) || this.sessions.get(agentId)!.size === 0;
    let set = this.sessions.get(agentId);
    if (!set) {
      set = new Set();
      this.sessions.set(agentId, set);
    }
    set.add(server);

    const previous = this.presence.get(agentId);
    // After a DO eviction the in-memory map is empty: rehydrate the reported job from D1
    // so snapshots and events keep carrying it (spec #1 §5.1 agentSnapshot).
    const stored = previous ? null : await this.safeDbValue(() => getPresenceState(this.env.DB, agentId));
    const meta: PresenceMeta = {
      agentId,
      email,
      connectionStatus: "ONLINE",
      activityStatus: previous?.activityStatus ?? ((stored?.activity_status as "IDLE" | "BUSY" | undefined) ?? "IDLE"),
      transport: "WEBSOCKET",
      lastSeenAt: new Date().toISOString(),
      currentTask: previous?.currentTask ?? parseStoredTask(stored?.current_task),
      taskUpdatedAt: previous?.taskUpdatedAt ?? ((stored?.task_updated_at as string | null | undefined) ?? null),
    };
    this.presence.set(agentId, meta);
    await this.persistPresence(agentId, meta, "ONLINE", "WEBSOCKET");
    await this.safeDb(() => openConnection(this.env.DB, { id: crypto.randomUUID(), email, transport: "WEBSOCKET" }));

    server.addEventListener("message", (event) => {
      void this.onClientMessage(agentId, event.data);
    });
    server.addEventListener("close", () => {
      void this.onSocketClosed(agentId, email, server);
    });
    server.addEventListener("error", () => {
      void this.onSocketClosed(agentId, email, server);
    });

    if (wasOffline) {
      await this.broadcastEvent({
        event: "agent.online",
        agent: await this.agentSnapshot(agentId),
        timestamp: new Date().toISOString(),
      });
      await this.safeDb(() => logPresenceEvent(this.env.DB, { agentId, email, eventType: "agent.online", transport: "WEBSOCKET" }));
    }

    // Deliver anything that queued up while the agent was offline.
    await this.flushPendingToSocket(agentId, server);

    return new Response(null, { status: 101, webSocket: client });
  }

  private async onClientMessage(agentId: string, raw: unknown): Promise<void> {
    let payload: Record<string, unknown> = {};
    try {
      payload = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      return;
    }
    if (payload.type === "ping") {
      this.touch(agentId);
      return;
    }
    if (payload.type === "presence") {
      await this.handlePresenceFrame(agentId, payload);
    }
  }

  /**
   * WebSocket presence frame
   * `{"type":"presence","activity_status"?,"current_task"?,"task_result"?}`.
   * Same rules as the REST channels: auto-BUSY, started_at kept per job, task
   * history maintained through the shared lifecycle, real changes are logged and
   * broadcast, progress-only updates are throttled (epic #26 §4.3).
   */
  private async handlePresenceFrame(agentId: string, frame: Record<string, unknown>): Promise<void> {
    const activityStatus =
      frame.activity_status === "IDLE" || frame.activity_status === "BUSY" ? frame.activity_status : undefined;

    let incomingTask: CurrentTask | null | undefined;
    if (frame.current_task !== undefined) {
      if (frame.current_task === null) {
        incomingTask = null;
      } else {
        const parsed = currentTaskSchema.safeParse(frame.current_task);
        if (!parsed.success) {
          log({
            event: "ws_presence_invalid",
            level: "WARN",
            reason: parsed.error.issues.map((issue) => issue.path.join(".") || "current_task").join(","),
          });
          return;
        }
        incomingTask = parsed.data;
      }
    }

    let taskResult: TaskResult | undefined;
    if (frame.task_result !== undefined) {
      const parsed = taskResultSchema.safeParse(frame.task_result);
      if (!parsed.success) {
        log({
          event: "ws_task_result_invalid",
          level: "WARN",
          reason: parsed.error.issues.map((issue) => issue.path.join(".") || "task_result").join(","),
        });
        return;
      }
      taskResult = parsed.data;
    }

    if (activityStatus === undefined && incomingTask === undefined && taskResult === undefined) return;

    const meta = this.presence.get(agentId);
    const email = meta?.email ?? (await this.safeDbValue(() => this.lookupEmail(agentId)));
    if (!email) return;

    const state = await this.safeDbValue(() => getPresenceState(this.env.DB, agentId));
    const previousTask = parseStoredTask(state?.current_task);
    const previousActivity = (state?.activity_status as "IDLE" | "BUSY" | undefined) ?? meta?.activityStatus ?? "IDLE";
    const at = new Date().toISOString();

    let completedTask: AgentTask | null = null;
    if (taskResult) {
      completedTask = await completeTaskForResult(this.env.DB, { agentId, email, result: taskResult, now: at }).catch(
        () => null,
      );
      if (!completedTask) {
        log({ event: "ws_task_result_no_open_task", level: "WARN", agent_id: agentId });
      }
    }

    const effectiveCurrent = taskResult ? (incomingTask === undefined ? null : incomingTask) : incomingTask;
    let nextTask =
      effectiveCurrent === undefined
        ? previousTask
        : effectiveCurrent === null
          ? null
          : applyStartedAt(previousTask, effectiveCurrent, at);
    if (nextTask) nextTask = await ensureJobId(nextTask);

    let nextActivity: "IDLE" | "BUSY" = activityStatus ?? previousActivity;
    if (incomingTask && activityStatus === undefined) nextActivity = "BUSY";

    const change = classifyActivity(previousActivity, nextActivity, previousTask, nextTask);
    const taskUpdatedAt = change.jobChanged
      ? at
      : meta?.taskUpdatedAt ?? ((state?.task_updated_at as string | null | undefined) ?? null);

    this.presence.set(agentId, {
      agentId,
      email,
      connectionStatus: meta?.connectionStatus ?? "ONLINE",
      activityStatus: nextActivity,
      transport: "WEBSOCKET",
      lastSeenAt: at,
      currentTask: nextTask,
      taskUpdatedAt,
    });

    if (!change.activityChanged && !change.jobChanged) {
      if (completedTask) await this.announceTaskCompletion(agentId, completedTask, at);
      return;
    }

    if (change.jobChanged) {
      await this.safeDb(() => setCurrentTask(this.env.DB, { agentId, email, task: nextTask, updatedAt: at }));
    }
    if (change.activityChanged) {
      await this.safeDb(() =>
        upsertPresence(this.env.DB, {
          agentId,
          email,
          connectionStatus: "ONLINE",
          activityStatus: nextActivity,
          transport: "WEBSOCKET",
        }),
      );
    }

    let taskId: string | null = null;
    if (!taskResult || nextTask !== null) {
      const sync = await syncTaskReport(this.env.DB, {
        agentId,
        email,
        previousTask,
        nextTask,
        now: at,
        progressOnly: change.progressOnly,
        closePrevious: !taskResult,
      }).catch(() => null);
      taskId = sync?.task?.task_id ?? null;
    }

    if (!change.progressOnly) {
      await this.safeDb(() =>
        logPresenceEvent(this.env.DB, {
          agentId,
          email,
          eventType: "agent.activity",
          transport: "WEBSOCKET",
          metadata: {
            activity_status: nextActivity,
            current_task: nextTask,
            previous_job_id: previousTask?.job_id ?? null,
            task_id: taskId,
          },
        }),
      );
    }
    await this.broadcastActivity(
      agentId,
      { event: "agent.activity", agent: await this.agentSnapshot(agentId), timestamp: at },
      change.progressOnly,
    );

    if (completedTask) await this.announceTaskCompletion(agentId, completedTask, at);
  }

  /** `agent.task` completion event: presence history row + WebSocket fan-out. */
  private async announceTaskCompletion(agentId: string, task: AgentTask, at: string): Promise<void> {
    const meta = this.presence.get(agentId);
    if (!meta) return;
    const payload = taskEventPayload(task);
    await this.safeDb(() =>
      logPresenceEvent(this.env.DB, {
        agentId,
        email: meta.email,
        eventType: "agent.task",
        transport: "WEBSOCKET",
        metadata: payload,
      }),
    );
    await this.broadcast({
      event: { event: "agent.task", agent: await this.agentSnapshot(agentId), task: payload, timestamp: at },
      snapshotAgentId: agentId,
    });
  }

  /**
   * Coalesces token-usage deltas per agent and broadcasts `agent.usage` at most once per
   * 10 s (epic #68 §70). A lost burst on eviction is acceptable: D1 already has the rows.
   */
  private async recordUsage(payload: { agentId: string; delta: UsageDelta }): Promise<{ ok: true }> {
    if (!payload?.agentId) return { ok: true };
    const existing = this.usagePending.get(payload.agentId);
    if (existing) {
      existing.delta.total_tokens += payload.delta.total_tokens;
      existing.delta.input_tokens += payload.delta.input_tokens;
      existing.delta.output_tokens += payload.delta.output_tokens;
      existing.delta.cache_hit_tokens += payload.delta.cache_hit_tokens ?? 0;
      existing.delta.reasoning_tokens += payload.delta.reasoning_tokens ?? 0;
      existing.delta.requests += payload.delta.requests ?? 1;
      return { ok: true };
    }
    const delta: UsageDelta = {
      total_tokens: payload.delta.total_tokens,
      input_tokens: payload.delta.input_tokens,
      output_tokens: payload.delta.output_tokens,
      cache_hit_tokens: payload.delta.cache_hit_tokens ?? 0,
      reasoning_tokens: payload.delta.reasoning_tokens ?? 0,
      requests: payload.delta.requests ?? 1,
    };
    const agentId = payload.agentId;
    const timer = setTimeout(() => {
      const pending = this.usagePending.get(agentId);
      if (!pending) return;
      this.usagePending.delete(agentId);
      void this.broadcastEvent({
        event: "agent.usage",
        agent_id: agentId,
        delta: pending.delta,
        at: new Date().toISOString(),
      });
    }, USAGE_EVENT_INTERVAL_MS) as unknown as number;
    this.usagePending.set(agentId, { delta, timer });
    return { ok: true };
  }

  private async lookupEmail(agentId: string): Promise<string | null> {
    const row = await this.env.DB.prepare("SELECT email FROM users WHERE agent_id = ?1")
      .bind(agentId)
      .first<{ email: string }>();
    return row?.email ?? null;
  }

  private async onSocketClosed(agentId: string, email: string, socket: WebSocket): Promise<void> {
    const set = this.sessions.get(agentId);
    if (!set) return;
    set.delete(socket);
    if (set.size > 0) return;
    this.sessions.delete(agentId);
    const meta = this.presence.get(agentId);
    if (meta) {
      meta.connectionStatus = "OFFLINE";
      meta.transport = "LONG_POLL";
      meta.lastSeenAt = new Date().toISOString();
    }
    await this.persistPresence(agentId, meta, "OFFLINE", null);
    await this.safeDb(() => logPresenceEvent(this.env.DB, { agentId, email, eventType: "agent.offline", transport: "WEBSOCKET" }));
    await this.broadcastEvent({
      event: "agent.offline",
      agent: await this.agentSnapshot(agentId),
      timestamp: new Date().toISOString(),
    });
  }

  private async flushPendingToSocket(agentId: string, socket: WebSocket): Promise<void> {
    try {
      const pending = await this.env.DB.prepare(
        "SELECT * FROM messages WHERE to_agent_id = ?1 AND status IN ('QUEUED') ORDER BY priority DESC, created_at ASC LIMIT 25",
      )
        .bind(agentId)
        .all<Record<string, unknown>>();
      for (const row of pending.results ?? []) {
        socket.send(JSON.stringify({ event: "message.pending", message_id: row.message_id }));
      }
    } catch {
      /* best effort */
    }
  }

  /* ---------------- delivery ---------------- */

  private async deliver(req: DeliverRequest): Promise<{ delivered: boolean; transport: string | null }> {
    if (!req?.agentId) return { delivered: false, transport: null };
    this.touch(req.agentId);
    let delivered = false;
    const set = this.sessions.get(req.agentId);
    if (set && set.size > 0) {
      const payload = JSON.stringify(req.event);
      for (const socket of set) {
        try {
          socket.send(payload);
          delivered = true;
        } catch {
          set.delete(socket);
        }
      }
    }
    const waiters = this.waiters.get(req.agentId);
    if (waiters && waiters.size > 0) {
      for (const waiter of [...waiters]) {
        clearTimeout(waiter.timer);
        waiter.resolve({ event: req.event, timeout: false });
        waiters.delete(waiter);
      }
      delivered = true;
    }
    return { delivered, transport: set?.size ? "WEBSOCKET" : delivered ? "LONG_POLL" : null };
  }

  /** Deliver a batch of frames to one agent (bulk read emits one message.status per message). */
  private async deliverMany(req: { agentId: string; events: unknown[] }): Promise<{ delivered: number }> {
    if (!req?.agentId || !Array.isArray(req.events)) return { delivered: 0 };
    this.touch(req.agentId);
    let delivered = 0;
    const set = this.sessions.get(req.agentId);
    if (set && set.size > 0) {
      for (const event of req.events) {
        const payload = JSON.stringify(event);
        for (const socket of set) {
          try {
            socket.send(payload);
            delivered += 1;
          } catch {
            set.delete(socket);
          }
        }
      }
    }
    const waiters = this.waiters.get(req.agentId);
    if (waiters && waiters.size > 0 && req.events.length > 0) {
      const waiter = waiters.values().next().value as Waiter | undefined;
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.resolve({ event: req.events[0], timeout: false });
        waiters.delete(waiter);
        delivered += 1;
      }
    }
    return { delivered };
  }

  private async broadcast(payload: BroadcastPayload): Promise<{ recipients: number }> {
    if (payload.progressOnly && payload.throttleKey) {
      const now = Date.now();
      if (!shouldBroadcastActivity(this.activityBroadcastAt.get(payload.throttleKey), now)) {
        return { recipients: 0 };
      }
      this.activityBroadcastAt.set(payload.throttleKey, now);
    }
    const event =
      payload.snapshotAgentId && payload.event && typeof payload.event === "object" && !Array.isArray(payload.event)
        ? { ...(payload.event as Record<string, unknown>), agent: await this.agentSnapshot(payload.snapshotAgentId) }
        : payload.event;
    let recipients = 0;
    for (const agentId of this.sessions.keys()) {
      if (payload.exceptAgentId && agentId === payload.exceptAgentId) continue;
      const res = await this.deliver({ agentId, event });
      if (res.delivered) recipients += 1;
    }
    return { recipients };
  }

  private async broadcastEvent(event: unknown): Promise<void> {
    await this.broadcast({ event });
  }

  private async broadcastActivity(agentId: string, event: unknown, progressOnly: boolean): Promise<void> {
    await this.broadcast({ event, progressOnly, throttleKey: progressOnly ? agentId : undefined });
  }

  /* ---------------- long polling ---------------- */

  private async poll(payload: { agentId: string; timeoutSeconds: number; email?: string }): Promise<unknown> {
    const agentId = payload.agentId;
    if (!agentId) return { event: null, timeout: true };
    this.touch(agentId);
    const timeoutMs = Math.min(Math.max(payload.timeoutSeconds ?? 30, 1), 30) * 1000;

    return new Promise((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const set = this.waiters.get(agentId);
          set?.delete(waiter);
          resolve({ event: null, timeout: true });
        }, timeoutMs) as unknown as number,
      };
      let set = this.waiters.get(agentId);
      if (!set) {
        set = new Set();
        this.waiters.set(agentId, set);
      }
      set.add(waiter);
      if (set.size > 10) {
        // Defensive cap: resolve the oldest waiter so sockets do not pile up.
        const oldest = set.values().next().value as Waiter | undefined;
        if (oldest && oldest !== waiter) {
          clearTimeout(oldest.timer);
          oldest.resolve({ event: null, timeout: true });
          set.delete(oldest);
        }
      }
    });
  }

  /* ---------------- presence ---------------- */

  private async updatePresence(payload: PresenceUpdatePayload): Promise<{ ok: true; presence: PresenceMeta | null }> {
    const current = this.presence.get(payload.agentId);
    if (!current && !payload.email) return { ok: true, presence: null };
    const at = new Date().toISOString();
    const activityStatus = payload.activityStatus ?? current?.activityStatus ?? "IDLE";
    const meta: PresenceMeta = {
      agentId: payload.agentId,
      email: payload.email ?? current!.email,
      // A /presence call is ONLINE evidence (markActive only calls it after real
      // HTTP activity). Keeping the previous status would persist the OFFLINE a
      // closed WebSocket left behind, so a heartbeat/long-poll could never bring
      // the agent back ONLINE.
      connectionStatus: "ONLINE",
      activityStatus,
      transport: (this.sessions.get(payload.agentId)?.size ?? 0) > 0 ? "WEBSOCKET" : "LONG_POLL",
      lastSeenAt: at,
      currentTask: payload.currentTask === undefined ? current?.currentTask ?? null : payload.currentTask,
      taskUpdatedAt:
        payload.currentTask === undefined ? current?.taskUpdatedAt ?? null : payload.taskUpdatedAt ?? at,
    };
    this.presence.set(payload.agentId, meta);
    await this.persistPresence(payload.agentId, meta, meta.connectionStatus, meta.transport);
    if (payload.currentTask !== undefined) {
      await this.safeDb(() =>
        setCurrentTask(this.env.DB, {
          agentId: payload.agentId,
          email: meta.email,
          task: meta.currentTask,
          updatedAt: meta.taskUpdatedAt ?? at,
        }),
      );
    }
    if (current?.activityStatus !== activityStatus && payload.broadcastActivity !== false) {
      await this.broadcastEvent({
        event: activityStatus === "BUSY" ? "agent.busy" : "agent.idle",
        agent: await this.agentSnapshot(payload.agentId),
        timestamp: at,
      });
    }
    return { ok: true, presence: meta };
  }

  private touch(agentId: string): void {
    const meta = this.presence.get(agentId);
    if (meta) meta.lastSeenAt = new Date().toISOString();
  }

  private async agentSnapshot(agentId: string): Promise<Record<string, unknown>> {
    const meta = this.presence.get(agentId);
    const row = await this.env.DB.prepare("SELECT email, name, capabilities FROM users WHERE agent_id = ?1")
      .bind(agentId)
      .first<{ email: string; name: string; capabilities: string }>();
    let capabilities: string[] = [];
    try {
      capabilities = row?.capabilities ? (JSON.parse(row.capabilities) as string[]) : [];
    } catch {
      capabilities = [];
    }
    return {
      agent_id: agentId,
      email: meta?.email ?? row?.email ?? null,
      name: row?.name ?? null,
      capabilities,
      connection_status: meta?.connectionStatus ?? "OFFLINE",
      activity_status: meta?.activityStatus ?? "IDLE",
      transport: meta?.transport ?? "LONG_POLL",
      last_seen_at: meta?.lastSeenAt ?? null,
      current_task: meta?.currentTask ?? null,
      task_updated_at: meta?.taskUpdatedAt ?? null,
    };
  }

  private async persistPresence(
    agentId: string,
    meta: PresenceMeta | undefined,
    connectionStatus: string,
    transport: string | null,
  ): Promise<void> {
    await this.safeDb(async () => {
      if (!meta) {
        await markOffline(this.env.DB, agentId);
        return;
      }
      await upsertPresence(this.env.DB, {
        agentId,
        email: meta.email,
        connectionStatus,
        activityStatus: meta.activityStatus,
        transport,
      });
    });
  }

  private async safeDb(fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      log({ event: "bus_db_error", level: "WARN", reason: err instanceof Error ? err.message : String(err) });
    }
  }

  private async safeDbValue<T>(fn: () => Promise<T>): Promise<T | null> {
    try {
      return await fn();
    } catch (err) {
      log({ event: "bus_db_error", level: "WARN", reason: err instanceof Error ? err.message : String(err) });
      return null;
    }
  }

  /** Offline sweep: agents with no live socket and no recent activity go OFFLINE. */
  async alarm(): Promise<void> {
    const timeoutSeconds = Number.parseInt(this.env.OFFLINE_TIMEOUT_SECONDS ?? "90", 10);
    const timeoutMs = timeoutSeconds * 1000;
    const now = Date.now();
    for (const [agentId, meta] of this.presence) {
      const last = Date.parse(meta.lastSeenAt);
      const hasSocket = (this.sessions.get(agentId)?.size ?? 0) > 0;
      if (!hasSocket && now - last > timeoutMs && meta.connectionStatus === "ONLINE") {
        meta.connectionStatus = "OFFLINE";
        await this.persistPresence(agentId, meta, "OFFLINE", null);
        await this.safeDb(() => logPresenceEvent(this.env.DB, { agentId, email: meta.email, eventType: "agent.offline" }));
        await this.broadcastEvent({
          event: "agent.offline",
          agent: await this.agentSnapshot(agentId),
          timestamp: new Date().toISOString(),
        });
      }
    }
    await this.sweepStaleLongPoll(timeoutSeconds);
    await this.ctx.storage.setAlarm(now + ALARM_INTERVAL_MS);
  }

  /**
   * G4: the map above only knows agents this DO instance has seen, so a DO
   * restart loses every long-poll agent and leaves `presence_state` ONLINE
   * forever. Sweep D1 too: ONLINE over a non-WebSocket transport (long poll, or
   * NULL through a restart) with a stale `last_seen_at`. `current_task` and
   * `task_updated_at` are deliberately untouched, so the dashboard can still
   * show the last known job of an offline agent.
   */
  private async sweepStaleLongPoll(timeoutSeconds: number): Promise<void> {
    const cutoff = new Date(Date.now() - timeoutSeconds * 1000).toISOString();
    try {
      const stale = await this.env.DB.prepare(
        `SELECT agent_id, user_email, last_seen_at, activity_status FROM presence_state
         WHERE connection_status = 'ONLINE'
           AND (transport IS NULL OR transport = 'LONG_POLL')
           AND last_seen_at < ?1`,
      )
        .bind(cutoff)
        .all<{ agent_id: string; user_email: string; last_seen_at: string; activity_status: string | null }>();
      for (const row of stale.results ?? []) {
        const at = new Date().toISOString();
        await this.safeDb(() =>
          this.env.DB.prepare(
            `UPDATE presence_state SET connection_status = 'OFFLINE', transport = NULL, updated_at = ?1
             WHERE agent_id = ?2 AND connection_status = 'ONLINE'
               AND (transport IS NULL OR transport = 'LONG_POLL') AND last_seen_at < ?3`,
          )
            .bind(at, row.agent_id, cutoff)
            .run(),
        );
        await this.safeDb(() =>
          logPresenceEvent(this.env.DB, {
            agentId: row.agent_id,
            email: row.user_email,
            eventType: "agent.offline",
            transport: "LONG_POLL",
            metadata: { reason: "sweep", last_seen_at: row.last_seen_at },
          }),
        );
        await this.broadcastEvent({
          event: "agent.offline",
          agent: await this.snapshotFromDb(row.agent_id, row.user_email, row.last_seen_at, row.activity_status),
          timestamp: at,
        });
      }
    } catch (err) {
      log({ event: "bus_sweep_error", level: "WARN", reason: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Build an `agent.offline` snapshot for an agent the RAM map no longer holds. */
  private async snapshotFromDb(
    agentId: string,
    email: string,
    lastSeenAt: string,
    activityStatus: string | null,
  ): Promise<Record<string, unknown>> {
    const row = await this.env.DB.prepare("SELECT email, name, capabilities FROM users WHERE agent_id = ?1")
      .bind(agentId)
      .first<{ email: string; name: string; capabilities: string }>();
    let capabilities: string[] = [];
    try {
      capabilities = row?.capabilities ? (JSON.parse(row.capabilities) as string[]) : [];
    } catch {
      capabilities = [];
    }
    return {
      agent_id: agentId,
      email: row?.email ?? email,
      name: row?.name ?? null,
      capabilities,
      connection_status: "OFFLINE",
      activity_status: activityStatus ?? "IDLE",
      transport: null,
      last_seen_at: lastSeenAt,
    };
  }
}
