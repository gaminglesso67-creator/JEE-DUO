import { type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { subscribeRealtimeChannel } from "@/lib/realtime/bus";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return new Response("Unauthorised", { status: 401 });
  }

  const channel = request.nextUrl.searchParams.get("channel") || `user:${user.id}`;

  // Prevent subscribing to another user's private notification channel
  if (channel.startsWith("user:") && channel !== `user:${user.id}`) {
    return new Response("Forbidden channel", { status: 403 });
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream({
    start(controller) {
      const send = (obj: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
        } catch {
          // Stream closed
        }
      };

      send({
        channel,
        event: "connected",
        payload: { ok: true },
        timestamp: new Date().toISOString(),
      });

      const unsubscribe = subscribeRealtimeChannel(channel, (msg) => {
        send(msg);
      });

      const pingTimer = setInterval(() => {
        send({
          channel,
          event: "ping",
          payload: {},
          timestamp: new Date().toISOString(),
        });
      }, 20_000);

      cleanup = () => {
        clearInterval(pingTimer);
        unsubscribe();
      };

      request.signal.addEventListener("abort", () => {
        cleanup?.();
      });
    },
    cancel() {
      cleanup?.();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
