import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { publishRealtimeEvent } from "@/lib/realtime/bus";
import {
  getSharedRoomDetails,
  joinSharedExamRoom,
  toggleSharedRoomReady,
} from "@/lib/services/exam-service";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const { roomId } = await context.params;
    const details = await getSharedRoomDetails({
      userId: user.id,
      roomId,
    });
    return NextResponse.json(details);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Room not found.";
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status: msg.startsWith("NOT_FOUND:") ? 404 : 400 }
    );
  }
}

const RoomActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("join"),
  }),
  z.object({
    action: z.literal("ready"),
    is_ready: z.boolean(),
    presentation_mode: z.enum(["structured", "original_pdf"]).optional(),
    acknowledged_instructions: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("heartbeat"),
    is_online: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("cancel"),
  }),
]);

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ roomId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const { roomId } = await context.params;
  const body = await request.json().catch(() => null);
  const parsed = RoomActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid room action." }, { status: 400 });
  }

  try {
    if (parsed.data.action === "join") {
      await joinSharedExamRoom({ userId: user.id, roomIdOrCode: roomId });
      const details = await getSharedRoomDetails({ userId: user.id, roomId });
      return NextResponse.json(details);
    }

    if (parsed.data.action === "ready") {
      if (
        parsed.data.is_ready &&
        parsed.data.acknowledged_instructions !== true
      ) {
        return NextResponse.json(
          { error: "Please acknowledge examination instructions before selecting Ready." },
          { status: 400 }
        );
      }
      await toggleSharedRoomReady({
        userId: user.id,
        roomId,
        isReady: parsed.data.is_ready,
        presentationMode: parsed.data.presentation_mode,
      });
      const details = await getSharedRoomDetails({ userId: user.id, roomId });
      return NextResponse.json(details);
    }

    if (parsed.data.action === "heartbeat") {
      const isOnline = parsed.data.is_online ?? true;
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.room_participants
           SET is_online = $1, last_heartbeat_at = now()
           WHERE room_id = $2 AND user_id = $3`,
          [isOnline, roomId, user.id]
        );
      });
      publishRealtimeEvent(`room:${roomId}`, "presence_heartbeat", {
        userId: user.id,
        isOnline,
      });
      return NextResponse.json({ ok: true });
    }

    if (parsed.data.action === "cancel") {
      await withRlsTransaction(user.id, async (tx) => {
        const res = await tx.query<{ id: string }>(
          `UPDATE public.exam_rooms
           SET status = 'cancelled'
           WHERE id = $1 AND status IN ('waiting', 'ready')
           RETURNING id`,
          [roomId]
        );
        if (res.rows.length === 0) {
          throw new Error("Only waiting rooms can be cancelled.");
        }
      });
      publishRealtimeEvent(`room:${roomId}`, "room_cancelled", { roomId });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Room action failed.";
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status: msg.startsWith("FORBIDDEN:") ? 403 : 400 }
    );
  }
}
