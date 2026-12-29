import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction, withServiceTransaction } from "@/lib/db/postgres";
import { invalidateAnalyticsCache } from "@/lib/services/analytics-service";
import {
  applyPublishedAnswerKeyCorrection,
  createRevisedExaminationVersion,
  publishExaminationVersion,
  validateTestVersionForPublish,
} from "@/lib/services/admin-service";
import {
  createPrivateSignedUrl,
  type PrivateBucketName,
} from "@/lib/storage/private-storage";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ testId: string }> }
) {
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

  const { testId } = await context.params;
  const requestedVersionId = request.nextUrl.searchParams.get("versionId");

  const payload = await withRlsTransaction(user.id, async (tx) => {
    const testRes = await tx.query<{
      id: string;
      title: string;
      description: string | null;
      category: string;
      primary_subject_id: string | null;
      primary_chapter_id: string | null;
      topic: string | null;
      source: string | null;
      exam_year: number | null;
      exam_shift: string | null;
      difficulty: string;
      status: string;
      active_version_id: string | null;
    }>(`SELECT * FROM public.tests WHERE id = $1 LIMIT 1`, [testId]);
    const test = testRes.rows[0];
    if (!test) return null;

    const versionsRes = await tx.query<{
      id: string;
      version_number: number;
      presentation_mode: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      marking_policy: Record<string, unknown>;
      instructions: string | null;
      available_from: string | null;
      available_until: string | null;
      publication_status: string;
      scoring_version: number;
      published_at: string | null;
    }>(
      `SELECT * FROM public.test_versions WHERE test_id = $1 ORDER BY version_number DESC`,
      [testId]
    );

    const activeVersion =
      versionsRes.rows.find((v) => v.id === (requestedVersionId || test.active_version_id)) ??
      versionsRes.rows[0];
    if (!activeVersion) return null;

    const filesRes = await tx.query<{
      id: string;
      file_type: string;
      original_filename: string;
      mime_type: string;
      file_size_bytes: string | number;
      bucket_name: string;
      storage_path: string;
      page_count: number | null;
    }>(
      `SELECT * FROM public.test_files WHERE test_version_id = $1 ORDER BY created_at DESC`,
      [activeVersion.id]
    );

    const filesWithUrls = await Promise.all(
      filesRes.rows.map(async (f) => ({
        ...f,
        signed_url: await createPrivateSignedUrl({
          bucket: f.bucket_name as PrivateBucketName,
          objectPath: f.storage_path,
          userId: user.id,
          expiresInSeconds: 1800,
        }),
      }))
    );

    const questionsRes = await tx.query<{
      id: string;
      question_number: number;
      external_question_id: string | null;
      subject_id: string;
      chapter_id: string | null;
      chapter_tag_verified: boolean;
      section: "A" | "B";
      subtopic: string | null;
      concept: string | null;
      source_year: number | null;
      source_shift: string | null;
      question_type: "mcq" | "numerical";
      question_text: string;
      difficulty: "easy" | "moderate" | "hard";
      positive_marks: string | number | null;
      negative_marks: string | number | null;
      image_path: string | null;
      pdf_page: number | null;
      pdf_bounding_box: Record<string, number> | null;
      verification_status: "pending" | "uncertain" | "verified";
      accepted_answers: string[] | null;
      evaluation_type: string | null;
      tolerance: string | number | null;
      rounding_rule: string | null;
      dropped_status: string | null;
      extracted_raw_answer: string | null;
      ak_verification: string | null;
      warning_notes: string | null;
      solution_text: string | null;
      source_reference: string | null;
    }>(
      `SELECT q.*,
              ak.accepted_answers,
              ak.evaluation_type,
              ak.tolerance,
              ak.rounding_rule,
              ak.dropped_status,
              ak.extracted_raw_answer,
              ak.verification_status AS ak_verification,
              ak.warning_notes,
              sol.solution_text,
              sol.source_reference
       FROM public.questions q
       LEFT JOIN public.answer_keys ak ON ak.question_id = q.id
       LEFT JOIN public.solutions sol ON sol.question_id = q.id
       WHERE q.test_version_id = $1
       ORDER BY q.question_number ASC`,
      [activeVersion.id]
    );

    const qIds = questionsRes.rows.map((q) => q.id);
    const optsRes =
      qIds.length > 0
        ? await tx.query<{
            question_id: string;
            option_label: "A" | "B" | "C" | "D";
            option_text: string;
            image_path: string | null;
          }>(
            `SELECT question_id, option_label, option_text, image_path
             FROM public.question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY display_order ASC, option_label ASC`,
            [qIds]
          )
        : { rows: [] };

    const optsByQ = new Map<string, typeof optsRes.rows>();
    for (const o of optsRes.rows) {
      const list = optsByQ.get(o.question_id) ?? [];
      list.push(o);
      optsByQ.set(o.question_id, list);
    }

    const subjects = await tx.query(
      `SELECT id, code, name, display_order FROM public.subjects ORDER BY display_order ASC`
    );
    const chapters = await tx.query(
      `SELECT id, subject_id, name, syllabus_unit FROM public.chapters ORDER BY display_order ASC`
    );

    return {
      test,
      version: {
        ...activeVersion,
        maximum_marks: Number(activeVersion.maximum_marks),
      },
      all_versions: versionsRes.rows,
      files: filesWithUrls,
      questions: questionsRes.rows.map((q) => ({
        ...q,
        options: optsByQ.get(q.id) ?? [],
      })),
      subjects: subjects.rows,
      chapters: chapters.rows,
    };
  });

  if (!payload) {
    return NextResponse.json({ error: "Examination not found." }, { status: 404 });
  }

  const validation = await validateTestVersionForPublish(
    user.id,
    payload.version.id
  );

  return NextResponse.json({ ...payload, validation });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ testId: string }> }
) {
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

  const { testId } = await context.params;
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid action payload." }, { status: 400 });
  }

  try {
    const action = String(body.action ?? "");

    if (action === "publish") {
      const res = await publishExaminationVersion({
        adminUserId: user.id,
        testId,
        versionId: String(body.version_id),
        scheduleAt: body.schedule_at ? String(body.schedule_at) : null,
      });
      return NextResponse.json(res);
    }

    if (action === "archive") {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.tests SET status = 'archived', archived_at = now() WHERE id = $1`,
          [testId]
        );
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "unarchive") {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.tests SET status = 'published', archived_at = NULL WHERE id = $1`,
          [testId]
        );
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "create_revised_version") {
      const created = await createRevisedExaminationVersion({
        adminUserId: user.id,
        testId,
        revisionNotes: body.revision_notes ? String(body.revision_notes) : undefined,
      });
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.tests SET active_version_id = $1 WHERE id = $2`,
          [created.newVersionId, testId]
        );
      });
      return NextResponse.json(created, { status: 201 });
    }

    if (action === "duplicate") {
      const dupId = await withRlsTransaction(user.id, async (tx) => {
        const orig = await tx.query<{
          title: string;
          description: string | null;
          category: string;
          primary_subject_id: string | null;
          primary_chapter_id: string | null;
          source: string | null;
          exam_year: number | null;
          exam_shift: string | null;
          difficulty: string;
          active_version_id: string;
        }>(`SELECT * FROM public.tests WHERE id = $1`, [testId]);
        const t = orig.rows[0];
        if (!t) throw new Error("Source test not found.");

        const insT = await tx.query<{ id: string }>(
          `INSERT INTO public.tests (
             title, description, category, primary_subject_id, primary_chapter_id,
             source, exam_year, exam_shift, difficulty, status, created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10)
           RETURNING id`,
          [
            `${t.title} (Copy)`,
            t.description,
            t.category,
            t.primary_subject_id,
            t.primary_chapter_id,
            t.source,
            t.exam_year,
            t.exam_shift,
            t.difficulty,
            user.id,
          ]
        );
        const newTestId = insT.rows[0].id;

        const insV = await tx.query<{ id: string }>(
          `INSERT INTO public.test_versions (
             test_id, version_number, presentation_mode, duration_seconds, maximum_marks,
             total_questions, marking_policy, instructions, publication_status
           )
           SELECT $1, 1, presentation_mode, duration_seconds, maximum_marks,
                  total_questions, marking_policy, instructions, 'draft'
           FROM public.test_versions
           WHERE id = $2
           RETURNING id`,
          [newTestId, t.active_version_id]
        );
        const newVerId = insV.rows[0].id;

        await tx.query(
          `UPDATE public.tests SET active_version_id = $1 WHERE id = $2`,
          [newVerId, newTestId]
        );

        return newTestId;
      });
      return NextResponse.json({ duplicatedTestId: dupId }, { status: 201 });
    }

    if (action === "correct_published_answer_key") {
      if (!body.reason || String(body.reason).trim().length < 4) {
        return NextResponse.json(
          { error: "Provide an audit reason for the answer-key correction." },
          { status: 400 }
        );
      }
      const res = await applyPublishedAnswerKeyCorrection({
        adminUserId: user.id,
        testVersionId: String(body.version_id),
        reason: String(body.reason).trim(),
        updates: Array.isArray(body.updates) ? body.updates : [],
      });
      return NextResponse.json(res);
    }

    return NextResponse.json({ error: "Unsupported admin action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Admin action failed." },
      { status: 400 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ testId: string }> }
) {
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

  const { testId } = await context.params;

  const deleted = await withServiceTransaction(async (tx) => {
    // Clear circular active_version_id FK and remove dependent attempts/rooms before deleting the test
    await tx.query(
      `UPDATE public.tests SET active_version_id = NULL WHERE id = $1`,
      [testId]
    );
    await tx.query(
      `DELETE FROM public.attempts
       WHERE test_version_id IN (SELECT id FROM public.test_versions WHERE test_id = $1)`,
      [testId]
    );
    await tx.query(
      `DELETE FROM public.exam_rooms
       WHERE test_version_id IN (SELECT id FROM public.test_versions WHERE test_id = $1)`,
      [testId]
    );
    const res = await tx.query<{ id: string }>(
      `DELETE FROM public.tests WHERE id = $1 RETURNING id`,
      [testId]
    );
    return res.rows[0] ?? null;
  });

  if (!deleted) {
    return NextResponse.json({ error: "Examination not found." }, { status: 404 });
  }

  invalidateAnalyticsCache();
  return NextResponse.json({ deleted: true, testId: deleted.id });
}
