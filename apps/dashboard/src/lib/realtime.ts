import { getToken } from "./api";

export type RealtimeStatus = "connecting" | "online" | "polling" | "offline";

export interface RealtimeHandle {
  close: () => void;
}

export interface RealtimeOptions {
  onEvent: (event: Record<string, unknown>) => void;
  onStatus: (status: RealtimeStatus) => void;
}

/** Prefers WebSocket; falls back to REST long polling (spec §7.2) when WS is unavailable. */
export function openRealtime({ onEvent, onStatus }: RealtimeOptions): RealtimeHandle {
  const token = getToken();
  let closed = false;
  let socket: WebSocket | null = null;
  let pollTimer: number | null = null;
  let retry = 0;

  const wsUrl = () => {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${location.host}/api/v1/connect?access_token=${encodeURIComponent(token ?? "")}`;
  };

  const startPolling = () => {
    onStatus("polling");
    const loop = async () => {
      if (closed) return;
      try {
        const res = await fetch("/api/v1/messages/poll?timeout=25", {
          headers: { authorization: `Bearer ${getToken() ?? ""}` },
        });
        if (res.ok) {
          const data = (await res.json()) as {
            result?: {
              messages?: unknown[];
              room_messages?: unknown[];
              /** #83: sender-side lifecycle + echo frames, documented in AGENTS.md §4 as `events[]`. */
              events?: { event?: string; [key: string]: unknown }[];
            };
          };
          for (const message of data.result?.messages ?? []) onEvent({ event: "message", message });
          for (const message of data.result?.room_messages ?? []) onEvent({ event: "room.message", message });
          // `message.status` / `message.sent` arrive pre-shaped here; forward them untouched.
          for (const frame of data.result?.events ?? []) {
            if (frame && typeof frame.event === "string") onEvent(frame as Record<string, unknown>);
          }
        }
      } catch {
        /* ignore */
      }
      pollTimer = window.setTimeout(loop, 500);
    };
    void loop();
  };

  const connect = () => {
    if (closed) return;
    onStatus("connecting");
    try {
      socket = new WebSocket(wsUrl());
    } catch {
      startPolling();
      return;
    }
    socket.onopen = () => {
      retry = 0;
      onStatus("online");
    };
    socket.onmessage = (msg) => {
      try {
        onEvent(JSON.parse(msg.data as string) as Record<string, unknown>);
      } catch {
        /* ignore malformed frames */
      }
    };
    socket.onclose = () => {
      if (closed) return;
      onStatus("offline");
      retry += 1;
      if (retry >= 3) {
        startPolling();
        return;
      }
      window.setTimeout(connect, Math.min(1000 * retry, 5000));
    };
    socket.onerror = () => socket?.close();
  };

  connect();

  return {
    close() {
      closed = true;
      if (pollTimer) window.clearTimeout(pollTimer);
      socket?.close();
    },
  };
}
