import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { IntegrityEventSchema, TimeEventsBatchSchema } from "@/lib/types";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const { attemptId } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid event payload." }, { status: 400 });
  }

  try {
    await withRlsTransaction(user.id, async (tx) => {
      const check = await tx.query<{ id: string }>(
        `SELECT id FROM public.attempts WHERE id = $1 AND user_id = $2`,
        [attemptId, user.id]
      );
      if (check.rows.length === 0) {
        throw new Error("FORBIDDEN: Attempt not owned by current user.");
      }

      if ("events" in body && "session_id" in body) {
        const parsed = TimeEventsBatchSchema.safeParse(body);
        if (!parsed.success) {
          throw new Error("Invalid time event payload.");
        }
        for (const ev of parsed.data.events) {
          if (new Date(ev.ended_at).getTime() >= new Date(ev.started_at).getTime()) {
            await tx.query(
              `INSERT INTO public.question_time_events (
                 attempt_id, question_id, session_id, started_at, ended_at
               ) VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz)`,
              [attemptId, ev.question_id, parsed.data.session_id, ev.started_at, ev.ended_at]
            );
          }
        }
      }

      if ("event_type" in body) {
        const parsed = IntegrityEventSchema.safeParse(body);
        if (!parsed.success) {
          throw new Error("Invalid integrity event payload.");
        }
        await tx.query(
          `INSERT INTO public.integrity_events (
             attempt_id, event_type, event_timestamp, duration_seconds
           ) VALUES ($1, $2, COALESCE($3::timestamptz, now()), $4)`,
          [
            attemptId,
            parsed.data.event_type,
            parsed.data.event_timestamp ?? null,
            parsed.data.duration_seconds ?? null,
          ]
        );
      }
    });

    return NextResponse.json({ ok: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to record event.";
    return NextResponse.json(
      { error: msg },
      { status: msg.startsWith("FORBIDDEN:") ? 403 : 400 }
    );
  }
}
