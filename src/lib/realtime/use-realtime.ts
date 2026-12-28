"use client";

import * as React from "react";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export interface ClientRealtimeEvent {
  channel: string;
  event: string;
  payload: Record<string, unknown>;
  timestamp: string;
}

/**
 * Subscribes to a named realtime channel.
 * - Uses Supabase Realtime Broadcast/Postgres Changes when Supabase Cloud is configured.
 * - Also connects to `/api/realtime/stream` SSE so server-side atomic mutations
 *   (room readiness, 5s countdown, sanitized partner progress, result release, notifications)
 *   arrive immediately in both cloud and local PostgreSQL modes without high-frequency polling.
 */
export function useRealtimeChannel(
  channelName: string | null,
  onEvent: (event: ClientRealtimeEvent) => void
) {
  const callbackRef = React.useRef(onEvent);
  React.useEffect(() => {
    callbackRef.current = onEvent;
  }, [onEvent]);

  const [connected, setConnected] = React.useState(false);

  React.useEffect(() => {
    if (!channelName) return;

    let closed = false;
    const supabase = getSupabaseBrowserClient();
    const sbChannel = supabase
      ? supabase
          .channel(channelName)
          .on("broadcast", { event: "*" }, (msg) => {
            callbackRef.current({
              channel: channelName,
              event: msg.event,
              payload: (msg.payload as Record<string, unknown>) ?? {},
              timestamp: new Date().toISOString(),
            });
          })
          .subscribe((status) => {
            if (!closed && status === "SUBSCRIBED") {
              setConnected(true);
            }
          })
      : null;

    const es = new EventSource(
      `/api/realtime/stream?channel=${encodeURIComponent(channelName)}`
    );

    es.onopen = () => {
      if (!closed) setConnected(true);
    };

    es.onmessage = (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as ClientRealtimeEvent;
        if (parsed.event === "ping") return;
        callbackRef.current(parsed);
      } catch {
        // Ignore malformed frame
      }
    };

    es.onerror = () => {
      if (!closed && !sbChannel) {
        setConnected(false);
      }
    };

    return () => {
      closed = true;
      es.close();
      if (sbChannel && supabase) {
        void supabase.removeChannel(sbChannel);
      }
    };
  }, [channelName]);

  return { connected };
}
