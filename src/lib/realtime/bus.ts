import { EventEmitter } from "node:events";

export interface RealtimeMessage {
  channel: string;
  event: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

declare global {
  var __jeeDuoRealtimeEmitter: EventEmitter | undefined;
}

function getEmitter(): EventEmitter {
  if (!globalThis.__jeeDuoRealtimeEmitter) {
    const emitter = new EventEmitter();
    emitter.setMaxListeners(200);
    globalThis.__jeeDuoRealtimeEmitter = emitter;
  }
  return globalThis.__jeeDuoRealtimeEmitter;
}

export function publishRealtimeEvent(
  channel: string,
  event: string,
  payload: Record<string, unknown>
): void {
  const msg: RealtimeMessage = {
    channel,
    event,
    payload,
    timestamp: new Date().toISOString(),
  };
  getEmitter().emit(`chan:${channel}`, msg);
  getEmitter().emit("chan:*", msg);
}

export function subscribeRealtimeChannel(
  channel: string,
  listener: (msg: RealtimeMessage) => void
): () => void {
  const emitter = getEmitter();
  const key = `chan:${channel}`;
  emitter.on(key, listener);
  return () => {
    emitter.off(key, listener);
  };
}
