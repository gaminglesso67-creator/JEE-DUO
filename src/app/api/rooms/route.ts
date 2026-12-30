import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withServiceTransaction } from "@/lib/db/postgres";
import {
  createSharedExamRoom,
  joinSharedExamRoom,
  reconcileExpiredAttemptsAndRooms,
} from "@/lib/services/exam-service";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  await reconcileExpiredAttemptsAndRooms();

  // Both Kunal and Vaishnavi are authorised members of the private 2-student platform;
  // use service transaction so a waiting room created by one partner is immediately visible to the other.
  const rooms = await withServiceTransaction(async (tx) => {
    const res = await tx.query(
      `SELECT er.id,
              er.room_code,
              er.status,
              er.start_at,
              er.expires_at,
              er.result_released_at,
              er.created_at,
              t.id AS test_id,
              t.title AS test_title,
              t.category AS test_category,
              tv.duration_seconds,
              tv.maximum_marks,
              tv.total_questions,
              p.display_name AS creator_name,
              (SELECT COUNT(*)::int FROM public.room_participants rp WHERE rp.room_id = er.id) AS participant_count,
              (SELECT rp.attempt_id FROM public.room_participants rp WHERE rp.room_id = er.id AND rp.user_id = $1 LIMIT 1) AS my_attempt_id
       FROM public.exam_rooms er
       JOIN public.test_versions tv ON tv.id = er.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       JOIN public.profiles p ON p.id = er.created_by
       ORDER BY er.created_at DESC
       LIMIT 30`,
      [user.id]
    );
    return res.rows;
  });

  return NextResponse.json({ rooms });
}

const CreateOrJoinRoomSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create"),
    test_id: z.string().uuid(),
  }),
  z.object({
    action: z.literal("join"),
    room_code_or_id: z.string().trim().min(3),
  }),
]);

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const parsed = CreateOrJoinRoomSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid room request." },
        { status: 400 }
      );
    }

    if (parsed.data.action === "create") {
      const created = await createSharedExamRoom({
        creatorUserId: user.id,
        testId: parsed.data.test_id,
      });
      return NextResponse.json(created, { status: 201 });
    }

    const joined = await joinSharedExamRoom({
      userId: user.id,
      roomIdOrCode: parsed.data.room_code_or_id,
    });
    return NextResponse.json(joined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Room operation failed.";
    const status = msg.startsWith("FORBIDDEN:")
      ? 403
      : msg.startsWith("NOT_FOUND:")
      ? 404
      : 400;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}
