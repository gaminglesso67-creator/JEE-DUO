import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { shouldSeedDevFixtures } from "@/lib/env";
import { reconcileExpiredAttemptsAndRooms } from "@/lib/services/exam-service";

let syllabusCache: {
  expiresAt: number;
  subjects: unknown[];
  chapters: unknown[];
} | null = null;
const SYLLABUS_TTL_MS = 10 * 60_000;

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  await reconcileExpiredAttemptsAndRooms();

  const payload = await withRlsTransaction(user.id, async (tx) => {
    const hideDevFixtures =
      process.env.NODE_ENV === "production" && !shouldSeedDevFixtures();

    let subjects: { rows: unknown[] };
    let chapters: { rows: unknown[] };
    if (syllabusCache && syllabusCache.expiresAt > Date.now()) {
      subjects = { rows: syllabusCache.subjects };
      chapters = { rows: syllabusCache.chapters };
    } else {
      const [sRes, cRes] = await Promise.all([
        tx.query(
          `SELECT id, code, name, display_order FROM public.subjects ORDER BY display_order ASC`
        ),
        tx.query(
          `SELECT id, subject_id, name, syllabus_unit, display_order
           FROM public.chapters
           ORDER BY display_order ASC`
        ),
      ]);
      subjects = sRes;
      chapters = cRes;
      syllabusCache = {
        expiresAt: Date.now() + SYLLABUS_TTL_MS,
        subjects: sRes.rows,
        chapters: cRes.rows,
      };
    }

    const testsRes = await tx.query<{
      id: string;
      title: string;
      description: string | null;
      category: string;
      primary_subject_id: string | null;
      primary_subject_name: string | null;
      primary_chapter_id: string | null;
      primary_chapter_name: string | null;
      topic: string | null;
      source: string | null;
      exam_year: number | null;
      exam_shift: string | null;
      difficulty: string;
      status: string;
      is_dev_fixture: boolean;
      created_at: string;
      version_id: string;
      version_number: number;
      presentation_mode: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      published_at: string | null;
      available_from: string | null;
    }>(
      `SELECT t.id,
              t.title,
              t.description,
              t.category,
              t.primary_subject_id,
              s.name AS primary_subject_name,
              t.primary_chapter_id,
              c.name AS primary_chapter_name,
              t.topic,
              t.source,
              t.exam_year,
              t.exam_shift,
              t.difficulty,
              t.status,
              t.is_dev_fixture,
              t.created_at,
              tv.id AS version_id,
              tv.version_number,
              tv.presentation_mode,
              tv.duration_seconds,
              tv.maximum_marks,
              tv.total_questions,
              tv.published_at,
              tv.available_from
       FROM public.tests t
       JOIN public.test_versions tv ON tv.id = t.active_version_id
       LEFT JOIN public.subjects s ON s.id = t.primary_subject_id
       LEFT JOIN public.chapters c ON c.id = t.primary_chapter_id
       WHERE t.status IN ('published', 'scheduled')
         AND ($1::boolean = false OR t.is_dev_fixture = false)
       ORDER BY COALESCE(tv.published_at, t.created_at) DESC`,
      [hideDevFixtures]
    );

    const profilesRes = await tx.query<{
      id: string;
      display_name: string;
      student_slug: string | null;
    }>(`SELECT id, display_name, student_slug FROM public.profiles WHERE is_active = true`);

    const attemptsSummaryRes = await tx.query<{
      test_id: string;
      user_id: string;
      attempt_id: string;
      attempt_number: number;
      attempt_type: string;
      status: string;
      total_score: string | number | null;
      released_at: string | null;
      submitted_at: string | null;
    }>(
      `SELECT tv.test_id,
              a.user_id,
              a.id AS attempt_id,
              a.attempt_number,
              a.attempt_type,
              a.status,
              r.total_score,
              r.released_at,
              a.submitted_at
       FROM public.attempts a
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       LEFT JOIN public.results r ON r.attempt_id = a.id
       ORDER BY a.attempt_number ASC`
    );

    const activeRoomsRes = await tx.query<{
      id: string;
      room_code: string;
      test_id: string;
      status: string;
    }>(
      `SELECT er.id, er.room_code, tv.test_id, er.status
       FROM public.exam_rooms er
       JOIN public.test_versions tv ON tv.id = er.test_version_id
       WHERE er.status IN ('waiting', 'ready')`
    );

    const tests = testsRes.rows.map((t) => {
      const tAttempts = attemptsSummaryRes.rows.filter(
        (a) => a.test_id === t.id
      );
      const myAttempts = tAttempts.filter((a) => a.user_id === user.id);
      const myReleasedComparable = myAttempts.filter(
        (a) =>
          a.released_at &&
          a.total_score !== null &&
          (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
      );
      const myLatest =
        myReleasedComparable.length > 0
          ? Number(myReleasedComparable[myReleasedComparable.length - 1].total_score)
          : null;
      const myBest =
        myReleasedComparable.length > 0
          ? Math.max(...myReleasedComparable.map((a) => Number(a.total_score)))
          : null;
      const myInProgress = myAttempts.find((a) => a.status === "in_progress");
      const latestReleasedId =
        myAttempts.filter((a) => a.released_at).slice(-1)[0]?.attempt_id ?? null;

      const completionByStudent = profilesRes.rows.map((prof) => {
        const done = tAttempts.some(
          (a) => a.user_id === prof.id && Boolean(a.released_at)
        );
        return {
          user_id: prof.id,
          display_name: prof.display_name,
          student_slug: prof.student_slug,
          completed: done,
        };
      });

      const openRoom = activeRoomsRes.rows.find((r) => r.test_id === t.id) ?? null;

      return {
        ...t,
        maximum_marks: Number(t.maximum_marks),
        my_attempt_count: myAttempts.filter((a) => a.status !== "in_progress").length,
        my_latest_score: myLatest,
        my_best_score: myBest,
        my_active_attempt_id: myInProgress?.attempt_id ?? null,
        my_latest_released_attempt_id: latestReleasedId,
        completion_by_student: completionByStudent,
        open_room: openRoom,
      };
    });

    return {
      tests,
      subjects: subjects.rows,
      chapters: chapters.rows,
    };
  });

  return NextResponse.json(payload);
}
