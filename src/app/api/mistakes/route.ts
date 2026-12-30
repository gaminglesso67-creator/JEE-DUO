import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const data = await withRlsTransaction(user.id, async (tx) => {
    const settingsRes = await tx.query<{ revision_intervals_days: number[] }>(
      `SELECT revision_intervals_days FROM public.platform_settings WHERE id = 1`
    );

    // Fetch own mistake notes (and partner's ONLY when shared_status = 'shared', enforced by RLS!)
    // Also fetch accepted_answers & solution ONLY when can_view_question_solution(question_id) passes!
    const notesRes = await tx.query(
      `SELECT mn.*,
              p.display_name AS owner_name,
              p.student_slug AS owner_slug,
              q.question_number,
              q.question_type,
              q.question_text,
              q.difficulty,
              q.subtopic,
              q.test_version_id,
              s.id AS subject_id,
              s.code AS subject_code,
              s.name AS subject_name,
              c.id AS chapter_id,
              c.name AS chapter_name,
              t.id AS test_id,
              t.title AS test_title,
              ak.accepted_answers,
              sol.solution_text
       FROM public.mistake_notes mn
       JOIN public.profiles p ON p.id = mn.user_id
       JOIN public.questions q ON q.id = mn.question_id
       JOIN public.subjects s ON s.id = q.subject_id
       LEFT JOIN public.chapters c ON c.id = q.chapter_id
       JOIN public.test_versions tv ON tv.id = q.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       LEFT JOIN public.answer_keys ak ON ak.question_id = q.id
       LEFT JOIN public.solutions sol ON sol.question_id = q.id
       ORDER BY COALESCE(mn.next_revision_at, mn.updated_at) ASC`
    );

    return {
      notes: notesRes.rows,
      revision_intervals_days: settingsRes.rows[0]?.revision_intervals_days ?? [
        1, 3, 7, 14,
      ],
    };
  });

  return NextResponse.json(data);
}

const UpsertMistakeSchema = z.object({
  question_id: z.string().uuid(),
  attempt_id: z.string().uuid().optional(),
  mistake_type: z
    .enum([
      "conceptual_misunderstanding",
      "formula_recall",
      "calculation_error",
      "question_interpretation",
      "incorrect_application",
      "time_management",
      "guessing",
      "careless_error",
      "not_studied",
      "other",
    ])
    .nullable()
    .optional(),
  personal_note: z.string().max(4000).optional(),
  mastery_status: z
    .enum(["new", "needs_revision", "practising", "corrected", "mastered"])
    .optional(),
  shared_status: z.enum(["private", "shared"]).optional(),
  advance_revision_stage: z.boolean().optional(),
});

export async function PATCH(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = UpsertMistakeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid mistake note." },
      { status: 400 }
    );
  }

  const d = parsed.data;

  const updated = await withRlsTransaction(user.id, async (tx) => {
    const intervalsRes = await tx.query<{ revision_intervals_days: number[] }>(
      `SELECT revision_intervals_days FROM public.platform_settings WHERE id = 1`
    );
    const intervals = intervalsRes.rows[0]?.revision_intervals_days ?? [1, 3, 7, 14];

    const curRes = await tx.query<{ revision_stage: number }>(
      `SELECT revision_stage FROM public.mistake_notes WHERE user_id = $1 AND question_id = $2`,
      [user.id, d.question_id]
    );
    const currentStage = curRes.rows[0]?.revision_stage ?? 0;
    const nextStage = d.advance_revision_stage
      ? Math.min(intervals.length - 1, currentStage + 1)
      : currentStage;
    const daysToAdd = intervals[nextStage] ?? 14;

    const res = await tx.query(
      `INSERT INTO public.mistake_notes (
         user_id, question_id, attempt_id, mistake_type, personal_note,
         mastery_status, shared_status, revision_stage, last_revised_at, next_revision_at
       ) VALUES (
         $1, $2, $3, $4, COALESCE($5, ''),
         COALESCE($6, 'needs_revision'), COALESCE($7, 'private'), $8,
         CASE WHEN $9::boolean THEN now() ELSE NULL END,
         now() + make_interval(days => $10)
       )
       ON CONFLICT (user_id, question_id) DO UPDATE
       SET mistake_type = CASE WHEN $11::boolean THEN $4 ELSE public.mistake_notes.mistake_type END,
           personal_note = COALESCE($5, public.mistake_notes.personal_note),
           mastery_status = COALESCE($6, public.mistake_notes.mastery_status),
           shared_status = COALESCE($7, public.mistake_notes.shared_status),
           revision_stage = CASE WHEN $9::boolean THEN $8 ELSE public.mistake_notes.revision_stage END,
           last_revised_at = CASE WHEN $9::boolean THEN now() ELSE public.mistake_notes.last_revised_at END,
           next_revision_at = CASE
             WHEN $6 = 'mastered' THEN NULL
             WHEN $9::boolean THEN now() + make_interval(days => $10)
             ELSE COALESCE(public.mistake_notes.next_revision_at, now() + interval '1 day')
           END
       RETURNING *`,
      [
        user.id,
        d.question_id,
        d.attempt_id ?? null,
        d.mistake_type ?? null,
        d.personal_note ?? null,
        d.mastery_status ?? null,
        d.shared_status ?? null,
        nextStage,
        Boolean(d.advance_revision_stage),
        daysToAdd,
        d.mistake_type !== undefined,
      ]
    );
    return res.rows[0];
  });

  return NextResponse.json({ note: updated });
}

export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const id = request.nextUrl.searchParams.get("id");
  const deleteAll = request.nextUrl.searchParams.get("all") === "true";

  if (!id && !deleteAll) {
    return NextResponse.json(
      { error: "Provide id or all=true to delete revision logs." },
      { status: 400 }
    );
  }

  const deletedCount = await withRlsTransaction(user.id, async (tx) => {
    if (deleteAll) {
      const res = await tx.query(
        `DELETE FROM public.mistake_notes WHERE user_id = $1`,
        [user.id]
      );
      return res.rowCount;
    }
    const res = await tx.query(
      `DELETE FROM public.mistake_notes WHERE id = $1 AND user_id = $2`,
      [id, user.id]
    );
    return res.rowCount;
  });

  return NextResponse.json({ deleted: true, count: deletedCount });
}
