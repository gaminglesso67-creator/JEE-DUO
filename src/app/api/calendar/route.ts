import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction, withServiceTransaction } from "@/lib/db/postgres";
import { dispatchNotification } from "@/lib/services/notifications";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const data = await withRlsTransaction(user.id, async (tx) => {
    const scheduled = await tx.query(
      `SELECT st.*, t.title AS linked_test_title
       FROM public.scheduled_tests st
       LEFT JOIN public.tests t ON t.id = st.test_id
       ORDER BY st.scheduled_at ASC`
    );
    const completed = await tx.query(
      `SELECT a.id AS attempt_id,
              p.display_name,
              p.student_slug,
              t.title AS test_title,
              t.category,
              a.submitted_at,
              r.total_score,
              r.maximum_marks
       FROM public.attempts a
       JOIN public.results r ON r.attempt_id = a.id
       JOIN public.profiles p ON p.id = a.user_id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE r.released_at IS NOT NULL
       ORDER BY a.submitted_at DESC
       LIMIT 40`
    );
    const dueRevisions = await tx.query(
      `SELECT mn.id, mn.next_revision_at, q.question_number, t.title AS test_title, s.name AS subject_name
       FROM public.mistake_notes mn
       JOIN public.questions q ON q.id = mn.question_id
       JOIN public.subjects s ON s.id = q.subject_id
       JOIN public.test_versions tv ON tv.id = q.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE mn.user_id = $1 AND mn.mastery_status <> 'mastered' AND mn.next_revision_at IS NOT NULL
       ORDER BY mn.next_revision_at ASC
       LIMIT 30`,
      [user.id]
    );
    const settings = await tx.query(
      `SELECT jee_exam_target_date, jee_exam_label FROM public.platform_settings WHERE id = 1`
    );

    return {
      scheduled: scheduled.rows,
      completed: completed.rows,
      revisions: dueRevisions.rows,
      countdown: settings.rows[0] ?? null,
    };
  });

  return NextResponse.json(data);
}

const CreateScheduleSchema = z.object({
  test_id: z.string().uuid().nullable().optional(),
  title: z.string().trim().min(2).max(160),
  event_category: z.enum([
    "full_mock",
    "subject_test",
    "chapter_test",
    "revision_session",
    "milestone",
  ]),
  duration_minutes: z.number().int().min(5).max(600),
  scheduled_at: z.string(),
  available_from: z.string().nullable().optional(),
  available_until: z.string().nullable().optional(),
  reminder_minutes_before: z.number().int().min(0).max(1440).optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  if (!user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Only administrators may schedule examinations." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = CreateScheduleSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid schedule entry." },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const created = await withServiceTransaction(async (tx) => {
    const ins = await tx.query<{ id: string }>(
      `INSERT INTO public.scheduled_tests (
         test_id, title, event_category, duration_minutes, scheduled_at,
         available_from, available_until, reminder_minutes_before, notes, created_by
       ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8, $9, $10)
       RETURNING *`,
      [
        d.test_id ?? null,
        d.title,
        d.event_category,
        d.duration_minutes,
        d.scheduled_at,
        d.available_from ?? null,
        d.available_until ?? null,
        d.reminder_minutes_before ?? 30,
        d.notes ?? null,
        user.id,
      ]
    );

    const members = await tx.query<{ id: string }>(
      `SELECT id FROM public.profiles WHERE is_active = true`
    );
    for (const m of members.rows) {
      await dispatchNotification(
        {
          userId: m.id,
          type: "exam_scheduled",
          title: `Scheduled: ${d.title}`,
          message: `"${d.title}" was added to the JEE DUO shared examination calendar.`,
          targetUrl: "/calendar",
        },
        tx
      );
    }

    return ins.rows[0];
  });

  return NextResponse.json({ scheduled: created }, { status: 201 });
}

export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user || !user.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing schedule id." }, { status: 400 });
  }

  await withRlsTransaction(user.id, async (tx) => {
    await tx.query(`DELETE FROM public.scheduled_tests WHERE id = $1`, [id]);
  });
  return NextResponse.json({ ok: true });
}
