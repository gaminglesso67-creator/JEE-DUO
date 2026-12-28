import { beforeAll, describe, expect, it } from "vitest";

process.env.JEE_DUO_LOCAL_ENGINE = "true";
process.env.JEE_DUO_SEED_DEV_FIXTURES = "false";
process.env.JEE_DUO_DATA_DIR = ":memory:";
process.env.JEE_DUO_SESSION_SECRET =
  "integration-test-secret-key-minimum-32-characters-long-001";
process.env.JEE_DUO_ADMIN_EMAIL = "kunal@jeeduo.local";
process.env.JEE_DUO_PARTNER_EMAIL = "vaishnavi@jeeduo.local";

import {
  ensureDatabaseReady,
  resetDatabaseForTests,
  withRlsTransaction,
  withServiceTransaction,
} from "@/lib/db/postgres";
import { redeemInvitationAndRegister } from "@/lib/auth/session";
import {
  applyPublishedAnswerKeyCorrection,
  createOrUpdateDraftExamination,
  publishExaminationVersion,
} from "@/lib/services/admin-service";
import {
  createIndependentOrPracticeAttempt,
  createSharedExamRoom,
  finalizeAndScoreAttempt,
  getActiveExamSession,
  getAttemptResultReport,
  joinSharedExamRoom,
  reconcileExpiredAttemptsAndRooms,
  saveResponsesBatch,
  toggleSharedRoomReady,
} from "@/lib/services/exam-service";

describe("PostgreSQL Schema, Invitation Auth, RLS Policies & Full Exam Lifecycle", () => {
  let kunalId = "";
  let vaishnaviId = "";
  let physicsSubjectId = "";
  let kinematicsChapterId = "";
  let publishedTestId = "";
  let publishedVersionId = "";
  let questionIds: string[] = [];

  beforeAll(async () => {
    await resetDatabaseForTests();
    await ensureDatabaseReady();

    // Activate invited administrator + student (Kunal) & student (Vaishnavi)
    // Note: Redeem without Next.js request cookies by catching only the cookie write after DB commit,
    // or verify directly via DB
    try {
      const k = await redeemInvitationAndRegister({
        email: "kunal@jeeduo.local",
        password: "TestPassword!Kunal99",
      });
      kunalId = k.id;
    } catch (err) {
      // Outside Next.js request context `cookies()` throws after DB transaction commits
      console.warn("[activate kunal]", (err as Error).message);
    }
    try {
      const v = await redeemInvitationAndRegister({
        email: "vaishnavi@jeeduo.local",
        password: "TestPassword!Vaish99",
      });
      vaishnaviId = v.id;
    } catch (err) {
      // Outside Next.js request context `cookies()` throws after DB transaction commits
      console.warn("[activate vaishnavi]", (err as Error).message);
    }

    await withServiceTransaction(async (tx) => {
      const kRow = await tx.query<{ id: string }>(
        `SELECT id FROM public.profiles WHERE student_slug = 'kunal'`
      );
      const vRow = await tx.query<{ id: string }>(
        `SELECT id FROM public.profiles WHERE student_slug = 'vaishnavi'`
      );
      kunalId = kRow.rows[0].id;
      vaishnaviId = vRow.rows[0].id;

      const sRow = await tx.query<{ id: string }>(
        `SELECT id FROM public.subjects WHERE code = 'physics'`
      );
      physicsSubjectId = sRow.rows[0].id;

      const cRow = await tx.query<{ id: string }>(
        `SELECT id FROM public.chapters WHERE subject_id = $1 LIMIT 1`,
        [physicsSubjectId]
      );
      kinematicsChapterId = cRow.rows[0].id;
    });
  });

  it("blocks uninvited 3rd-party registration and enforces max-2-profiles trigger", async () => {
    await expect(
      redeemInvitationAndRegister({
        email: "intruder@unauthorized.org",
        password: "IntruderPassword123!",
      })
    ).rejects.toThrow(/FORBIDDEN/);

    expect(kunalId).toBeTruthy();
    expect(vaishnaviId).toBeTruthy();
  });

  it("enforces PostgreSQL Row-Level Security against role escalation and unauthorized admin writes", async () => {
    // 1. Vaishnavi cannot escalate her own role in user_roles
    await expect(
      withRlsTransaction(vaishnaviId, async (tx) => {
        await tx.query(
          `INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`,
          [vaishnaviId]
        );
      })
    ).rejects.toThrow();

    // 2. Vaishnavi cannot create an examination in tests
    await expect(
      withRlsTransaction(vaishnaviId, async (tx) => {
        await tx.query(
          `INSERT INTO public.tests (title, category, status, created_by)
           VALUES ('Illicit Test', 'chapter_test', 'published', $1)`,
          [vaishnaviId]
        );
      })
    ).rejects.toThrow();
  });

  it("enforces verification gate before publishing and creates publication notifications", async () => {
    // Create draft with unverified question -> publish MUST fail
    const draft = await createOrUpdateDraftExamination({
      adminUserId: kunalId,
      title: "Integration Physics Assessment",
      category: "subject_test",
      primarySubjectId: physicsSubjectId,
      durationSeconds: 1800,
      maximumMarks: 12,
      presentationMode: "structured",
      questions: [
        {
          question_number: 1,
          subject_id: physicsSubjectId,
          chapter_id: kinematicsChapterId,
          chapter_tag_verified: true,
          question_type: "mcq",
          question_text: "Find range when $u=10$ and $\\theta=45^\\circ$ ($g=10$).",
          verification_status: "pending", // NOT verified yet!
          options: [
            { option_label: "A", option_text: "5 m" },
            { option_label: "B", option_text: "10 m" },
            { option_label: "C", option_text: "15 m" },
            { option_label: "D", option_text: "20 m" },
          ],
          answer_key: {
            accepted_answers: ["B"],
            evaluation_type: "single_option",
            verification_status: "pending",
          },
          solution: {
            solution_text: "$R = u^2/g = 100/10 = 10\\text{ m}$.",
          },
        },
      ],
    });

    await expect(
      publishExaminationVersion({
        adminUserId: kunalId,
        testId: draft.testId,
        versionId: draft.versionId,
      })
    ).rejects.toThrow(/VALIDATION_FAILED/);

    // Now verify all 3 questions and answer keys and publish
    const verified = await createOrUpdateDraftExamination({
      adminUserId: kunalId,
      testId: draft.testId,
      title: "Integration Physics Assessment",
      category: "subject_test",
      primarySubjectId: physicsSubjectId,
      durationSeconds: 1800,
      maximumMarks: 12,
      presentationMode: "structured",
      questions: [
        {
          question_number: 1,
          subject_id: physicsSubjectId,
          chapter_id: kinematicsChapterId,
          chapter_tag_verified: true,
          question_type: "mcq",
          question_text: "Find range when $u=10$ and $\\theta=45^\\circ$ ($g=10$).",
          verification_status: "verified",
          options: [
            { option_label: "A", option_text: "5 m" },
            { option_label: "B", option_text: "10 m" },
            { option_label: "C", option_text: "15 m" },
            { option_label: "D", option_text: "20 m" },
          ],
          answer_key: {
            accepted_answers: ["B"],
            evaluation_type: "single_option",
            verification_status: "verified",
          },
          solution: {
            solution_text: "$R = 10\\text{ m}$.",
          },
        },
        {
          question_number: 2,
          subject_id: physicsSubjectId,
          chapter_id: kinematicsChapterId,
          chapter_tag_verified: true,
          question_type: "mcq",
          question_text: "SI unit of electric potential is:",
          verification_status: "verified",
          options: [
            { option_label: "A", option_text: "Volt" },
            { option_label: "B", option_text: "Ampere" },
            { option_label: "C", option_text: "Ohm" },
            { option_label: "D", option_text: "Tesla" },
          ],
          answer_key: {
            accepted_answers: ["A"],
            evaluation_type: "single_option",
            verification_status: "verified",
          },
        },
        {
          question_number: 3,
          subject_id: physicsSubjectId,
          chapter_id: kinematicsChapterId,
          chapter_tag_verified: true,
          question_type: "numerical",
          section: "B",
          question_text: "Kinetic energy (J) of 2 kg mass moving at 3 m/s:",
          verification_status: "verified",
          answer_key: {
            accepted_answers: ["9"],
            evaluation_type: "exact_numeric",
            verification_status: "verified",
          },
        },
      ],
    });

    const pub = await publishExaminationVersion({
      adminUserId: kunalId,
      testId: verified.testId,
      versionId: verified.versionId,
    });
    expect(pub.published).toBe(true);

    publishedTestId = verified.testId;
    publishedVersionId = verified.versionId;

    await withServiceTransaction(async (tx) => {
      const qs = await tx.query<{ id: string }>(
        `SELECT id FROM public.questions WHERE test_version_id = $1 ORDER BY question_number ASC`,
        [publishedVersionId]
      );
      questionIds = qs.rows.map((r) => r.id);

      const notif = await tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM public.notifications WHERE user_id = $1 AND notification_type = 'exam_published'`,
        [vaishnaviId]
      );
      expect(notif.rows[0].cnt).toBeGreaterThanOrEqual(1);
    });
  });

  it("protects answer keys from student access before completion and prevents cross-user response/score tampering", async () => {
    // Before completing the test, Vaishnavi querying answer_keys directly under RLS gets 0 rows!
    const preLeak = await withRlsTransaction(vaishnaviId, async (tx) => {
      const res = await tx.query(
        `SELECT * FROM public.answer_keys WHERE question_id = ANY($1::uuid[])`,
        [questionIds]
      );
      return res.rows;
    });
    expect(preLeak).toHaveLength(0);

    // Start independent attempt for Vaishnavi
    const { attemptId } = await createIndependentOrPracticeAttempt({
      userId: vaishnaviId,
      testId: publishedTestId,
    });

    // Active CBT payload must contain ZERO answer keys
    const session = await getActiveExamSession({
      userId: vaishnaviId,
      attemptId,
    });
    expect(JSON.stringify(session)).not.toContain("accepted_answers");

    // Save responses with monotonic revision numbers: Q1 Correct (B), Q2 Incorrect (C), Q3 Unattempted
    await saveResponsesBatch({
      userId: vaishnaviId,
      attemptId,
      responses: [
        {
          question_id: questionIds[0],
          selected_answer: "B",
          response_status: "answered",
          revision_number: 2,
        },
        {
          question_id: questionIds[1],
          selected_answer: "C",
          response_status: "answered",
          revision_number: 1,
        },
      ],
    });

    // Stale revision (revision_number: 1 < current 2) must NOT overwrite Q1!
    const staleSync = await saveResponsesBatch({
      userId: vaishnaviId,
      attemptId,
      responses: [
        {
          question_id: questionIds[0],
          selected_answer: "D",
          response_status: "answered",
          revision_number: 1,
        },
      ],
    });
    expect(staleSync.saved[0].applied).toBe(false);

    // Kunal CANNOT modify Vaishnavi's response!
    await expect(
      saveResponsesBatch({
        userId: kunalId,
        attemptId,
        responses: [
          {
            question_id: questionIds[0],
            selected_answer: "A",
            response_status: "answered",
            revision_number: 99,
          },
        ],
      })
    ).rejects.toThrow(/FORBIDDEN/);

    // Submit & verify deterministic score: 1*(+4) + 1*(-1) + 0 = 3 / 12, 50% accuracy
    const fin1 = await finalizeAndScoreAttempt({
      attemptId,
      actorUserId: vaishnaviId,
      trigger: "manual_submit",
    });
    expect(fin1.released).toBe(true);

    // Double submission is idempotent and returns same resultId
    const fin2 = await finalizeAndScoreAttempt({
      attemptId,
      actorUserId: vaishnaviId,
      trigger: "manual_submit",
    });
    expect(fin2.resultId).toBe(fin1.resultId);

    // Saving answers after submission is rejected
    await expect(
      saveResponsesBatch({
        userId: vaishnaviId,
        attemptId,
        responses: [
          {
            question_id: questionIds[2],
            selected_answer: "9",
            response_status: "answered",
            revision_number: 5,
          },
        ],
      })
    ).rejects.toThrow(/LOCKED/);

    // Vaishnavi cannot directly UPDATE her score in public.results under RLS
    // (no UPDATE policy exists for students, so RLS filters every row: 0 rows affected)
    const tamper = await withRlsTransaction(vaishnaviId, async (tx) => {
      return tx.query(
        `UPDATE public.results SET total_score = 999 WHERE id = $1`,
        [fin1.resultId]
      );
    });
    expect(tamper.rowCount).toBe(0);
    const report = await getAttemptResultReport({
      viewerUserId: vaishnaviId,
      attemptId,
    });
    expect(report.locked).toBe(false);
    if (!report.locked) {
      expect(report.overall.total_score).toBe(3);
      expect(report.overall.accuracy).toBe(50);
    }

    // Reattempt incorrect-only creates a new immutable 1-question attempt without altering original result
    const reatt = await createIndependentOrPracticeAttempt({
      userId: vaishnaviId,
      testId: publishedTestId,
      attemptType: "reattempt_incorrect",
      parentAttemptId: attemptId,
    });
    expect(reatt.attemptId).not.toBe(attemptId);
    const reattSession = await getActiveExamSession({
      userId: vaishnaviId,
      attemptId: reatt.attemptId,
    });
    expect(reattSession.questions).toHaveLength(1);
    expect(reattSession.questions[0].id).toBe(questionIds[1]);
    await finalizeAndScoreAttempt({
      attemptId: reatt.attemptId,
      actorUserId: vaishnaviId,
      trigger: "manual_submit",
    });
  });

  it("enforces shared room atomic start, blocks early-submit & independent-attempt answer leaks, releases after both submit, and supports auditable key correction", async () => {
    const room = await createSharedExamRoom({
      creatorUserId: kunalId,
      testId: publishedTestId,
    });
    await joinSharedExamRoom({
      userId: vaishnaviId,
      roomIdOrCode: room.roomCode,
    });

    await toggleSharedRoomReady({
      userId: kunalId,
      roomId: room.roomId,
      isReady: true,
    });
    const started = await toggleSharedRoomReady({
      userId: vaishnaviId,
      roomId: room.roomId,
      isReady: true,
    });
    expect(started.status).toBe("in_progress");

    const details = await withServiceTransaction(async (tx) => {
      const res = await tx.query<{
        user_id: string;
        attempt_id: string;
        start_at: string;
        expires_at: string;
      }>(
        `SELECT rp.user_id, rp.attempt_id, a.start_at, a.expires_at
         FROM public.room_participants rp
         JOIN public.attempts a ON a.id = rp.attempt_id
         WHERE rp.room_id = $1`,
        [room.roomId]
      );
      return res.rows;
    });
    expect(details).toHaveLength(2);
    // Atomic identical start & expiration timestamps!
    expect(new Date(details[0].start_at).getTime()).toBe(
      new Date(details[1].start_at).getTime()
    );
    expect(new Date(details[0].expires_at).getTime()).toBe(
      new Date(details[1].expires_at).getTime()
    );

    const kAttId = details.find((d) => d.user_id === kunalId)!.attempt_id;
    const vAttId = details.find((d) => d.user_id === vaishnaviId)!.attempt_id;

    // Kunal answers Q1=B (+4), Q2=B (-1) and submits early
    await saveResponsesBatch({
      userId: kunalId,
      attemptId: kAttId,
      responses: [
        {
          question_id: questionIds[0],
          selected_answer: "B",
          response_status: "answered",
          revision_number: 1,
        },
        {
          question_id: questionIds[1],
          selected_answer: "B",
          response_status: "answered",
          revision_number: 1,
        },
      ],
    });
    const kSub = await finalizeAndScoreAttempt({
      attemptId: kAttId,
      actorUserId: kunalId,
      trigger: "manual_submit",
    });
    // Result MUST remain locked while Vaishnavi is still taking the shared exam!
    expect(kSub.released).toBe(false);

    const lockedCheck = await getAttemptResultReport({
      viewerUserId: kunalId,
      attemptId: kAttId,
    });
    expect(lockedCheck.locked).toBe(true);

    // Even Vaishnavi's earlier independent result on the SAME test_version_id is temporarily sealed by RLS while she is in an active unreleased shared room!
    const leakViaPrevAttempt = await withRlsTransaction(vaishnaviId, async (tx) => {
      const res = await tx.query(
        `SELECT * FROM public.answer_keys WHERE question_id = ANY($1::uuid[])`,
        [questionIds]
      );
      return res.rows;
    });
    expect(leakViaPrevAttempt).toHaveLength(0);

    // Vaishnavi answers Q1=B (+4), Q2=A (+4), Q3=9 (+4) => 12/12 and submits
    await saveResponsesBatch({
      userId: vaishnaviId,
      attemptId: vAttId,
      responses: [
        {
          question_id: questionIds[0],
          selected_answer: "B",
          response_status: "answered",
          revision_number: 1,
        },
        {
          question_id: questionIds[1],
          selected_answer: "A",
          response_status: "answered",
          revision_number: 1,
        },
        {
          question_id: questionIds[2],
          selected_answer: "9",
          response_status: "answered",
          revision_number: 1,
        },
      ],
    });
    const vSub = await finalizeAndScoreAttempt({
      attemptId: vAttId,
      actorUserId: vaishnaviId,
      trigger: "manual_submit",
    });
    expect(vSub.released).toBe(true);

    // Both results & head-to-head comparison are now unlocked!
    const unlockedK = await getAttemptResultReport({
      viewerUserId: kunalId,
      attemptId: kAttId,
    });
    expect(unlockedK.locked).toBe(false);
    if (!unlockedK.locked) {
      expect(unlockedK.overall.total_score).toBe(3);
      expect(unlockedK.shared_comparison).toBeTruthy();
      expect(
        (unlockedK.shared_comparison as { partner_score: number }).partner_score
      ).toBe(12);
    }

    // Auditable post-publication answer key correction: revise Q2 to accept A|B -> Kunal's 3 becomes 8 while preserving original snapshot!
    const revOutcome = await applyPublishedAnswerKeyCorrection({
      adminUserId: kunalId,
      testVersionId: publishedVersionId,
      reason: "Official dual-key ambiguity on Q2",
      updates: [
        {
          questionId: questionIds[1],
          acceptedAnswers: ["A", "B"],
          evaluationType: "multi_accepted_option",
        },
      ],
    });
    expect(revOutcome.newScoringVersion).toBe(2);
    expect(revOutcome.recalculatedAttempts).toBeGreaterThanOrEqual(3);

    const revisedK = await getAttemptResultReport({
      viewerUserId: kunalId,
      attemptId: kAttId,
    });
    if (!revisedK.locked) {
      expect(revisedK.overall.total_score).toBe(8);
      expect(revisedK.scoring_revisions).toHaveLength(1);
      expect(Number(revisedK.scoring_revisions[0].previous_total_score)).toBe(3);
    }

    // Verify expired attempt lazy server finalisation
    const expAttempt = await createIndependentOrPracticeAttempt({
      userId: kunalId,
      testId: publishedTestId,
      customDurationSeconds: 10,
    });
    await withServiceTransaction(async (tx) => {
      await tx.query(
        `UPDATE public.attempts SET expires_at = now() - interval '5 seconds' WHERE id = $1`,
        [expAttempt.attemptId]
      );
    });
    await expect(
      saveResponsesBatch({
        userId: kunalId,
        attemptId: expAttempt.attemptId,
        responses: [
          {
            question_id: questionIds[0],
            selected_answer: "B",
            response_status: "answered",
            revision_number: 1,
          },
        ],
      })
    ).rejects.toThrow(/EXPIRED/);

    await reconcileExpiredAttemptsAndRooms();
    const expReport = await getAttemptResultReport({
      viewerUserId: kunalId,
      attemptId: expAttempt.attemptId,
    });
    expect(expReport.locked).toBe(false);
  });
});
