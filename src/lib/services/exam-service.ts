import crypto from "node:crypto";
import {
  withRlsTransaction,
  withServiceTransaction,
  type SqlClient,
} from "@/lib/db/postgres";
import {
  canReleaseSharedRoomResults,
  estimateReferencePercentile,
  isResponseAttempted,
  scoreAttempt,
  type RawTimeInterval,
  type ScorableAnswerKey,
  type ScorableQuestion,
  type ScorableResponse,
} from "@/lib/engine/scoring";
import { createPrivateSignedUrl, type PrivateBucketName } from "@/lib/storage/private-storage";
import { publishRealtimeEvent } from "@/lib/realtime/bus";
import { dispatchNotification } from "@/lib/services/notifications";
import { computeAttemptPercentileSnapshot } from "@/lib/services/percentile-service";
import {
  DEFAULT_JEE_MARKING_POLICY,
  type AttemptStatus,
  type AttemptType,
  type DifficultyLevel,
  type ExamMode,
  type ExamQuestionClient,
  type MarkingPolicy,
  type PercentileReferenceDataset,
  type QuestionType,
  type ResponseStatus,
  type SanitizedPartnerProgress,
  type StudentSlug,
  type SubjectCode,
} from "@/lib/types";

/* ============================================================================
   1. Lazy Server-Authoritative Expiration & Shared Room Reconciliation
   ============================================================================ */

let lastReconcileAtMs = 0;
const RECONCILE_COOLDOWN_MS = 30_000;

export async function reconcileExpiredAttemptsAndRooms(force = false): Promise<void> {
  const now = Date.now();
  if (
    !force &&
    process.env.NODE_ENV !== "test" &&
    now - lastReconcileAtMs < RECONCILE_COOLDOWN_MS
  ) {
    return;
  }
  lastReconcileAtMs = now;

  const expiredIds = await withServiceTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `SELECT id
       FROM public.attempts
       WHERE status = 'in_progress'
         AND expires_at <= now()
       ORDER BY expires_at ASC
       LIMIT 25`
    );
    return res.rows.map((r) => r.id);
  });

  for (const attemptId of expiredIds) {
    await finalizeAndScoreAttempt({
      attemptId,
      trigger: "expired_auto",
    });
  }

  // Also check any shared rooms whose deadline passed where one participant never even had an active submission finalized
  const expiredRooms = await withServiceTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `SELECT id
       FROM public.exam_rooms
       WHERE status IN ('in_progress', 'awaiting_partner_submission')
         AND expires_at IS NOT NULL
         AND expires_at <= now()
         AND result_released_at IS NULL`
    );
    return res.rows.map((r) => r.id);
  });

  for (const roomId of expiredRooms) {
    await withServiceTransaction(async (tx) => {
      await releaseSharedRoomIfEligible(tx, roomId);
    });
  }
}

async function releaseSharedRoomIfEligible(
  tx: SqlClient,
  roomId: string
): Promise<boolean> {
  const roomRes = await tx.query<{
    id: string;
    test_version_id: string;
    status: string;
    expires_at: string | null;
    result_released_at: string | null;
  }>(
    `SELECT id, test_version_id, status, expires_at, result_released_at
     FROM public.exam_rooms
     WHERE id = $1
     FOR UPDATE`,
    [roomId]
  );
  const room = roomRes.rows[0];
  if (!room) return false;
  if (room.result_released_at) return true;

  const partsRes = await tx.query<{
    user_id: string;
    attempt_id: string | null;
    submission_status: "not_started" | "in_progress" | "submitted" | "auto_submitted";
  }>(
    `SELECT user_id, attempt_id, submission_status
     FROM public.room_participants
     WHERE room_id = $1`,
    [roomId]
  );

  const canRelease = canReleaseSharedRoomResults(
    partsRes.rows,
    room.expires_at
  );

  if (!canRelease) {
    const anySubmitted = partsRes.rows.some(
      (p) =>
        p.submission_status === "submitted" ||
        p.submission_status === "auto_submitted"
    );
    if (anySubmitted && room.status === "in_progress") {
      await tx.query(
        `UPDATE public.exam_rooms SET status = 'awaiting_partner_submission' WHERE id = $1`,
        [roomId]
      );
    }
    return false;
  }

  await tx.query(
    `UPDATE public.exam_rooms
     SET status = 'completed',
         result_released_at = COALESCE(result_released_at, now())
     WHERE id = $1`,
    [roomId]
  );

  const attemptIds = partsRes.rows
    .map((p) => p.attempt_id)
    .filter((id): id is string => Boolean(id));

  if (attemptIds.length > 0) {
    await tx.query(
      `UPDATE public.results
       SET released_at = COALESCE(released_at, now())
       WHERE attempt_id = ANY($1::uuid[])`,
      [attemptIds]
    );
  }

  // Also release any independent attempt results of the same test_version_id that were held back during the shared room
  for (const part of partsRes.rows) {
    await tx.query(
      `UPDATE public.results r
       SET released_at = COALESCE(r.released_at, now())
       FROM public.attempts a
       WHERE r.attempt_id = a.id
         AND a.user_id = $1
         AND a.test_version_id = $2
         AND a.exam_mode = 'independent'
         AND a.status <> 'in_progress'
         AND r.released_at IS NULL`,
      [part.user_id, room.test_version_id]
    );

    if (part.attempt_id) {
      await dispatchNotification(
        {
          userId: part.user_id,
          type: "results_released",
          title: "Shared Examination Results Released",
          message:
            "Both attempts are now finalised. View your detailed scorecard and head-to-head comparison.",
          targetUrl: `/results/${part.attempt_id}`,
          dedupeKey: `room-released:${roomId}:${part.user_id}`,
        },
        tx
      );
    }
  }

  publishRealtimeEvent(`room:${roomId}`, "results_released", {
    roomId,
    status: "completed",
  });

  return true;
}

/* ============================================================================
   2. Independent & Reattempt Creation
   ============================================================================ */

export async function createIndependentOrPracticeAttempt(params: {
  userId: string;
  testId?: string;
  testVersionId?: string;
  presentationMode?: "structured" | "original_pdf";
  attemptType?: AttemptType;
  parentAttemptId?: string;
  customQuestionIds?: string[];
  customDurationSeconds?: number;
}): Promise<{ attemptId: string }> {
  await reconcileExpiredAttemptsAndRooms();

  return withServiceTransaction(async (tx) => {
    let versionRow: {
      id: string;
      test_id: string;
      presentation_mode: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      marking_policy: MarkingPolicy;
      publication_status: string;
    } | undefined;

    if (params.testVersionId) {
      const res = await tx.query<NonNullable<typeof versionRow>>(
        `SELECT id, test_id, presentation_mode, duration_seconds, maximum_marks,
                total_questions, marking_policy, publication_status
         FROM public.test_versions
         WHERE id = $1
         LIMIT 1`,
        [params.testVersionId]
      );
      versionRow = res.rows[0];
    } else if (params.testId) {
      const res = await tx.query<NonNullable<typeof versionRow>>(
        `SELECT tv.id, tv.test_id, tv.presentation_mode, tv.duration_seconds, tv.maximum_marks,
                tv.total_questions, tv.marking_policy, tv.publication_status
         FROM public.tests t
         JOIN public.test_versions tv ON tv.id = t.active_version_id
         WHERE t.id = $1
         LIMIT 1`,
        [params.testId]
      );
      versionRow = res.rows[0];
    }

    if (!versionRow) {
      throw new Error("Examination version not found.");
    }

    if (
      versionRow.publication_status !== "published" &&
      versionRow.publication_status !== "superseded"
    ) {
      throw new Error("This examination has not been published yet.");
    }

    let questionIds: string[] = [];
    const requestedType: AttemptType = params.attemptType ?? "initial";

    if (params.customQuestionIds && params.customQuestionIds.length > 0) {
      const qRes = await tx.query<{ id: string }>(
        `SELECT id FROM public.questions
         WHERE test_version_id = $1 AND id = ANY($2::uuid[])
         ORDER BY question_number ASC`,
        [versionRow.id, params.customQuestionIds]
      );
      questionIds = qRes.rows.map((r) => r.id);
    } else if (
      params.parentAttemptId &&
      (requestedType === "reattempt_incorrect" ||
        requestedType === "reattempt_unattempted" ||
        requestedType === "reattempt_combined")
    ) {
      // Verify parent attempt belongs to user and is finalised
      const parentCheck = await tx.query<{ user_id: string }>(
        `SELECT user_id FROM public.attempts WHERE id = $1`,
        [params.parentAttemptId]
      );
      if (parentCheck.rows[0]?.user_id !== params.userId) {
        throw new Error("Parent attempt does not belong to current user.");
      }

      const filterCorrectness =
        requestedType === "reattempt_incorrect"
          ? ["incorrect"]
          : requestedType === "reattempt_unattempted"
          ? ["unattempted"]
          : ["incorrect", "unattempted"];

      const subsetRes = await tx.query<{ question_id: string }>(
        `SELECT qr.question_id
         FROM public.results r
         JOIN public.question_results qr ON qr.result_id = r.id
         JOIN public.questions q ON q.id = qr.question_id
         WHERE r.attempt_id = $1
           AND qr.correctness = ANY($2::text[])
         ORDER BY q.question_number ASC`,
        [params.parentAttemptId, filterCorrectness]
      );
      questionIds = subsetRes.rows.map((r) => r.question_id);

      if (questionIds.length === 0) {
        throw new Error(
          `No ${filterCorrectness.join(" or ")} questions found in the selected attempt.`
        );
      }
    } else {
      const qRes = await tx.query<{ id: string }>(
        `SELECT id FROM public.questions
         WHERE test_version_id = $1
         ORDER BY question_number ASC`,
        [versionRow.id]
      );
      questionIds = qRes.rows.map((r) => r.id);
    }

    if (questionIds.length === 0) {
      throw new Error("Cannot start an examination with zero questions.");
    }

    const prevCountRes = await tx.query<{ max_num: number }>(
      `SELECT COALESCE(MAX(attempt_number), 0)::int AS max_num
       FROM public.attempts
       WHERE user_id = $1 AND test_version_id = $2`,
      [params.userId, versionRow.id]
    );
    const nextAttemptNum = (prevCountRes.rows[0]?.max_num ?? 0) + 1;

    const effectiveType: AttemptType =
      requestedType === "initial" && nextAttemptNum > 1
        ? "reattempt_full"
        : requestedType;

    const isSubset =
      effectiveType === "reattempt_incorrect" ||
      effectiveType === "reattempt_unattempted" ||
      effectiveType === "reattempt_combined" ||
      effectiveType === "revision_practice";

    const scaledDuration = params.customDurationSeconds
      ? Math.max(10, params.customDurationSeconds)
      : isSubset && versionRow.total_questions > 0
      ? Math.max(
          120,
          Math.ceil(
            (versionRow.duration_seconds * questionIds.length) /
              versionRow.total_questions
          )
        )
      : versionRow.duration_seconds;

    const policy: MarkingPolicy = {
      ...DEFAULT_JEE_MARKING_POLICY,
      ...(versionRow.marking_policy ?? {}),
    };

    const maxMarks = isSubset
      ? questionIds.length * policy.mcq.correct
      : Number(versionRow.maximum_marks);

    const chosenMode: "structured" | "original_pdf" =
      versionRow.presentation_mode === "original_pdf"
        ? "original_pdf"
        : params.presentationMode === "original_pdf"
        ? "original_pdf"
        : "structured";

    const ins = await tx.query<{ id: string }>(
      `INSERT INTO public.attempts (
         user_id, test_version_id, parent_attempt_id, attempt_number, attempt_type,
         exam_mode, presentation_mode, status, current_question_id,
         allowed_duration_seconds, start_at, expires_at, maximum_marks, scoring_policy_snapshot
       ) VALUES (
         $1, $2, $3, $4, $5,
         'independent', $6, 'in_progress', $7,
         $8::int, now(), now() + make_interval(secs => ($8::int)::double precision), $9, $10::jsonb
       )
       RETURNING id`,
      [
        params.userId,
        versionRow.id,
        params.parentAttemptId ?? null,
        nextAttemptNum,
        effectiveType,
        chosenMode,
        questionIds[0],
        scaledDuration,
        maxMarks,
        JSON.stringify(policy),
      ]
    );
    const attemptId = ins.rows[0].id;

    for (let i = 0; i < questionIds.length; i++) {
      await tx.query(
        `INSERT INTO public.attempt_questions (attempt_id, question_id, display_order)
         VALUES ($1, $2, $3)`,
        [attemptId, questionIds[i], i + 1]
      );
    }

    return { attemptId };
  });
}

/* ============================================================================
   3. Client-Safe Examination Session Loader (Zero Answer Key Leakage!)
   ============================================================================ */

export async function getActiveExamSession(params: {
  userId: string;
  attemptId: string;
}) {
  await reconcileExpiredAttemptsAndRooms();

  return withRlsTransaction(params.userId, async (tx) => {
    const attRes = await tx.query<{
      id: string;
      user_id: string;
      test_version_id: string;
      room_id: string | null;
      attempt_number: number;
      attempt_type: AttemptType;
      exam_mode: ExamMode;
      presentation_mode: "structured" | "original_pdf";
      status: AttemptStatus;
      current_question_id: string | null;
      allowed_duration_seconds: number;
      start_at: string;
      expires_at: string;
      submitted_at: string | null;
      maximum_marks: string | number;
      scoring_policy_snapshot: MarkingPolicy;
      server_now: string;
      test_title: string;
      test_category: string;
      version_number: number;
      version_presentation_mode: string;
    }>(
      `SELECT a.*,
              now() AS server_now,
              t.title AS test_title,
              t.category AS test_category,
              tv.version_number,
              tv.presentation_mode AS version_presentation_mode
       FROM public.attempts a
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE a.id = $1 AND a.user_id = $2
       LIMIT 1`,
      [params.attemptId, params.userId]
    );

    const attempt = attRes.rows[0];
    if (!attempt) {
      throw new Error("NOT_FOUND: Examination attempt not found or access denied.");
    }

    // Explicitly query ONLY questions & question_options — NEVER answer_keys or solutions!
    const qRes = await tx.query<{
      id: string;
      test_version_id: string;
      question_number: number;
      display_order: number;
      subject_id: string;
      subject_code: SubjectCode;
      subject_name: string;
      chapter_id: string | null;
      chapter_name: string | null;
      chapter_tag_verified: boolean;
      section: "A" | "B";
      question_type: QuestionType;
      question_text: string;
      difficulty: DifficultyLevel;
      positive_marks: string | number | null;
      negative_marks: string | number | null;
      image_path: string | null;
      pdf_page: number | null;
      pdf_bounding_box: {
        x: number;
        y: number;
        width: number;
        height: number;
      } | null;
    }>(
      `SELECT q.id,
              q.test_version_id,
              q.question_number,
              aq.display_order,
              q.subject_id,
              s.code AS subject_code,
              s.name AS subject_name,
              q.chapter_id,
              c.name AS chapter_name,
              q.chapter_tag_verified,
              q.section,
              q.question_type,
              q.question_text,
              q.difficulty,
              q.positive_marks,
              q.negative_marks,
              q.image_path,
              q.pdf_page,
              q.pdf_bounding_box
       FROM public.attempt_questions aq
       JOIN public.questions q ON q.id = aq.question_id
       JOIN public.subjects s ON s.id = q.subject_id
       LEFT JOIN public.chapters c ON c.id = q.chapter_id
       WHERE aq.attempt_id = $1
       ORDER BY aq.display_order ASC`,
      [attempt.id]
    );

    const questionIds = qRes.rows.map((q) => q.id);
    const optRes =
      questionIds.length > 0
        ? await tx.query<{
            id: string;
            question_id: string;
            option_label: "A" | "B" | "C" | "D";
            option_text: string;
            image_path: string | null;
          }>(
            `SELECT id, question_id, option_label, option_text, image_path
             FROM public.question_options
             WHERE question_id = ANY($1::uuid[])
             ORDER BY display_order ASC, option_label ASC`,
            [questionIds]
          )
        : { rows: [] };

    const optsByQ = new Map<string, typeof optRes.rows>();
    for (const o of optRes.rows) {
      const list = optsByQ.get(o.question_id) ?? [];
      list.push(o);
      optsByQ.set(o.question_id, list);
    }

    const policy = attempt.scoring_policy_snapshot ?? DEFAULT_JEE_MARKING_POLICY;

    const questions: ExamQuestionClient[] = await Promise.all(
      qRes.rows.map(async (q) => {
        const rule = q.question_type === "mcq" ? policy.mcq : policy.numerical;
        const imageUrl = q.image_path
          ? await createPrivateSignedUrl({
              bucket: "question-assets",
              objectPath: q.image_path,
              userId: params.userId,
              expiresInSeconds: 3600,
            })
          : null;

        const rawOptions = optsByQ.get(q.id) ?? [];
        const options = await Promise.all(
          rawOptions.map(async (opt) => ({
            ...opt,
            image_path: opt.image_path
              ? await createPrivateSignedUrl({
                  bucket: "question-assets",
                  objectPath: opt.image_path,
                  userId: params.userId,
                  expiresInSeconds: 3600,
                })
              : null,
          }))
        );

        return {
          id: q.id,
          test_version_id: q.test_version_id,
          question_number: q.question_number,
          display_order: q.display_order,
          subject_id: q.subject_id,
          subject_code: q.subject_code,
          subject_name: q.subject_name,
          chapter_id: q.chapter_id,
          chapter_name: q.chapter_name,
          chapter_tag_verified: q.chapter_tag_verified,
          section: q.section,
          question_type: q.question_type,
          question_text: q.question_text,
          difficulty: q.difficulty,
          positive_marks:
            q.positive_marks !== null ? Number(q.positive_marks) : rule.correct,
          negative_marks:
            q.negative_marks !== null
              ? Math.abs(Number(q.negative_marks))
              : Math.abs(rule.incorrect),
          image_url: imageUrl,
          pdf_page: q.pdf_page,
          pdf_bounding_box: q.pdf_bounding_box,
          options,
        };
      })
    );

    const respRes = await tx.query<{
      question_id: string;
      selected_answer: string | null;
      response_status: ResponseStatus;
      revision_number: number;
      last_saved_at: string;
    }>(
      `SELECT question_id, selected_answer, response_status, revision_number, last_saved_at
       FROM public.responses
       WHERE attempt_id = $1`,
      [attempt.id]
    );

    const paperRes = await tx.query<{
      bucket_name: string;
      storage_path: string;
      page_count: number | null;
    }>(
      `SELECT bucket_name, storage_path, page_count
       FROM public.test_files
       WHERE test_version_id = $1 AND file_type = 'question_paper'
       ORDER BY created_at DESC
       LIMIT 1`,
      [attempt.test_version_id]
    );

    const paperFile = paperRes.rows[0];
    const pdfSignedUrl = paperFile
      ? await createPrivateSignedUrl({
          bucket: paperFile.bucket_name as PrivateBucketName,
          objectPath: paperFile.storage_path,
          userId: params.userId,
          expiresInSeconds: 3600,
        })
      : null;

    let partnerProgress: SanitizedPartnerProgress | null = null;
    if (attempt.room_id) {
      const partRes = await tx.query<{
        user_id: string;
        display_name: string;
        student_slug: StudentSlug | null;
        avatar_url: string | null;
        is_online: boolean;
        last_heartbeat_at: string;
        attempted_count: number;
        total_questions: number;
        submission_status:
          | "not_started"
          | "in_progress"
          | "submitted"
          | "auto_submitted";
      }>(
        `SELECT rp.user_id,
                p.display_name,
                p.student_slug,
                p.avatar_url,
                rp.is_online,
                rp.last_heartbeat_at,
                rp.attempted_count,
                rp.total_questions,
                rp.submission_status
         FROM public.room_participants rp
         JOIN public.profiles p ON p.id = rp.user_id
         WHERE rp.room_id = $1 AND rp.user_id <> $2
         LIMIT 1`,
        [attempt.room_id, params.userId]
      );
      const pRow = partRes.rows[0];
      if (pRow) {
        const recentHeartbeat =
          Date.now() - new Date(pRow.last_heartbeat_at).getTime() < 45_000;
        const pct =
          pRow.total_questions > 0
            ? Math.round((pRow.attempted_count / pRow.total_questions) * 100)
            : 0;
        partnerProgress = {
          user_id: pRow.user_id,
          display_name: pRow.display_name,
          student_slug: pRow.student_slug,
          avatar_url: pRow.avatar_url,
          is_online: pRow.is_online && recentHeartbeat,
          attempted_count: pRow.attempted_count,
          total_questions: pRow.total_questions,
          progress_percentage: pct,
          submission_status: pRow.submission_status,
        };
      }
    }

    const serverNowMs = new Date(attempt.server_now).getTime();
    const expiresMs = new Date(attempt.expires_at).getTime();
    const remainingSeconds = Math.max(
      0,
      Math.floor((expiresMs - serverNowMs) / 1000)
    );

    return {
      attempt: {
        id: attempt.id,
        test_version_id: attempt.test_version_id,
        room_id: attempt.room_id,
        attempt_number: attempt.attempt_number,
        attempt_type: attempt.attempt_type,
        exam_mode: attempt.exam_mode,
        presentation_mode: attempt.presentation_mode,
        can_switch_pdf_mode: Boolean(pdfSignedUrl),
        status: attempt.status,
        current_question_id:
          attempt.current_question_id ?? questions[0]?.id ?? null,
        allowed_duration_seconds: attempt.allowed_duration_seconds,
        start_at: attempt.start_at,
        expires_at: attempt.expires_at,
        submitted_at: attempt.submitted_at,
        server_now: attempt.server_now,
        remaining_seconds: remainingSeconds,
        maximum_marks: Number(attempt.maximum_marks),
        test_title: attempt.test_title,
        test_category: attempt.test_category,
        version_number: attempt.version_number,
      },
      pdf_signed_url: pdfSignedUrl,
      pdf_page_count: paperFile?.page_count ?? null,
      questions,
      responses: respRes.rows,
      partner_progress: partnerProgress,
    };
  });
}

/* ============================================================================
   4. Revision-Guarded Response Persistence & Live Sanitized Partner Broadcast
   ============================================================================ */

export async function saveResponsesBatch(params: {
  userId: string;
  attemptId: string;
  currentQuestionId?: string;
  responses: Array<{
    question_id: string;
    selected_answer: string | null;
    response_status: ResponseStatus;
    revision_number: number;
    client_updated_at?: string;
  }>;
}) {
  const outcome = await withRlsTransaction(params.userId, async (tx) => {
    const attRes = await tx.query<{
      id: string;
      user_id: string;
      room_id: string | null;
      status: AttemptStatus;
      expires_at: string;
      server_now: string;
    }>(
      `SELECT id, user_id, room_id, status, expires_at, now() AS server_now
       FROM public.attempts
       WHERE id = $1
       FOR UPDATE`,
      [params.attemptId]
    );
    const attempt = attRes.rows[0];
    if (!attempt) {
      throw new Error("FORBIDDEN: Attempt not found or access denied.");
    }
    if (attempt.status !== "in_progress") {
      throw new Error("LOCKED: Examination attempt has already been finalised.");
    }
    if (new Date(attempt.server_now) > new Date(attempt.expires_at)) {
      throw new Error("EXPIRED: Server deadline passed; response changes rejected.");
    }

    const saved: Array<{ question_id: string; revision_number: number; applied: boolean }> = [];

    for (const item of params.responses) {
      const existing = await tx.query<{ revision_number: number }>(
        `SELECT revision_number
         FROM public.responses
         WHERE attempt_id = $1 AND question_id = $2`,
        [params.attemptId, item.question_id]
      );

      if (
        existing.rows[0] &&
        item.revision_number < existing.rows[0].revision_number
      ) {
        saved.push({
          question_id: item.question_id,
          revision_number: existing.rows[0].revision_number,
          applied: false,
        });
        continue;
      }

      await tx.query(
        `INSERT INTO public.responses (
           attempt_id, question_id, selected_answer, response_status,
           client_updated_at, revision_number
         ) VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()), $6)
         ON CONFLICT (attempt_id, question_id) DO UPDATE
         SET selected_answer = EXCLUDED.selected_answer,
             response_status = EXCLUDED.response_status,
             client_updated_at = EXCLUDED.client_updated_at,
             revision_number = EXCLUDED.revision_number
         WHERE public.responses.revision_number <= EXCLUDED.revision_number`,
        [
          params.attemptId,
          item.question_id,
          item.selected_answer,
          item.response_status,
          item.client_updated_at ?? null,
          item.revision_number,
        ]
      );

      saved.push({
        question_id: item.question_id,
        revision_number: item.revision_number,
        applied: true,
      });
    }

    if (params.currentQuestionId) {
      await tx.query(
        `UPDATE public.attempts SET current_question_id = $1 WHERE id = $2`,
        [params.currentQuestionId, params.attemptId]
      );
    }

    let partnerBroadcast: {
      roomId: string;
      payload: SanitizedPartnerProgress;
    } | null = null;

    if (attempt.room_id) {
      const countRes = await tx.query<{
        attempted_count: number;
      }>(
        `SELECT COUNT(*)::int AS attempted_count
         FROM public.responses
         WHERE attempt_id = $1
           AND response_status IN ('answered', 'answered_and_marked_for_review')
           AND selected_answer IS NOT NULL
           AND btrim(selected_answer) <> ''`,
        [params.attemptId]
      );
      const attemptedCount = countRes.rows[0]?.attempted_count ?? 0;

      const rpRes = await tx.query<{
        total_questions: number;
        submission_status: "not_started" | "in_progress" | "submitted" | "auto_submitted";
      }>(
        `UPDATE public.room_participants
         SET attempted_count = $1,
             is_online = true,
             last_heartbeat_at = now()
         WHERE room_id = $2 AND user_id = $3
         RETURNING total_questions, submission_status`,
        [attemptedCount, attempt.room_id, params.userId]
      );

      const profRes = await tx.query<{
        display_name: string;
        student_slug: StudentSlug | null;
        avatar_url: string | null;
      }>(
        `SELECT display_name, student_slug, avatar_url
         FROM public.profiles
         WHERE id = $1`,
        [params.userId]
      );

      const rp = rpRes.rows[0];
      const prof = profRes.rows[0];
      if (rp && prof) {
        partnerBroadcast = {
          roomId: attempt.room_id,
          payload: {
            user_id: params.userId,
            display_name: prof.display_name,
            student_slug: prof.student_slug,
            avatar_url: prof.avatar_url,
            is_online: true,
            attempted_count: attemptedCount,
            total_questions: rp.total_questions,
            progress_percentage:
              rp.total_questions > 0
                ? Math.round((attemptedCount / rp.total_questions) * 100)
                : 0,
            submission_status: rp.submission_status,
          },
        };
      }
    }

    return {
      saved,
      server_now: attempt.server_now,
      partnerBroadcast,
    };
  });

  if (outcome.partnerBroadcast) {
    publishRealtimeEvent(
      `room:${outcome.partnerBroadcast.roomId}`,
      "partner_progress",
      outcome.partnerBroadcast.payload as unknown as Record<string, unknown>
    );
  }

  return {
    saved: outcome.saved,
    server_now: outcome.server_now,
  };
}

/* ============================================================================
   5. Idempotent Finalisation, Deterministic Scoring, Mistake Capture & Release
   ============================================================================ */

export async function finalizeAndScoreAttempt(params: {
  attemptId: string;
  actorUserId?: string;
  trigger: "manual_submit" | "expired_auto";
}): Promise<{
  attemptId: string;
  resultId: string;
  released: boolean;
  roomId: string | null;
}> {
  const result = await withServiceTransaction(async (tx) => {
    const attRes = await tx.query<{
      id: string;
      user_id: string;
      test_version_id: string;
      room_id: string | null;
      attempt_number: number;
      attempt_type: AttemptType;
      exam_mode: ExamMode;
      status: AttemptStatus;
      start_at: string;
      expires_at: string;
      submitted_at: string | null;
      scoring_policy_snapshot: MarkingPolicy;
    }>(
      `SELECT id, user_id, test_version_id, room_id, attempt_number, attempt_type,
              exam_mode, status, start_at, expires_at, submitted_at, scoring_policy_snapshot
       FROM public.attempts
       WHERE id = $1
       FOR UPDATE`,
      [params.attemptId]
    );

    const attempt = attRes.rows[0];
    if (!attempt) {
      throw new Error("NOT_FOUND: Attempt does not exist.");
    }

    if (params.actorUserId && attempt.user_id !== params.actorUserId) {
      throw new Error("FORBIDDEN: Cannot submit another student's examination.");
    }

    // Idempotency guard: if already scored, return existing result record
    const existingResult = await tx.query<{
      id: string;
      released_at: string | null;
    }>(
      `SELECT id, released_at FROM public.results WHERE attempt_id = $1 LIMIT 1`,
      [attempt.id]
    );
    if (existingResult.rows[0]) {
      if (attempt.room_id) {
        await releaseSharedRoomIfEligible(tx, attempt.room_id);
      }
      const refreshed = await tx.query<{ released_at: string | null }>(
        `SELECT released_at FROM public.results WHERE id = $1`,
        [existingResult.rows[0].id]
      );
      return {
        attemptId: attempt.id,
        resultId: existingResult.rows[0].id,
        released: Boolean(refreshed.rows[0]?.released_at),
        roomId: attempt.room_id,
      };
    }

    const finalStatus: AttemptStatus =
      params.trigger === "expired_auto" ? "expired_finalised" : "submitted";

    const submitRes = await tx.query<{
      submitted_at: string;
      elapsed_secs: number;
    }>(
      `UPDATE public.attempts
       SET status = $1,
           submitted_at = LEAST(now(), expires_at)
       WHERE id = $2
       RETURNING submitted_at,
                 GREATEST(1, EXTRACT(EPOCH FROM (LEAST(now(), expires_at) - start_at))::int) AS elapsed_secs`,
      [finalStatus, attempt.id]
    );
    const submittedAt = submitRes.rows[0].submitted_at;
    const elapsedSeconds = submitRes.rows[0].elapsed_secs;

    const qRes = await tx.query<{
      id: string;
      question_number: number;
      subject_id: string;
      chapter_id: string | null;
      chapter_tag_verified: boolean;
      question_type: QuestionType;
      positive_marks: string | number | null;
      negative_marks: string | number | null;
      subject_code: SubjectCode;
    }>(
      `SELECT q.id, q.question_number, q.subject_id, q.chapter_id, q.chapter_tag_verified,
              q.question_type, q.positive_marks, q.negative_marks, s.code AS subject_code
       FROM public.attempt_questions aq
       JOIN public.questions q ON q.id = aq.question_id
       JOIN public.subjects s ON s.id = q.subject_id
       WHERE aq.attempt_id = $1
       ORDER BY aq.display_order ASC`,
      [attempt.id]
    );

    const questionIds = qRes.rows.map((q) => q.id);

    const keyRes =
      questionIds.length > 0
        ? await tx.query<{
            question_id: string;
            accepted_answers: string[];
            evaluation_type: ScorableAnswerKey["evaluation_type"];
            tolerance: string | number;
            rounding_rule: ScorableAnswerKey["rounding_rule"];
            allow_negative: boolean;
            allow_decimal: boolean;
            dropped_status: ScorableAnswerKey["dropped_status"];
          }>(
            `SELECT question_id, accepted_answers, evaluation_type, tolerance,
                    rounding_rule, allow_negative, allow_decimal, dropped_status
             FROM public.answer_keys
             WHERE question_id = ANY($1::uuid[])`,
            [questionIds]
          )
        : { rows: [] };

    const respRes = await tx.query<ScorableResponse>(
      `SELECT question_id, selected_answer, response_status
       FROM public.responses
       WHERE attempt_id = $1`,
      [attempt.id]
    );

    const timeRes = await tx.query<RawTimeInterval>(
      `SELECT question_id, started_at, ended_at
       FROM public.question_time_events
       WHERE attempt_id = $1`,
      [attempt.id]
    );

    const scorableQuestions: ScorableQuestion[] = qRes.rows.map((q) => ({
      id: q.id,
      question_number: q.question_number,
      subject_id: q.subject_id,
      chapter_id: q.chapter_id,
      chapter_tag_verified: q.chapter_tag_verified,
      question_type: q.question_type,
      positive_marks: q.positive_marks !== null ? Number(q.positive_marks) : null,
      negative_marks: q.negative_marks !== null ? Number(q.negative_marks) : null,
    }));

    const scorableKeys: ScorableAnswerKey[] = keyRes.rows.map((k) => ({
      question_id: k.question_id,
      accepted_answers: Array.isArray(k.accepted_answers)
        ? k.accepted_answers.map(String)
        : [],
      evaluation_type: k.evaluation_type,
      tolerance: Number(k.tolerance ?? 0),
      rounding_rule: k.rounding_rule,
      allow_negative: k.allow_negative,
      allow_decimal: k.allow_decimal,
      dropped_status: k.dropped_status,
    }));

    const policy = attempt.scoring_policy_snapshot ?? DEFAULT_JEE_MARKING_POLICY;

    const evaluated = scoreAttempt({
      questions: scorableQuestions,
      answerKeys: scorableKeys,
      responses: respRes.rows,
      policy,
      timeEvents: timeRes.rows,
      elapsedSeconds,
      attemptBounds: {
        attemptStartMs: new Date(attempt.start_at).getTime(),
        attemptEndMs: new Date(submittedAt).getTime(),
      },
    });

    const verRes = await tx.query<{
      scoring_version: number;
      test_id: string;
      category: "full_mock" | "subject_test" | "chapter_test";
      test_title: string;
    }>(
      `SELECT tv.scoring_version, t.id AS test_id, t.category, t.title AS test_title
       FROM public.test_versions tv
       JOIN public.tests t ON t.id = tv.test_id
       WHERE tv.id = $1`,
      [attempt.test_version_id]
    );
    const scoringVersion = verRes.rows[0]?.scoring_version ?? 1;
    const testId = verRes.rows[0]?.test_id ?? "";
    const testCategory = verRes.rows[0]?.category ?? "full_mock";
    const testTitle = verRes.rows[0]?.test_title ?? "Examination";

    // Compute subject-wise raw scores for independent subject percentile evaluation
    const subjectScoreMap: Partial<Record<SubjectCode, number>> = {};
    const qSubjMap = new Map<string, SubjectCode>(
      qRes.rows.map((q) => [q.id, q.subject_code])
    );
    for (const qr of evaluated.question_results) {
      const sc = qSubjMap.get(qr.question_id);
      if (sc) {
        subjectScoreMap[sc] = (subjectScoreMap[sc] ?? 0) + qr.marks_awarded;
      }
    }

    const percentileSnap = await computeAttemptPercentileSnapshot(tx, {
      testId,
      testCategory,
      maximumMarks: evaluated.maximum_marks,
      totalScore: evaluated.total_score,
      subjectScores: subjectScoreMap,
      isReattempt: attempt.attempt_type !== "initial" || attempt.attempt_number > 1,
    });

    // Determine whether result may be immediately released:
    let immediateRelease = false;
    if (attempt.exam_mode === "independent") {
      const blockedByShared = await tx.query<{ blocked: boolean }>(
        `SELECT public.has_unreleased_shared_attempt($1, $2) AS blocked`,
        [attempt.user_id, attempt.test_version_id]
      );
      immediateRelease = !blockedByShared.rows[0]?.blocked;
    }

    const resInsert = await tx.query<{ id: string }>(
      `INSERT INTO public.results (
         attempt_id, total_score, maximum_marks, score_percentage,
         correct_count, incorrect_count, unattempted_count, negative_marks_lost,
         attempt_rate, accuracy, elapsed_seconds, active_question_seconds,
         scoring_version, scoring_policy_snapshot, released_at,
         estimated_percentile, estimated_air,
         estimated_percentile_lower, estimated_percentile_upper,
         estimated_air_lower, estimated_air_upper,
         subject_percentiles, percentile_dataset_id,
         percentile_dataset_name, percentile_dataset_version,
         assumed_candidate_population, percentile_confidence, is_practice_estimate
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9, $10, $11, $12,
         $13, $14::jsonb, CASE WHEN $15 THEN now() ELSE NULL END,
         $16, $17,
         $18, $19,
         $20, $21,
         $22::jsonb, $23,
         $24, $25,
         $26, $27, $28
       )
       RETURNING id`,
      [
        attempt.id,
        evaluated.total_score,
        evaluated.maximum_marks,
        evaluated.score_percentage,
        evaluated.correct_count,
        evaluated.incorrect_count,
        evaluated.unattempted_count,
        evaluated.negative_marks_lost,
        evaluated.attempt_rate,
        evaluated.accuracy,
        evaluated.elapsed_seconds,
        evaluated.active_question_seconds,
        scoringVersion,
        JSON.stringify(policy),
        immediateRelease,
        percentileSnap.estimatedPercentile,
        percentileSnap.estimatedAir,
        percentileSnap.estimatedPercentileLower,
        percentileSnap.estimatedPercentileUpper,
        percentileSnap.estimatedAirLower,
        percentileSnap.estimatedAirUpper,
        JSON.stringify(percentileSnap.subjectPercentiles),
        percentileSnap.datasetId,
        percentileSnap.datasetName,
        percentileSnap.datasetVersion,
        percentileSnap.assumedCandidatePopulation,
        percentileSnap.confidence,
        percentileSnap.isPracticeEstimate,
      ]
    );
    const resultId = resInsert.rows[0].id;

    // Bulk-insert all question_results in a single round-trip (50x faster on remote Postgres!)
    if (evaluated.question_results.length > 0) {
      await tx.query(
        `INSERT INTO public.question_results (
           result_id, question_id, selected_answer, correctness,
           marks_awarded, negative_marks, time_spent_seconds
         )
         SELECT $1::uuid, u.qid, u.sel, u.corr, u.marks, u.neg, u.tsec
         FROM unnest(
           $2::uuid[],
           $3::text[],
           $4::text[],
           $5::numeric[],
           $6::numeric[],
           $7::int[]
         ) AS u(qid, sel, corr, marks, neg, tsec)`,
        [
          resultId,
          evaluated.question_results.map((qr) => qr.question_id),
          evaluated.question_results.map((qr) => qr.selected_answer),
          evaluated.question_results.map((qr) => qr.correctness),
          evaluated.question_results.map((qr) => qr.marks_awarded),
          evaluated.question_results.map((qr) => qr.negative_marks),
          evaluated.question_results.map((qr) => qr.time_spent_seconds),
        ]
      );

      // Bulk-upsert mistake_notes for incorrect/unattempted questions in 1 query
      const missed = evaluated.question_results.filter(
        (qr) => qr.correctness === "incorrect" || qr.correctness === "unattempted"
      );
      if (missed.length > 0) {
        await tx.query(
          `INSERT INTO public.mistake_notes (
             user_id, question_id, attempt_id, source_outcome, previous_answer,
             mastery_status, revision_stage, next_revision_at
           )
           SELECT $1::uuid, u.qid, $2::uuid, u.outcome, u.prev_ans,
                  'new', 0, now() + interval '1 day'
           FROM unnest(
             $3::uuid[],
             $4::text[],
             $5::text[]
           ) AS u(qid, outcome, prev_ans)
           ON CONFLICT (user_id, question_id) DO UPDATE
           SET attempt_id = EXCLUDED.attempt_id,
               source_outcome = EXCLUDED.source_outcome,
               previous_answer = EXCLUDED.previous_answer,
               occurrence_count = public.mistake_notes.occurrence_count + 1,
               mastery_status = CASE
                 WHEN public.mistake_notes.mastery_status IN ('corrected', 'mastered') THEN 'needs_revision'
                 ELSE public.mistake_notes.mastery_status
               END,
               next_revision_at = now() + interval '1 day'`,
          [
            attempt.user_id,
            attempt.id,
            missed.map((qr) => qr.question_id),
            missed.map((qr) => qr.correctness),
            missed.map((qr) => qr.selected_answer),
          ]
        );
      }

      // Bulk-advance existing mistake_notes for newly corrected questions in 1 query
      const correctedIds = evaluated.question_results
        .filter((qr) => qr.correctness === "correct")
        .map((qr) => qr.question_id);
      if (correctedIds.length > 0) {
        await tx.query(
          `UPDATE public.mistake_notes
           SET mastery_status = CASE
                 WHEN mastery_status IN ('new', 'needs_revision', 'practising') THEN 'corrected'
                 ELSE mastery_status
               END,
               last_revised_at = now()
           WHERE user_id = $1 AND question_id = ANY($2::uuid[])`,
          [attempt.user_id, correctedIds]
        );
      }
    }

    for (const sr of evaluated.subject_results) {
      await tx.query(
        `INSERT INTO public.subject_results (
           result_id, subject_id, score, maximum_marks,
           correct_count, incorrect_count, unattempted_count,
           negative_marks_lost, accuracy, time_spent
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          resultId,
          sr.subject_id,
          sr.score,
          sr.maximum_marks,
          sr.correct_count,
          sr.incorrect_count,
          sr.unattempted_count,
          sr.negative_marks_lost,
          sr.accuracy,
          sr.time_spent,
        ]
      );
    }

    let released = immediateRelease;

    if (attempt.room_id) {
      const subStat =
        params.trigger === "expired_auto" ? "auto_submitted" : "submitted";
      await tx.query(
        `UPDATE public.room_participants
         SET submission_status = $1,
             attempted_count = $2
         WHERE room_id = $3 AND user_id = $4`,
        [subStat, evaluated.attempted_count, attempt.room_id, attempt.user_id]
      );

      released = await releaseSharedRoomIfEligible(tx, attempt.room_id);

      if (!released) {
        // Notify partner that first student submitted early (NEVER include marks or answers!)
        const partnerRes = await tx.query<{ user_id: string }>(
          `SELECT user_id FROM public.room_participants WHERE room_id = $1 AND user_id <> $2`,
          [attempt.room_id, attempt.user_id]
        );
        const submitterRes = await tx.query<{ display_name: string }>(
          `SELECT display_name FROM public.profiles WHERE id = $1`,
          [attempt.user_id]
        );
        const partnerId = partnerRes.rows[0]?.user_id;
        if (partnerId) {
          await dispatchNotification(
            {
              userId: partnerId,
              type: "partner_submitted",
              title: "Partner Submitted Examination",
              message: `${
                submitterRes.rows[0]?.display_name ?? "Your partner"
              } has submitted their responses. Continue at your own pace until your timer finishes.`,
              targetUrl: `/rooms/${attempt.room_id}`,
              dedupeKey: `partner-submitted:${attempt.room_id}:${attempt.user_id}`,
            },
            tx
          );
        }
        publishRealtimeEvent(`room:${attempt.room_id}`, "partner_submitted", {
          roomId: attempt.room_id,
          userId: attempt.user_id,
          submission_status: subStat,
        });
      }
    }

    // Evaluate restrained academic achievements & personal best notification (Section 22)
    await evaluateAndRecordAchievements(tx, {
      userId: attempt.user_id,
      attemptId: attempt.id,
      attemptType: attempt.attempt_type,
      testCategory,
      testTitle,
      totalScore: evaluated.total_score,
      accuracy: evaluated.accuracy,
      totalQuestions: scorableQuestions.length,
      released,
    });

    return {
      attemptId: attempt.id,
      resultId,
      released,
      roomId: attempt.room_id,
    };
  });

  return result;
}

async function evaluateAndRecordAchievements(
  tx: SqlClient,
  params: {
    userId: string;
    attemptId: string;
    attemptType: AttemptType;
    testCategory: string;
    testTitle: string;
    totalScore: number;
    accuracy: number;
    totalQuestions: number;
    released: boolean;
  }
) {
  const unlock = async (key: string, title: string, description: string) => {
    await tx.query(
      `INSERT INTO public.user_achievements (user_id, achievement_key, title, description, attempt_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, achievement_key) DO NOTHING`,
      [params.userId, key, title, description, params.attemptId]
    );
  };

  if (
    params.testCategory === "full_mock" &&
    (params.attemptType === "initial" || params.attemptType === "reattempt_full") &&
    params.totalQuestions >= 15
  ) {
    await unlock(
      "first_full_mock",
      "First Full Mock",
      "Completed your first full-syllabus JEE Main mock examination."
    );
    if (params.totalScore >= 100) {
      await unlock("score_100_plus", "First 100+ Score", "Crossed 100 marks in a full mock.");
    }
    if (params.totalScore >= 150) {
      await unlock("score_150_plus", "First 150+ Score", "Crossed 150 marks in a full mock.");
    }
    if (params.totalScore >= 200) {
      await unlock("score_200_plus", "First 200+ Score", "Crossed 200 marks in a full mock.");
    }

    const prevBestRes = await tx.query<{ best: string | number | null }>(
      `SELECT MAX(r.total_score) AS best
       FROM public.results r
       JOIN public.attempts a ON a.id = r.attempt_id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE a.user_id = $1
         AND a.id <> $2
         AND t.category = 'full_mock'
         AND a.attempt_type IN ('initial', 'reattempt_full')`,
      [params.userId, params.attemptId]
    );
    const prevBest = prevBestRes.rows[0]?.best;
    if (
      prevBest !== null &&
      prevBest !== undefined &&
      params.totalScore > Number(prevBest)
    ) {
      await unlock(
        `pb_${params.attemptId}`,
        "New Personal Best",
        `Set a new full-mock personal best in ${params.testTitle}.`
      );
      if (params.released) {
        await dispatchNotification(
          {
            userId: params.userId,
            type: "personal_best",
            title: "New Full-Mock Personal Best",
            message: `You set a new full-mock personal best of ${params.totalScore} marks in ${params.testTitle}.`,
            targetUrl: `/results/${params.attemptId}`,
            dedupeKey: `pb:${params.attemptId}`,
          },
          tx
        );
      }
    }

    const uniqueMocksRes = await tx.query<{ cnt: number }>(
      `SELECT COUNT(DISTINCT tv.test_id)::int AS cnt
       FROM public.attempts a
       JOIN public.results r ON r.attempt_id = a.id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE a.user_id = $1 AND t.category = 'full_mock'`,
      [params.userId]
    );
    if ((uniqueMocksRes.rows[0]?.cnt ?? 0) >= 5) {
      await unlock(
        "five_unique_mocks",
        "Five Unique Mocks Completed",
        "Completed 5 distinct full-syllabus JEE Main mock examinations."
      );
    }
  }

  if (params.totalQuestions >= 10 && params.accuracy >= 80) {
    await unlock(
      "accuracy_80",
      "80% Precision Benchmark",
      "Achieved at least 80% accuracy on a qualifying examination."
    );
  }
}

/* ============================================================================
   6. Shared Examination Room Creation, Lobby & Atomic Ready
   ============================================================================ */

export async function createSharedExamRoom(params: {
  creatorUserId: string;
  testId: string;
}): Promise<{ roomId: string; roomCode: string }> {
  return withServiceTransaction(async (tx) => {
    const testRes = await tx.query<{
      active_version_id: string | null;
      title: string;
      status: string;
    }>(
      `SELECT active_version_id, title, status
       FROM public.tests
       WHERE id = $1
       LIMIT 1`,
      [params.testId]
    );
    const test = testRes.rows[0];
    if (!test || !test.active_version_id || test.status !== "published") {
      throw new Error("Only published examinations can open a shared room.");
    }

    const roomCode = `DUO-${crypto
      .randomBytes(3)
      .toString("hex")
      .toUpperCase()}`;

    const roomIns = await tx.query<{ id: string }>(
      `INSERT INTO public.exam_rooms (room_code, test_version_id, created_by, status)
       VALUES ($1, $2, $3, 'waiting')
       RETURNING id`,
      [roomCode, test.active_version_id, params.creatorUserId]
    );
    const roomId = roomIns.rows[0].id;

    await tx.query(
      `INSERT INTO public.room_participants (room_id, user_id, is_online, last_heartbeat_at)
       VALUES ($1, $2, true, now())`,
      [roomId, params.creatorUserId]
    );

    // Notify partner automatically!
    const partnerRes = await tx.query<{ id: string }>(
      `SELECT id FROM public.profiles WHERE id <> $1 AND is_active = true LIMIT 1`,
      [params.creatorUserId]
    );
    const creatorRes = await tx.query<{ display_name: string }>(
      `SELECT display_name FROM public.profiles WHERE id = $1`,
      [params.creatorUserId]
    );

    if (partnerRes.rows[0]?.id) {
      await dispatchNotification(
        {
          userId: partnerRes.rows[0].id,
          type: "room_invitation",
          title: `IMPORTANT: Shared Room Invite (Lobby ${roomCode})`,
          message: `${
            creatorRes.rows[0]?.display_name ?? "Your partner"
          } created a shared examination room for "${test.title}". Lobby ID: ${roomCode}. Join now at /rooms/${roomId}`,
          targetUrl: `/rooms/${roomId}`,
          dedupeKey: `room-invite:${roomId}:${partnerRes.rows[0].id}`,
        },
        tx
      );
    }

    // Post an Important Broadcast announcement with the Lobby ID so it appears prominently on Dashboard & Announcements
    try {
      await tx.query(
        `INSERT INTO public.announcements (title, content, priority, related_test_id, created_by)
         VALUES ($1, $2, 'important', $3, $4)`,
        [
          `Shared Room Created — Lobby ID: ${roomCode}`,
          `${
            creatorRes.rows[0]?.display_name ?? "A student"
          } opened a shared examination lobby for "${test.title}". Use Lobby ID ${roomCode} (or open /rooms/${roomId}) to join and mark Ready.`,
          params.testId,
          params.creatorUserId,
        ]
      );
    } catch {
      // Never block room creation if broadcast insert fails
    }

    return { roomId, roomCode };
  });
}

export async function joinSharedExamRoom(params: {
  userId: string;
  roomIdOrCode: string;
}): Promise<{ roomId: string }> {
  await reconcileExpiredAttemptsAndRooms();

  const joined = await withServiceTransaction(async (tx) => {
    const isUuid =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        params.roomIdOrCode.trim()
      );
    const roomRes = await tx.query<{
      id: string;
      status: string;
    }>(
      isUuid
        ? `SELECT id, status FROM public.exam_rooms WHERE id = $1 LIMIT 1`
        : `SELECT id, status FROM public.exam_rooms WHERE upper(room_code) = upper($1) LIMIT 1`,
      [params.roomIdOrCode.trim()]
    );
    const room = roomRes.rows[0];
    if (!room) {
      throw new Error("NOT_FOUND: Shared examination room not found.");
    }

    const existingPart = await tx.query<{ id: string }>(
      `SELECT id FROM public.room_participants WHERE room_id = $1 AND user_id = $2`,
      [room.id, params.userId]
    );

    if (existingPart.rows[0]) {
      await tx.query(
        `UPDATE public.room_participants
         SET is_online = true, last_heartbeat_at = now()
         WHERE id = $1`,
        [existingPart.rows[0].id]
      );
      return { roomId: room.id };
    }

    if (room.status !== "waiting" && room.status !== "ready") {
      throw new Error(
        "FORBIDDEN: Cannot join an examination room that has already started or closed."
      );
    }

    await tx.query(
      `INSERT INTO public.room_participants (room_id, user_id, is_online, last_heartbeat_at)
       VALUES ($1, $2, true, now())`,
      [room.id, params.userId]
    );

    return { roomId: room.id };
  });

  publishRealtimeEvent(`room:${joined.roomId}`, "participant_joined", {
    roomId: joined.roomId,
    userId: params.userId,
  });

  return joined;
}

export async function toggleSharedRoomReady(params: {
  userId: string;
  roomId: string;
  isReady: boolean;
  presentationMode?: "structured" | "original_pdf";
}) {
  const rpcOutcome = await withRlsTransaction(params.userId, async (tx) => {
    const res = await tx.query<{ result: Record<string, unknown> }>(
      `SELECT public.set_room_participant_ready($1, $2, $3, $4) AS result`,
      [
        params.roomId,
        params.userId,
        params.isReady,
        params.presentationMode ?? "structured",
      ]
    );
    return res.rows[0]?.result ?? {};
  });

  // Dispatch partner notifications on ready or simultaneous start
  await withServiceTransaction(async (tx) => {
    const parts = await tx.query<{
      user_id: string;
      attempt_id: string | null;
      display_name: string;
    }>(
      `SELECT rp.user_id, rp.attempt_id, p.display_name
       FROM public.room_participants rp
       JOIN public.profiles p ON p.id = rp.user_id
       WHERE rp.room_id = $1`,
      [params.roomId]
    );
    const actor = parts.rows.find((p) => p.user_id === params.userId);
    const partner = parts.rows.find((p) => p.user_id !== params.userId);

    if (rpcOutcome.status === "in_progress") {
      for (const p of parts.rows) {
        await dispatchNotification(
          {
            userId: p.user_id,
            type: "exam_starting",
            title: "Shared Examination Starting",
            message:
              "Both partners are ready! Synchronised 5-second countdown initiated.",
            targetUrl: p.attempt_id ? `/exam/${p.attempt_id}` : `/rooms/${params.roomId}`,
            dedupeKey: `room-starting:${params.roomId}:${p.user_id}`,
          },
          tx
        );
      }
    } else if (params.isReady && partner) {
      await dispatchNotification(
        {
          userId: partner.user_id,
          type: "partner_ready",
          title: "Partner is Ready",
          message: `${
            actor?.display_name ?? "Your partner"
          } is ready in the waiting lobby.`,
          targetUrl: `/rooms/${params.roomId}`,
        },
        tx
      );
    }
  });

  publishRealtimeEvent(`room:${params.roomId}`, "room_state_changed", rpcOutcome);

  return rpcOutcome;
}

export async function getSharedRoomDetails(params: {
  userId: string;
  roomId: string;
}) {
  await reconcileExpiredAttemptsAndRooms();

  return withServiceTransaction(async (tx) => {
    const roomRes = await tx.query<{
      id: string;
      room_code: string;
      test_version_id: string;
      created_by: string;
      status: string;
      countdown_started_at: string | null;
      start_at: string | null;
      expires_at: string | null;
      result_released_at: string | null;
      created_at: string;
      server_now: string;
      test_id: string;
      test_title: string;
      test_category: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      version_number: number;
      presentation_mode: string;
    }>(
      `SELECT er.*,
              now() AS server_now,
              t.id AS test_id,
              t.title AS test_title,
              t.category AS test_category,
              tv.duration_seconds,
              tv.maximum_marks,
              tv.total_questions,
              tv.version_number,
              tv.presentation_mode
       FROM public.exam_rooms er
       JOIN public.test_versions tv ON tv.id = er.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE er.id = $1
       LIMIT 1`,
      [params.roomId]
    );
    const room = roomRes.rows[0];
    if (!room) {
      throw new Error("NOT_FOUND: Shared room not found.");
    }

    // Touch own heartbeat if participant
    await tx.query(
      `UPDATE public.room_participants
       SET is_online = true, last_heartbeat_at = now()
       WHERE room_id = $1 AND user_id = $2`,
      [room.id, params.userId]
    );

    const partsRes = await tx.query<{
      user_id: string;
      display_name: string;
      student_slug: StudentSlug | null;
      avatar_url: string | null;
      is_online: boolean;
      last_heartbeat_at: string;
      ready_at: string | null;
      joined_at: string;
      attempted_count: number;
      total_questions: number;
      submission_status:
        | "not_started"
        | "in_progress"
        | "submitted"
        | "auto_submitted";
      attempt_id: string | null;
    }>(
      `SELECT rp.user_id,
              p.display_name,
              p.student_slug,
              p.avatar_url,
              rp.is_online,
              rp.last_heartbeat_at,
              rp.ready_at,
              rp.joined_at,
              rp.attempted_count,
              rp.total_questions,
              rp.submission_status,
              rp.attempt_id
       FROM public.room_participants rp
       JOIN public.profiles p ON p.id = rp.user_id
       WHERE rp.room_id = $1
       ORDER BY rp.joined_at ASC`,
      [room.id]
    );

    const allProfiles = await tx.query<{
      id: string;
      display_name: string;
      student_slug: StudentSlug | null;
      avatar_url: string | null;
    }>(
      `SELECT id, display_name, student_slug, avatar_url
       FROM public.profiles
       WHERE is_active = true
       ORDER BY display_name ASC`
    );

    const participants = partsRes.rows.map((p) => {
      const online =
        p.is_online &&
        Date.now() - new Date(p.last_heartbeat_at).getTime() < 45_000;
      return {
        user_id: p.user_id,
        display_name: p.display_name,
        student_slug: p.student_slug,
        avatar_url: p.avatar_url,
        is_online: online,
        is_ready: Boolean(p.ready_at),
        ready_at: p.ready_at,
        joined_at: p.joined_at,
        attempted_count: p.attempted_count,
        total_questions: p.total_questions,
        progress_percentage:
          p.total_questions > 0
            ? Math.round((p.attempted_count / p.total_questions) * 100)
            : 0,
        submission_status: p.submission_status,
        // Only reveal user's own attempt_id while unreleased; after release both attempt_ids are viewable
        attempt_id:
          p.user_id === params.userId || Boolean(room.result_released_at)
            ? p.attempt_id
            : null,
      };
    });

    return {
      room: {
        ...room,
        maximum_marks: Number(room.maximum_marks),
      },
      participants,
      expected_roster: allProfiles.rows,
    };
  });
}

/* ============================================================================
   7. Released Result & Head-to-Head Loader (Enforces Server Release Gate!)
   ============================================================================ */

export async function getAttemptResultReport(params: {
  viewerUserId: string;
  attemptId: string;
}) {
  await reconcileExpiredAttemptsAndRooms();

  // First check attempt status & lock state before loading protected answer keys/results
  const gateInfo = await withServiceTransaction(async (tx) => {
    const res = await tx.query<{
      id: string;
      user_id: string;
      owner_name: string;
      owner_slug: StudentSlug | null;
      test_version_id: string;
      room_id: string | null;
      status: AttemptStatus;
      exam_mode: ExamMode;
      attempt_number: number;
      attempt_type: AttemptType;
      submitted_at: string | null;
      released_at: string | null;
      test_id: string;
      test_title: string;
      test_category: string;
      version_number: number;
      blocked_by_shared: boolean;
    }>(
      `SELECT a.id,
              a.user_id,
              p.display_name AS owner_name,
              p.student_slug AS owner_slug,
              a.test_version_id,
              a.room_id,
              a.status,
              a.exam_mode,
              a.attempt_number,
              a.attempt_type,
              a.submitted_at,
              r.released_at,
              t.id AS test_id,
              t.title AS test_title,
              t.category AS test_category,
              tv.version_number,
              public.has_unreleased_shared_attempt($1, a.test_version_id) AS blocked_by_shared
       FROM public.attempts a
       JOIN public.profiles p ON p.id = a.user_id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       LEFT JOIN public.results r ON r.attempt_id = a.id
       WHERE a.id = $2
       LIMIT 1`,
      [params.viewerUserId, params.attemptId]
    );
    return res.rows[0] ?? null;
  });

  if (!gateInfo) {
    throw new Error("NOT_FOUND: Attempt not found.");
  }

  if (gateInfo.status === "in_progress") {
    return {
      locked: true as const,
      lockReason: "attempt_in_progress" as const,
      attemptId: gateInfo.id,
      roomId: gateInfo.room_id,
      testTitle: gateInfo.test_title,
    };
  }

  if (!gateInfo.released_at || gateInfo.blocked_by_shared) {
    return {
      locked: true as const,
      lockReason: "awaiting_partner_submission" as const,
      attemptId: gateInfo.id,
      roomId: gateInfo.room_id,
      testTitle: gateInfo.test_title,
    };
  }

  // Result IS released! Execute under viewer's RLS transaction to prove PostgreSQL RLS permits every read!
  return withRlsTransaction(params.viewerUserId, async (tx) => {
    const resRow = await tx.query<{
      id: string;
      attempt_id: string;
      total_score: string | number;
      maximum_marks: string | number;
      score_percentage: string | number;
      correct_count: number;
      incorrect_count: number;
      unattempted_count: number;
      negative_marks_lost: string | number;
      attempt_rate: string | number;
      accuracy: string | number;
      elapsed_seconds: number;
      active_question_seconds: number;
      scoring_version: number;
      original_result_snapshot: Record<string, unknown> | null;
      calculated_at: string;
      released_at: string;
    }>(
      `SELECT * FROM public.results WHERE attempt_id = $1 LIMIT 1`,
      [params.attemptId]
    );
    const result = resRow.rows[0];
    if (!result) {
      throw new Error("FORBIDDEN: Result is not yet released.");
    }

    const subjRows = await tx.query<{
      subject_id: string;
      subject_code: SubjectCode;
      subject_name: string;
      score: string | number;
      maximum_marks: string | number;
      correct_count: number;
      incorrect_count: number;
      unattempted_count: number;
      negative_marks_lost: string | number;
      accuracy: string | number;
      time_spent: number;
    }>(
      `SELECT sr.*, s.code AS subject_code, s.name AS subject_name
       FROM public.subject_results sr
       JOIN public.subjects s ON s.id = sr.subject_id
       WHERE sr.result_id = $1
       ORDER BY s.display_order ASC`,
      [result.id]
    );

    const qRows = await tx.query<{
      question_id: string;
      question_number: number;
      section: "A" | "B";
      question_type: QuestionType;
      question_text: string;
      difficulty: DifficultyLevel;
      subject_id: string;
      subject_code: SubjectCode;
      subject_name: string;
      chapter_id: string | null;
      chapter_name: string | null;
      chapter_tag_verified: boolean;
      selected_answer: string | null;
      response_status: ResponseStatus | null;
      is_bookmarked: boolean | null;
      correctness: string;
      marks_awarded: string | number;
      negative_marks: string | number;
      time_spent_seconds: number;
      accepted_answers: string[] | null;
      dropped_status: string | null;
      solution_text: string | null;
      source_reference: string | null;
      mistake_id: string | null;
      mistake_type: string | null;
      personal_note: string | null;
      mastery_status: string | null;
      shared_status: string | null;
    }>(
      `SELECT q.id AS question_id,
              q.question_number,
              q.section,
              q.question_type,
              q.question_text,
              q.difficulty,
              q.subject_id,
              s.code AS subject_code,
              s.name AS subject_name,
              q.chapter_id,
              c.name AS chapter_name,
              q.chapter_tag_verified,
              qr.selected_answer,
              resp.response_status,
              COALESCE(resp.is_bookmarked, false) AS is_bookmarked,
              qr.correctness,
              qr.marks_awarded,
              qr.negative_marks,
              qr.time_spent_seconds,
              ak.accepted_answers,
              ak.dropped_status,
              sol.solution_text,
              sol.source_reference,
              mn.id AS mistake_id,
              mn.mistake_type,
              mn.personal_note,
              mn.mastery_status,
              mn.shared_status
       FROM public.question_results qr
       JOIN public.questions q ON q.id = qr.question_id
       JOIN public.subjects s ON s.id = q.subject_id
       LEFT JOIN public.chapters c ON c.id = q.chapter_id
       LEFT JOIN public.responses resp ON resp.attempt_id = $1 AND resp.question_id = q.id
       LEFT JOIN public.answer_keys ak ON ak.question_id = q.id
       LEFT JOIN public.solutions sol ON sol.question_id = q.id
       LEFT JOIN public.mistake_notes mn
         ON mn.question_id = q.id
        AND mn.user_id = $2
       WHERE qr.result_id = $3
       ORDER BY q.question_number ASC`,
      [params.attemptId, params.viewerUserId, result.id]
    );

    const optRes = await tx.query<{
      question_id: string;
      option_label: "A" | "B" | "C" | "D";
      option_text: string;
    }>(
      `SELECT qo.question_id, qo.option_label, qo.option_text
       FROM public.question_options qo
       JOIN public.question_results qr ON qr.question_id = qo.question_id
       WHERE qr.result_id = $1
       ORDER BY qo.display_order ASC, qo.option_label ASC`,
      [result.id]
    );
    const optsMap = new Map<string, Array<{ option_label: string; option_text: string }>>();
    for (const o of optRes.rows) {
      const list = optsMap.get(o.question_id) ?? [];
      list.push({ option_label: o.option_label, option_text: o.option_text });
      optsMap.set(o.question_id, list);
    }

    // Compute strongest & weakest verified tagged chapters per subject
    const subjectBreakdowns = subjRows.rows.map((sr) => {
      const subQs = qRows.rows.filter(
        (q) => q.subject_id === sr.subject_id && q.chapter_tag_verified && q.chapter_name
      );
      const chapStats = new Map<string, { score: number; max: number; correct: number; total: number }>();
      for (const q of subQs) {
        const key = q.chapter_name!;
        const st = chapStats.get(key) ?? { score: 0, max: 0, correct: 0, total: 0 };
        st.score += Number(q.marks_awarded);
        st.max += 4;
        if (q.correctness === "correct" || q.correctness === "dropped_bonus") st.correct += 1;
        st.total += 1;
        chapStats.set(key, st);
      }
      const ranked = Array.from(chapStats.entries())
        .map(([name, st]) => ({
          name,
          pct: st.max > 0 ? (st.score / st.max) * 100 : 0,
        }))
        .sort((a, b) => b.pct - a.pct);

      return {
        ...sr,
        score: Number(sr.score),
        maximum_marks: Number(sr.maximum_marks),
        negative_marks_lost: Number(sr.negative_marks_lost),
        accuracy: Number(sr.accuracy),
        strongest_chapters: ranked.filter((r) => r.pct >= 60).slice(0, 2).map((r) => r.name),
        weakest_chapters: [...ranked]
          .reverse()
          .filter((r) => r.pct < 60)
          .slice(0, 2)
          .map((r) => r.name),
      };
    });

    const integrityRes = await tx.query<{
      id: string;
      event_type: string;
      event_timestamp: string;
      duration_seconds: string | number | null;
    }>(
      `SELECT id, event_type, event_timestamp, duration_seconds
       FROM public.integrity_events
       WHERE attempt_id = $1
       ORDER BY event_timestamp ASC`,
      [params.attemptId]
    );

    const tabSwitches = integrityRes.rows.filter(
      (e) => e.event_type === "tab_hidden" || e.event_type === "window_blur"
    ).length;
    const totalAwaySeconds = integrityRes.rows.reduce(
      (acc, e) => acc + Number(e.duration_seconds ?? 0),
      0
    );

    const revisionsRes = await tx.query<{
      id: string;
      previous_scoring_version: number;
      new_scoring_version: number;
      previous_total_score: string | number;
      new_total_score: string | number;
      reason: string;
      created_at: string;
    }>(
      `SELECT id, previous_scoring_version, new_scoring_version,
              previous_total_score, new_total_score, reason, created_at
       FROM public.scoring_revisions
       WHERE result_id = $1
       ORDER BY created_at DESC`,
      [result.id]
    );

    const settingsRes = await tx.query<{
      percentile_reference_dataset: PercentileReferenceDataset | null;
    }>(`SELECT percentile_reference_dataset FROM public.platform_settings WHERE id = 1`);

    const estimatedPercentile =
      gateInfo.test_category === "full_mock"
        ? estimateReferencePercentile(
            Number(result.total_score),
            Number(result.maximum_marks),
            settingsRes.rows[0]?.percentile_reference_dataset
          )
        : null;

    // Shared Room Head-to-Head Comparison (Section 15)
    let sharedComparison: Record<string, unknown> | null = null;
    if (gateInfo.room_id) {
      const partnerRes = await tx.query<{
        attempt_id: string;
        user_id: string;
        display_name: string;
        student_slug: StudentSlug | null;
        total_score: string | number;
        maximum_marks: string | number;
        accuracy: string | number;
        attempt_rate: string | number;
        negative_marks_lost: string | number;
        elapsed_seconds: number;
        correct_count: number;
        incorrect_count: number;
        unattempted_count: number;
        result_id: string;
      }>(
        `SELECT a.id AS attempt_id,
                a.user_id,
                p.display_name,
                p.student_slug,
                r.total_score,
                r.maximum_marks,
                r.accuracy,
                r.attempt_rate,
                r.negative_marks_lost,
                r.elapsed_seconds,
                r.correct_count,
                r.incorrect_count,
                r.unattempted_count,
                r.id AS result_id
         FROM public.attempts a
         JOIN public.profiles p ON p.id = a.user_id
         JOIN public.results r ON r.attempt_id = a.id
         WHERE a.room_id = $1 AND a.id <> $2 AND r.released_at IS NOT NULL
         LIMIT 1`,
        [gateInfo.room_id, params.attemptId]
      );

      const partner = partnerRes.rows[0];
      if (partner) {
        const partnerSubjects = await tx.query<{
          subject_code: SubjectCode;
          subject_name: string;
          score: string | number;
          accuracy: string | number;
        }>(
          `SELECT s.code AS subject_code, s.name AS subject_name, sr.score, sr.accuracy
           FROM public.subject_results sr
           JOIN public.subjects s ON s.id = sr.subject_id
           WHERE sr.result_id = $1`,
          [partner.result_id]
        );

        const partnerQRes = await tx.query<{
          question_id: string;
          question_number: number;
          correctness: string;
          selected_answer: string | null;
        }>(
          `SELECT qr.question_id, q.question_number, qr.correctness, qr.selected_answer
           FROM public.question_results qr
           JOIN public.questions q ON q.id = qr.question_id
           WHERE qr.result_id = $1
           ORDER BY q.question_number ASC`,
          [partner.result_id]
        );

        const pMap = new Map(partnerQRes.rows.map((r) => [r.question_id, r]));
        const commonIncorrect: number[] = [];
        const onlyOwnerCorrect: number[] = [];
        const onlyPartnerCorrect: number[] = [];
        const bothUnattempted: number[] = [];

        for (const q of qRows.rows) {
          const pq = pMap.get(q.question_id);
          if (!pq) continue;
          const ownerRight =
            q.correctness === "correct" || q.correctness === "dropped_bonus";
          const partnerRight =
            pq.correctness === "correct" || pq.correctness === "dropped_bonus";

          if (q.correctness === "incorrect" && pq.correctness === "incorrect") {
            commonIncorrect.push(q.question_number);
          } else if (ownerRight && !partnerRight) {
            onlyOwnerCorrect.push(q.question_number);
          } else if (!ownerRight && partnerRight) {
            onlyPartnerCorrect.push(q.question_number);
          } else if (
            q.correctness === "unattempted" &&
            pq.correctness === "unattempted"
          ) {
            bothUnattempted.push(q.question_number);
          }
        }

        const ownerScore = Number(result.total_score);
        const partnerScore = Number(partner.total_score);
        const winner =
          ownerScore > partnerScore
            ? gateInfo.owner_name
            : partnerScore > ownerScore
            ? partner.display_name
            : "Tie";

        sharedComparison = {
          partner_attempt_id: partner.attempt_id,
          partner_name: partner.display_name,
          partner_slug: partner.student_slug,
          partner_score: partnerScore,
          partner_accuracy: Number(partner.accuracy),
          partner_attempt_rate: Number(partner.attempt_rate),
          partner_negative_marks: Number(partner.negative_marks_lost),
          partner_elapsed_seconds: partner.elapsed_seconds,
          score_difference: ownerScore - partnerScore,
          accuracy_difference: Number(result.accuracy) - Number(partner.accuracy),
          winner,
          jee_duo_rank: ownerScore >= partnerScore ? 1 : 2,
          partner_subjects: partnerSubjects.rows.map((ps) => ({
            ...ps,
            score: Number(ps.score),
            accuracy: Number(ps.accuracy),
          })),
          common_incorrect_questions: commonIncorrect,
          only_owner_correct_questions: onlyOwnerCorrect,
          only_partner_correct_questions: onlyPartnerCorrect,
          both_unattempted_questions: bothUnattempted,
        };
      }
    }

    return {
      locked: false as const,
      attempt: {
        id: gateInfo.id,
        user_id: gateInfo.user_id,
        owner_name: gateInfo.owner_name,
        owner_slug: gateInfo.owner_slug,
        test_id: gateInfo.test_id,
        test_title: gateInfo.test_title,
        test_category: gateInfo.test_category,
        version_number: gateInfo.version_number,
        room_id: gateInfo.room_id,
        exam_mode: gateInfo.exam_mode,
        attempt_number: gateInfo.attempt_number,
        attempt_type: gateInfo.attempt_type,
        submitted_at: gateInfo.submitted_at,
      },
      overall: {
        result_id: result.id,
        total_score: Number(result.total_score),
        maximum_marks: Number(result.maximum_marks),
        score_percentage: Number(result.score_percentage),
        accuracy: Number(result.accuracy),
        attempt_rate: Number(result.attempt_rate),
        correct_count: result.correct_count,
        incorrect_count: result.incorrect_count,
        unattempted_count: result.unattempted_count,
        negative_marks_lost: Number(result.negative_marks_lost),
        elapsed_seconds: result.elapsed_seconds,
        active_question_seconds: result.active_question_seconds,
        scoring_version: result.scoring_version,
        original_result_snapshot: result.original_result_snapshot,
        released_at: result.released_at,
        estimated_percentile: estimatedPercentile,
      },
      subjects: subjectBreakdowns,
      questions: qRows.rows.map((q) => ({
        ...q,
        chapter_display: q.chapter_tag_verified && q.chapter_name ? q.chapter_name : "Unclassified",
        marks_awarded: Number(q.marks_awarded),
        negative_marks: Number(q.negative_marks),
        accepted_answers: Array.isArray(q.accepted_answers)
          ? q.accepted_answers
          : [],
        options: optsMap.get(q.question_id) ?? [],
      })),
      integrity: {
        tab_switch_count: tabSwitches,
        approximate_away_seconds: Math.round(totalAwaySeconds),
        events: integrityRes.rows,
      },
      scoring_revisions: revisionsRes.rows,
      shared_comparison: sharedComparison,
      is_owner: gateInfo.user_id === params.viewerUserId,
    };
  });
}

// Re-export helper so callers can check response status semantics
export { isResponseAttempted };
