import { useEffect, useRef } from "react";

/**
 * Tiny fan-out for realtime bus frames (spec §7.2).
 *
 * `App.tsx` owns the single `openRealtime` connection; it publishes every frame here so
 * individual pages can react without another socket and without re-rendering on `tick`.
 * Consumers patch their own state — they must not refetch on each event.
 */

export type BusFrame = Record<string, unknown>;

type Listener = (frame: BusFrame) => void;

const listeners = new Set<Listener>();

/** Publish one frame received from the bus. Called by App on every realtime event. */
export function publishBusFrame(frame: BusFrame): void {
  for (const listener of listeners) {
    try {
      listener(frame);
    } catch {
      // A broken consumer must not take down the other subscribers.
    }
  }
}

/** Subscribe to bus frames. Returns an unsubscribe function. */
export function subscribeBusFrames(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * React helper: run `handler` for every incoming frame.
 * The handler is kept in a ref so consumers can pass an inline closure without
 * resubscribing on every render.
 */
export function useBusFrames(handler: Listener): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    return subscribeBusFrames((frame) => ref.current(frame));
  }, []);
}

/** Event names that carry an agent row (spec §7.2 / issue #2). */
export const AGENT_EVENT_RE = /^agent\.(online|offline|busy|idle|activity|updated|usage)$/u;

/** Extract the agent id from a frame, tolerating the shapes the bus has used. */
export function frameAgentId(frame: BusFrame): string | undefined {
  const agent = frame["agent"];
  if (agent && typeof agent === "object") {
    const id = (agent as Record<string, unknown>)["agent_id"];
    if (typeof id === "string") return id;
  }
  const direct = frame["agent_id"];
  return typeof direct === "string" ? direct : undefined;
}
