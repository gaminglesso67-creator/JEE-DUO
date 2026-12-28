import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { calculateComparableImprovement } from "@/lib/engine/scoring";
import { TestDetailInstructionsClient } from "@/components/exam/test-instructions-client";
import { DEFAULT_JEE_MARKING_POLICY, type AttemptType, type MarkingPolicy } from "@/lib/types";

export const metadata = { title: "Examination Instructions & History" };

export default async function TestDetailPage({
  params,
}: {
  params: Promise<{ testId: string }>;
}) {
  const user = await requireUser();
  const { testId } = await params;

  const data = await withRlsTransaction(user.id, async (tx) => {
    const testRes = await tx.query<{
      id: string;
      title: string;
      description: string | null;
      category: string;
      source: string | null;
      exam_year: number | null;
      exam_shift: string | null;
      difficulty: string;
      status: string;
      is_dev_fixture: boolean;
      version_id: string;
      version_number: number;
      presentation_mode: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      marking_policy: MarkingPolicy;
      instructions: string | null;
      has_pdf: boolean;
    }>(
      `SELECT t.id, t.title, t.description, t.category, t.source, t.exam_year, t.exam_shift,
              t.difficulty, t.status, t.is_dev_fixture,
              tv.id AS version_id, tv.version_number, tv.presentation_mode,
              tv.duration_seconds, tv.maximum_marks, tv.total_questions,
              tv.marking_policy, tv.instructions,
              EXISTS (
                SELECT 1 FROM public.test_files tf
                WHERE tf.test_version_id = tv.id AND tf.file_type = 'question_paper'
              ) AS has_pdf
       FROM public.tests t
       JOIN public.test_versions tv ON tv.id = t.active_version_id
       WHERE t.id = $1
       LIMIT 1`,
      [testId]
    );
    const test = testRes.rows[0];
    if (!test) return null;

    const distRes = await tx.query<{
      subject_name: string;
      mcq_count: number;
      numerical_count: number;
    }>(
      `SELECT s.name AS subject_name,
              COUNT(*) FILTER (WHERE q.question_type = 'mcq')::int AS mcq_count,
              COUNT(*) FILTER (WHERE q.question_type = 'numerical')::int AS numerical_count
       FROM public.questions q
       JOIN public.subjects s ON s.id = q.subject_id
       WHERE q.test_version_id = $1
       GROUP BY s.name, s.display_order
       ORDER BY s.display_order ASC`,
      [test.version_id]
    );

    const historyRes = await tx.query<{
      id: string;
      attempt_number: number;
      attempt_type: AttemptType;
      exam_mode: string;
      status: string;
      submitted_at: string | null;
      total_score: string | number | null;
      maximum_marks: string | number;
      accuracy: string | number | null;
      correct_count: number | null;
      incorrect_count: number | null;
      unattempted_count: number | null;
      negative_marks_lost: string | number | null;
      elapsed_seconds: number | null;
      released_at: string | null;
    }>(
      `SELECT a.id,
              a.attempt_number,
              a.attempt_type,
              a.exam_mode,
              a.status,
              a.submitted_at,
              r.total_score,
              COALESCE(r.maximum_marks, a.maximum_marks) AS maximum_marks,
              r.accuracy,
              r.correct_count,
              r.incorrect_count,
              r.unattempted_count,
              r.negative_marks_lost,
              r.elapsed_seconds,
              r.released_at
       FROM public.attempts a
       LEFT JOIN public.results r ON r.attempt_id = a.id
       WHERE a.user_id = $1 AND a.test_version_id = $2
       ORDER BY a.attempt_number ASC`,
      [user.id, test.version_id]
    );

    return {
      test: {
        ...test,
        maximum_marks: Number(test.maximum_marks),
        marking_policy: {
          ...DEFAULT_JEE_MARKING_POLICY,
          ...(test.marking_policy ?? {}),
        },
      },
      distribution: distRes.rows,
      history: historyRes.rows.map((h) => ({
        ...h,
        total_score: h.total_score !== null ? Number(h.total_score) : null,
        maximum_marks: Number(h.maximum_marks),
        accuracy: h.accuracy !== null ? Number(h.accuracy) : null,
        negative_marks_lost:
          h.negative_marks_lost !== null ? Number(h.negative_marks_lost) : 0,
      })),
    };
  });

  if (!data) {
    notFound();
  }

  const releasedComparable = data.history
    .filter(
      (h) =>
        h.released_at &&
        h.total_score !== null &&
        h.submitted_at &&
        (h.attempt_type === "initial" || h.attempt_type === "reattempt_full")
    )
    .map((h) => ({
      id: h.id,
      attempt_number: h.attempt_number,
      attempt_type: h.attempt_type,
      total_score: h.total_score!,
      maximum_marks: h.maximum_marks,
      accuracy: h.accuracy ?? 0,
      negative_marks_lost: h.negative_marks_lost,
      unattempted_count: h.unattempted_count ?? 0,
      total_questions:
        (h.correct_count ?? 0) +
        (h.incorrect_count ?? 0) +
        (h.unattempted_count ?? 0),
      elapsed_seconds: h.elapsed_seconds ?? 0,
      submitted_at: h.submitted_at!,
    }));

  const improvement = calculateComparableImprovement(releasedComparable);

  return (
    <TestDetailInstructionsClient
      test={data.test}
      distribution={data.distribution}
      history={data.history}
      improvement={improvement}
    />
  );
}
