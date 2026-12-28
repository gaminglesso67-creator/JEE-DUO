import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import {
  createOrUpdateDraftExamination,
  type AdminQuestionUpsertInput,
} from "@/lib/services/admin-service";
import type { MarkingPolicy, PresentationMode, TestCategory } from "@/lib/types";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  if (!user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  const data = await withRlsTransaction(user.id, async (tx) => {
    const tests = await tx.query(
      `SELECT t.*,
              tv.id AS version_id,
              tv.version_number,
              tv.presentation_mode,
              tv.duration_seconds,
              tv.maximum_marks,
              tv.total_questions,
              tv.publication_status,
              tv.scoring_version,
              tv.published_at,
              (SELECT COUNT(*)::int FROM public.attempts a WHERE a.test_version_id = tv.id) AS attempt_count,
              (SELECT COUNT(*)::int FROM public.questions q WHERE q.test_version_id = tv.id AND q.verification_status <> 'verified') AS unverified_questions,
              (SELECT COUNT(*)::int FROM public.questions q LEFT JOIN public.answer_keys ak ON ak.question_id = q.id WHERE q.test_version_id = tv.id AND (ak.id IS NULL OR ak.verification_status <> 'verified')) AS unverified_keys
       FROM public.tests t
       LEFT JOIN public.test_versions tv ON tv.id = t.active_version_id
       ORDER BY t.updated_at DESC`
    );

    const subjects = await tx.query(
      `SELECT id, code, name, display_order FROM public.subjects ORDER BY display_order ASC`
    );
    const chapters = await tx.query(
      `SELECT id, subject_id, name, syllabus_unit, display_order FROM public.chapters ORDER BY display_order ASC`
    );

    return {
      tests: tests.rows,
      subjects: subjects.rows,
      chapters: chapters.rows,
    };
  });

  return NextResponse.json(data);
}

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }
  if (!user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  try {
    const body = (await request.json()) as {
      test_id?: string;
      title: string;
      description?: string;
      category: TestCategory;
      primary_subject_id?: string | null;
      primary_chapter_id?: string | null;
      topic?: string | null;
      source?: string | null;
      exam_year?: number | null;
      exam_shift?: string | null;
      difficulty?: "easy" | "moderate" | "hard" | "mixed";
      duration_seconds: number;
      maximum_marks: number;
      presentation_mode: PresentationMode;
      marking_policy?: MarkingPolicy;
      instructions?: string;
      available_from?: string | null;
      available_until?: string | null;
      questions?: AdminQuestionUpsertInput[];
    };

    if (!body.title || body.title.trim().length < 2) {
      return NextResponse.json(
        { error: "Examination title must be at least 2 characters." },
        { status: 400 }
      );
    }

    const saved = await createOrUpdateDraftExamination({
      adminUserId: user.id,
      testId: body.test_id,
      title: body.title,
      description: body.description,
      category: body.category ?? "full_mock",
      primarySubjectId: body.primary_subject_id,
      primaryChapterId: body.primary_chapter_id,
      topic: body.topic,
      source: body.source,
      examYear: body.exam_year,
      examShift: body.exam_shift,
      difficulty: body.difficulty,
      durationSeconds: Number(body.duration_seconds) || 10800,
      maximumMarks: Number(body.maximum_marks) || 300,
      presentationMode: body.presentation_mode ?? "structured",
      markingPolicy: body.marking_policy,
      instructions: body.instructions,
      availableFrom: body.available_from,
      availableUntil: body.available_until,
      questions: body.questions,
    });

    return NextResponse.json(saved, { status: body.test_id ? 200 : 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to save examination." },
      { status: 400 }
    );
  }
}
