import { withRlsTransaction } from "@/lib/db/postgres";
import {
  calculateISTStreak,
  classifyChapterPerformance,
  diagnosePreparationWeaknesses,
} from "@/lib/engine/scoring";
import {
  DEFAULT_CANDIDATE_POPULATION,
  DEFAULT_OVERALL_300_REFERENCE,
  estimateMarksForTargetPercentile,
  type StudentTargetsMap,
} from "@/lib/engine/percentile";
import { shouldSeedDevFixtures } from "@/lib/env";
import { reconcileExpiredAttemptsAndRooms } from "@/lib/services/exam-service";
import {
  DEFAULT_HEATMAP_THRESHOLDS,
  type AttemptType,
  type ExamMode,
  type HeatmapThresholds,
  type StudentSlug,
  type SubjectCode,
  type TestCategory,
} from "@/lib/types";

export interface StudentOverviewStats {
  user_id: string;
  display_name: string;
  student_slug: StudentSlug | null;
  avatar_url: string | null;
  latest_full_mock_score: number | null;
  latest_full_mock_max: number | null;
  personal_best_full_mock: number | null;
  average_full_mock_score: number | null;
  overall_accuracy: number;
  total_completed_attempts: number;
  unique_tests_completed: number;
  total_exam_time_seconds: number;
  current_streak: number;
  longest_streak: number;
  highest_subject: {
    subject_name: string;
    score: number;
    maximum_marks: number;
  } | null;
  weekly_attempt_count: number;
  // Estimated JEE Main Percentile & AIR metrics (fresh full-syllabus first attempts for PB)
  latest_estimated_percentile: number | null;
  best_estimated_percentile: number | null;
  latest_estimated_air: number | null;
  best_estimated_air: number | null;
  average_estimated_percentile: number | null;
  physics_percentile: number | null;
  chemistry_percentile: number | null;
  mathematics_percentile: number | null;
  percentile_improvement: number | null;
  rank_improvement: number | null;
  target_percentile: number | null;
  target_air: number | null;
  marks_for_target_percentile: number | null;
  assumed_candidate_population: number;
}

const analyticsCache = new Map<
  string,
  { expiresAt: number; promise: Promise<Awaited<ReturnType<typeof computeDashboardAndAnalyticsData>>> }
>();
const ANALYTICS_CACHE_TTL_MS = 20_000;

export function invalidateAnalyticsCache(userId?: string): void {
  if (userId) {
    analyticsCache.delete(userId);
  } else {
    analyticsCache.clear();
  }
}

export async function getDashboardAndAnalyticsData(viewerUserId: string) {
  const now = Date.now();
  const cached = analyticsCache.get(viewerUserId);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }

  const promise = computeDashboardAndAnalyticsData(viewerUserId).catch((err) => {
    analyticsCache.delete(viewerUserId);
    throw err;
  });
  analyticsCache.set(viewerUserId, {
    expiresAt: now + ANALYTICS_CACHE_TTL_MS,
    promise,
  });
  return promise;
}

async function computeDashboardAndAnalyticsData(viewerUserId: string) {
  await reconcileExpiredAttemptsAndRooms();

  return withRlsTransaction(viewerUserId, async (tx) => {
    const isProd =
      process.env.NODE_ENV === "production" && !shouldSeedDevFixtures();

    const settingsRes = await tx.query<{
      jee_exam_target_date: string | null;
      jee_exam_label: string;
      qualifying_streak_min_questions: number;
      qualifying_streak_min_duration_seconds: number;
      heatmap_thresholds: HeatmapThresholds;
      revision_intervals_days: number[];
      assumed_candidate_population?: number | null;
      student_targets?: StudentTargetsMap | null;
    }>(`SELECT * FROM public.platform_settings WHERE id = 1`);
    const settings = settingsRes.rows[0] ?? {
      jee_exam_target_date: null,
      jee_exam_label: "JEE Main Target Examination",
      qualifying_streak_min_questions: 5,
      qualifying_streak_min_duration_seconds: 60,
      heatmap_thresholds: DEFAULT_HEATMAP_THRESHOLDS,
      revision_intervals_days: [1, 3, 7, 14],
      assumed_candidate_population: DEFAULT_CANDIDATE_POPULATION,
      student_targets: {},
    };
    const assumedPopulation =
      Number(settings.assumed_candidate_population) || DEFAULT_CANDIDATE_POPULATION;
    const studentTargets = (settings.student_targets ?? {}) as StudentTargetsMap;

    const profilesRes = await tx.query<{
      id: string;
      display_name: string;
      student_slug: StudentSlug | null;
      avatar_url: string | null;
    }>(
      `SELECT id, display_name, student_slug, avatar_url
       FROM public.profiles
       WHERE is_active = true
       ORDER BY CASE WHEN student_slug = 'kunal' THEN 0 ELSE 1 END, display_name ASC`
    );

    // Load all released results across both students (strictly filtered by RLS!)
    const releasedAttemptsRes = await tx.query<{
      attempt_id: string;
      user_id: string;
      display_name: string;
      student_slug: StudentSlug | null;
      test_id: string;
      test_title: string;
      test_category: TestCategory;
      is_dev_fixture: boolean;
      test_version_id: string;
      version_number: number;
      room_id: string | null;
      attempt_number: number;
      attempt_type: AttemptType;
      exam_mode: ExamMode;
      submitted_at: string;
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
      result_id: string;
      estimated_percentile: string | number | null;
      estimated_air: number | null;
      subject_percentiles: Partial<Record<SubjectCode, number | null>> | null;
      percentile_dataset_name: string | null;
      percentile_dataset_version: number | null;
      assumed_candidate_population: number | null;
      percentile_confidence: string | null;
      is_practice_estimate: boolean | null;
    }>(
      `SELECT a.id AS attempt_id,
              a.user_id,
              p.display_name,
              p.student_slug,
              t.id AS test_id,
              t.title AS test_title,
              t.category AS test_category,
              t.is_dev_fixture,
              tv.id AS test_version_id,
              tv.version_number,
              a.room_id,
              a.attempt_number,
              a.attempt_type,
              a.exam_mode,
              COALESCE(a.submitted_at, r.calculated_at) AS submitted_at,
              r.total_score,
              r.maximum_marks,
              r.score_percentage,
              r.correct_count,
              r.incorrect_count,
              r.unattempted_count,
              r.negative_marks_lost,
              r.attempt_rate,
              r.accuracy,
              r.elapsed_seconds,
              r.active_question_seconds,
              r.id AS result_id,
              r.estimated_percentile,
              r.estimated_air,
              r.subject_percentiles,
              r.percentile_dataset_name,
              r.percentile_dataset_version,
              r.assumed_candidate_population,
              r.percentile_confidence,
              r.is_practice_estimate
       FROM public.results r
       JOIN public.attempts a ON a.id = r.attempt_id
       JOIN public.profiles p ON p.id = a.user_id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE r.released_at IS NOT NULL
         AND ($1::boolean = false OR t.is_dev_fixture = false)
       ORDER BY COALESCE(a.submitted_at, r.calculated_at) ASC`,
      [isProd]
    );

    const allAttempts = releasedAttemptsRes.rows.map((r) => ({
      ...r,
      total_score: Number(r.total_score),
      maximum_marks: Number(r.maximum_marks),
      score_percentage: Number(r.score_percentage),
      negative_marks_lost: Number(r.negative_marks_lost),
      attempt_rate: Number(r.attempt_rate),
      accuracy: Number(r.accuracy),
      total_questions:
        r.correct_count + r.incorrect_count + r.unattempted_count,
      estimated_percentile:
        r.estimated_percentile !== null && r.estimated_percentile !== undefined
          ? Number(r.estimated_percentile)
          : null,
      estimated_air:
        r.estimated_air !== null && r.estimated_air !== undefined
          ? Number(r.estimated_air)
          : null,
      subject_percentiles: (r.subject_percentiles ?? {}) as Partial<
        Record<SubjectCode, number | null>
      >,
      percentile_dataset_name: r.percentile_dataset_name ?? null,
      percentile_dataset_version: r.percentile_dataset_version ?? null,
      assumed_candidate_population:
        Number(r.assumed_candidate_population) || assumedPopulation,
      percentile_confidence: r.percentile_confidence ?? "unavailable",
      is_practice_estimate: Boolean(r.is_practice_estimate),
    }));

    const resultIds = allAttempts.map((a) => a.result_id);

    const subjResultsRes =
      resultIds.length > 0
        ? await tx.query<{
            result_id: string;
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
             WHERE sr.result_id = ANY($1::uuid[])`,
            [resultIds]
          )
        : { rows: [] };

    const subjByResultId = new Map<string, typeof subjResultsRes.rows>();
    for (const sr of subjResultsRes.rows) {
      const list = subjByResultId.get(sr.result_id) ?? [];
      list.push(sr);
      subjByResultId.set(sr.result_id, list);
    }

    // Build side-by-side student cards
    const sevenDaysAgoMs = Date.now() - 7 * 86_400_000;

    const studentCards: StudentOverviewStats[] = profilesRes.rows.map((prof) => {
      const mine = allAttempts.filter((a) => a.user_id === prof.id);
      const fullMocks = mine.filter(
        (a) =>
          a.test_category === "full_mock" &&
          (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
      );
      const latestMock =
        fullMocks.length > 0 ? fullMocks[fullMocks.length - 1] : null;
      const pbMock =
        fullMocks.length > 0
          ? fullMocks.reduce(
              (best, cur) => (cur.total_score > best ? cur.total_score : best),
              fullMocks[0].total_score
            )
          : null;
      const avgMock =
        fullMocks.length > 0
          ? Math.round(
              (fullMocks.reduce((s, c) => s + c.total_score, 0) /
                fullMocks.length) *
                10
            ) / 10
          : null;

      const totalCorrect = mine.reduce((s, c) => s + c.correct_count, 0);
      const totalIncorrect = mine.reduce((s, c) => s + c.incorrect_count, 0);
      const overallAcc =
        totalCorrect + totalIncorrect > 0
          ? Math.round(
              (totalCorrect / (totalCorrect + totalIncorrect)) * 1000
            ) / 10
          : 0;

      const uniqueTests = new Set(mine.map((a) => a.test_id)).size;
      const totalTime = mine.reduce((s, c) => s + c.elapsed_seconds, 0);
      const weeklyCount = mine.filter(
        (a) => new Date(a.submitted_at).getTime() >= sevenDaysAgoMs
      ).length;

      const streak = calculateISTStreak(
        mine.map((m) => ({
          submitted_at: m.submitted_at,
          total_questions: m.total_questions,
          elapsed_seconds: m.elapsed_seconds,
        })),
        {
          minQuestions: settings.qualifying_streak_min_questions,
          minDurationSeconds: settings.qualifying_streak_min_duration_seconds,
        }
      );

      let highestSubj: StudentOverviewStats["highest_subject"] = null;
      for (const att of fullMocks.length > 0 ? fullMocks : mine) {
        const srs = subjByResultId.get(att.result_id) ?? [];
        for (const sr of srs) {
          const sc = Number(sr.score);
          if (!highestSubj || sc > highestSubj.score) {
            highestSubj = {
              subject_name: sr.subject_name,
              score: sc,
              maximum_marks: Number(sr.maximum_marks),
            };
          }
        }
      }

      // Eligible full-syllabus mocks with percentile estimates
      const fullMockPercentiles = fullMocks.filter(
        (a) => a.estimated_percentile !== null
      );
      // Personal best overall percentile MUST come from eligible full-syllabus FIRST attempts only
      const freshFullMockPercentiles = fullMockPercentiles.filter(
        (a) => a.attempt_type === "initial" && a.attempt_number === 1
      );
      const latestPercMock =
        fullMockPercentiles.length > 0
          ? fullMockPercentiles[fullMockPercentiles.length - 1]
          : null;
      const prevPercMock =
        fullMockPercentiles.length > 1
          ? fullMockPercentiles[fullMockPercentiles.length - 2]
          : null;

      const bestFreshPerc =
        freshFullMockPercentiles.length > 0
          ? freshFullMockPercentiles.reduce(
              (best, cur) =>
                (cur.estimated_percentile ?? -1) > best
                  ? (cur.estimated_percentile ?? best)
                  : best,
              freshFullMockPercentiles[0].estimated_percentile ?? 0
            )
          : null;
      const bestFreshAir =
        freshFullMockPercentiles.length > 0
          ? freshFullMockPercentiles.reduce(
              (best, cur) =>
                cur.estimated_air !== null && cur.estimated_air < best
                  ? cur.estimated_air
                  : best,
              freshFullMockPercentiles[0].estimated_air ?? assumedPopulation
            )
          : null;
      const avgPerc =
        fullMockPercentiles.length > 0
          ? fullMockPercentiles.reduce(
              (s, c) => s + (c.estimated_percentile ?? 0),
              0
            ) / fullMockPercentiles.length
          : null;

      const percImprovement =
        latestPercMock?.estimated_percentile !== null &&
        latestPercMock?.estimated_percentile !== undefined &&
        prevPercMock?.estimated_percentile !== null &&
        prevPercMock?.estimated_percentile !== undefined
          ? latestPercMock.estimated_percentile - prevPercMock.estimated_percentile
          : null;

      // Rank improvement = Previous AIR - Current AIR (positive = improvement)
      const rankImprovement =
        latestPercMock?.estimated_air !== null &&
        latestPercMock?.estimated_air !== undefined &&
        prevPercMock?.estimated_air !== null &&
        prevPercMock?.estimated_air !== undefined
          ? prevPercMock.estimated_air - latestPercMock.estimated_air
          : null;

      const slugKey = prof.student_slug ?? "kunal";
      const targetCfg = studentTargets[slugKey] ?? {
        target_percentile: null,
        target_air: null,
      };
      const marksForTarget =
        targetCfg.target_percentile !== null &&
        targetCfg.target_percentile !== undefined
          ? estimateMarksForTargetPercentile(
              targetCfg.target_percentile,
              DEFAULT_OVERALL_300_REFERENCE
            )
          : null;

      return {
        user_id: prof.id,
        display_name: prof.display_name,
        student_slug: prof.student_slug,
        avatar_url: prof.avatar_url,
        latest_full_mock_score: latestMock?.total_score ?? null,
        latest_full_mock_max: latestMock?.maximum_marks ?? null,
        personal_best_full_mock: pbMock,
        average_full_mock_score: avgMock,
        overall_accuracy: overallAcc,
        total_completed_attempts: mine.length,
        unique_tests_completed: uniqueTests,
        total_exam_time_seconds: totalTime,
        current_streak: streak.currentStreak,
        longest_streak: streak.longestStreak,
        highest_subject: highestSubj,
        weekly_attempt_count: weeklyCount,
        latest_estimated_percentile: latestPercMock?.estimated_percentile ?? null,
        best_estimated_percentile: bestFreshPerc,
        latest_estimated_air: latestPercMock?.estimated_air ?? null,
        best_estimated_air: bestFreshAir,
        average_estimated_percentile: avgPerc,
        physics_percentile: latestPercMock?.subject_percentiles?.physics ?? null,
        chemistry_percentile:
          latestPercMock?.subject_percentiles?.chemistry ?? null,
        mathematics_percentile:
          latestPercMock?.subject_percentiles?.mathematics ?? null,
        percentile_improvement: percImprovement,
        rank_improvement: rankImprovement,
        target_percentile: targetCfg.target_percentile ?? null,
        target_air: targetCfg.target_air ?? null,
        marks_for_target_percentile: marksForTarget,
        assumed_candidate_population: assumedPopulation,
      };
    });

    // Verified Chapter-level heatmap & question type accuracy per student
    const qAnalyticsRes =
      resultIds.length > 0
        ? await tx.query<{
            user_id: string;
            subject_code: SubjectCode;
            subject_name: string;
            chapter_id: string | null;
            chapter_name: string | null;
            chapter_tag_verified: boolean;
            question_type: "mcq" | "numerical";
            correctness: string;
            marks_awarded: string | number;
            negative_marks: string | number;
            time_spent_seconds: number;
          }>(
            `SELECT a.user_id,
                    s.code AS subject_code,
                    s.name AS subject_name,
                    q.chapter_id,
                    c.name AS chapter_name,
                    q.chapter_tag_verified,
                    q.question_type,
                    qr.correctness,
                    qr.marks_awarded,
                    qr.negative_marks,
                    qr.time_spent_seconds
             FROM public.question_results qr
             JOIN public.results r ON r.id = qr.result_id
             JOIN public.attempts a ON a.id = r.attempt_id
             JOIN public.questions q ON q.id = qr.question_id
             JOIN public.subjects s ON s.id = q.subject_id
             LEFT JOIN public.chapters c ON c.id = q.chapter_id
             WHERE qr.result_id = ANY($1::uuid[])
               AND a.attempt_type IN ('initial', 'reattempt_full')`,
            [resultIds]
          )
        : { rows: [] };

    const chapterHeatmapByUser: Record<
      string,
      Array<{
        subject_code: SubjectCode;
        subject_name: string;
        chapter_name: string;
        is_verified_tag: boolean;
        correct: number;
        incorrect: number;
        unattempted: number;
        sampleSize: number;
        accuracy: number;
        attemptRate: number;
        band: string;
      }>
    > = {};

    const questionTypeStatsByUser: Record<
      string,
      {
        mcq_accuracy: number;
        numerical_accuracy: number;
        avg_seconds_correct: number;
        avg_seconds_incorrect: number;
        avg_seconds_unattempted: number;
      }
    > = {};

    for (const prof of profilesRes.rows) {
      const uRows = qAnalyticsRes.rows.filter((r) => r.user_id === prof.id);
      const chapAgg = new Map<
        string,
        {
          subject_code: SubjectCode;
          subject_name: string;
          chapter_name: string;
          is_verified: boolean;
          correct: number;
          incorrect: number;
          unattempted: number;
        }
      >();

      let mcqC = 0,
        mcqI = 0,
        numC = 0,
        numI = 0;
      let tCorr = 0,
        nCorr = 0,
        tInc = 0,
        nInc = 0,
        tUn = 0,
        nUn = 0;

      for (const row of uRows) {
        const verified = Boolean(row.chapter_tag_verified && row.chapter_name);
        const chapLabel = verified ? row.chapter_name! : "Unclassified";
        const key = `${row.subject_code}::${chapLabel}`;
        const cur = chapAgg.get(key) ?? {
          subject_code: row.subject_code,
          subject_name: row.subject_name,
          chapter_name: chapLabel,
          is_verified: verified,
          correct: 0,
          incorrect: 0,
          unattempted: 0,
        };

        const isPos =
          row.correctness === "correct" || row.correctness === "dropped_bonus";
        if (isPos) {
          cur.correct += 1;
          if (row.question_type === "mcq") mcqC += 1;
          else numC += 1;
          tCorr += row.time_spent_seconds;
          nCorr += 1;
        } else if (row.correctness === "incorrect") {
          cur.incorrect += 1;
          if (row.question_type === "mcq") mcqI += 1;
          else numI += 1;
          tInc += row.time_spent_seconds;
          nInc += 1;
        } else if (row.correctness === "unattempted") {
          cur.unattempted += 1;
          tUn += row.time_spent_seconds;
          nUn += 1;
        }
        chapAgg.set(key, cur);
      }

      chapterHeatmapByUser[prof.id] = Array.from(chapAgg.values()).map((c) => {
        const cls = classifyChapterPerformance({
          correct: c.correct,
          incorrect: c.incorrect,
          unattempted: c.unattempted,
          thresholds: settings.heatmap_thresholds ?? DEFAULT_HEATMAP_THRESHOLDS,
        });
        return {
          subject_code: c.subject_code,
          subject_name: c.subject_name,
          chapter_name: c.chapter_name,
          is_verified_tag: c.is_verified,
          correct: c.correct,
          incorrect: c.incorrect,
          unattempted: c.unattempted,
          sampleSize: cls.sampleSize,
          accuracy: cls.accuracy,
          attemptRate: cls.attemptRate,
          band: cls.band,
        };
      });

      questionTypeStatsByUser[prof.id] = {
        mcq_accuracy:
          mcqC + mcqI > 0 ? Math.round((mcqC / (mcqC + mcqI)) * 1000) / 10 : 0,
        numerical_accuracy:
          numC + numI > 0 ? Math.round((numC / (numC + numI)) * 1000) / 10 : 0,
        avg_seconds_correct: nCorr > 0 ? Math.round(tCorr / nCorr) : 0,
        avg_seconds_incorrect: nInc > 0 ? Math.round(tInc / nInc) : 0,
        avg_seconds_unattempted: nUn > 0 ? Math.round(tUn / nUn) : 0,
      };
    }

    // Active Shared Room, Upcoming Scheduled Tests, Announcements, Pending Tests & Due Revisions
    const activeRoomsRes = await tx.query<{
      id: string;
      room_code: string;
      status: string;
      test_title: string;
      created_at: string;
    }>(
      `SELECT er.id, er.room_code, er.status, t.title AS test_title, er.created_at
       FROM public.exam_rooms er
       JOIN public.test_versions tv ON tv.id = er.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE er.status IN ('waiting', 'ready', 'countdown', 'in_progress', 'awaiting_partner_submission')
       ORDER BY er.created_at DESC
       LIMIT 3`
    );

    const upcomingRes = await tx.query<{
      id: string;
      test_id: string | null;
      title: string;
      event_category: string;
      duration_minutes: number;
      scheduled_at: string;
    }>(
      `SELECT id, test_id, title, event_category, duration_minutes, scheduled_at
       FROM public.scheduled_tests
       WHERE scheduled_at >= now() - interval '6 hours'
       ORDER BY scheduled_at ASC
       LIMIT 6`
    );

    const announcementsRes = await tx.query<{
      id: string;
      title: string;
      content: string;
      priority: string;
      related_test_id: string | null;
      published_at: string;
      author_name: string;
    }>(
      `SELECT an.id, an.title, an.content, an.priority, an.related_test_id, an.published_at,
              p.display_name AS author_name
       FROM public.announcements an
       JOIN public.profiles p ON p.id = an.created_by
       ORDER BY an.published_at DESC
       LIMIT 5`
    );

    const pendingTestsRes = await tx.query<{
      id: string;
      title: string;
      category: TestCategory;
      difficulty: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
    }>(
      `SELECT t.id, t.title, t.category, t.difficulty,
              tv.duration_seconds, tv.maximum_marks, tv.total_questions
       FROM public.tests t
       JOIN public.test_versions tv ON tv.id = t.active_version_id
       WHERE t.status = 'published'
         AND ($2::boolean = false OR t.is_dev_fixture = false)
         AND NOT EXISTS (
           SELECT 1 FROM public.attempts a
           WHERE a.user_id = $1
             AND a.test_version_id = tv.id
             AND a.status <> 'in_progress'
         )
       ORDER BY t.created_at DESC
       LIMIT 6`,
      [viewerUserId, isProd]
    );

    const viewerMistakesRes = await tx.query<{
      due_count: number;
      repeated_count: number;
      total_open: number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE mastery_status <> 'mastered' AND (next_revision_at IS NULL OR next_revision_at <= now()))::int AS due_count,
         COUNT(*) FILTER (WHERE occurrence_count >= 2 AND mastery_status <> 'mastered')::int AS repeated_count,
         COUNT(*) FILTER (WHERE mastery_status <> 'mastered')::int AS total_open
       FROM public.mistake_notes
       WHERE user_id = $1`,
      [viewerUserId]
    );

    const targetsRes = await tx.query<{
      id: string;
      user_id: string;
      subject_id: string | null;
      subject_code: SubjectCode | null;
      subject_name: string | null;
      target_type: "subject" | "overall";
      target_score: string | number;
      maximum_marks: string | number;
    }>(
      `SELECT st.id, st.user_id, st.subject_id, s.code AS subject_code, s.name AS subject_name,
              st.target_type, st.target_score, st.maximum_marks
       FROM public.study_targets st
       LEFT JOIN public.subjects s ON s.id = st.subject_id
       ORDER BY st.target_type ASC, s.display_order ASC`
    );

    const achievementsRes = await tx.query<{
      user_id: string;
      achievement_key: string;
      title: string;
      description: string;
      unlocked_at: string;
    }>(
      `SELECT user_id, achievement_key, title, description, unlocked_at
       FROM public.user_achievements
       ORDER BY unlocked_at DESC`
    );

    // Build Head-to-Head summary strictly on comparable attempts:
    // Priority 1 (default competitive dataset per Section 17): First-attempt shared full mocks,
    // plus full breakdown across all shared rooms and first-attempt comparable exams.
    const kunalProfile = profilesRes.rows.find((p) => p.student_slug === "kunal") ?? profilesRes.rows[0];
    const vaishProfile =
      profilesRes.rows.find((p) => p.student_slug === "vaishnavi") ??
      profilesRes.rows.find((p) => p.id !== kunalProfile?.id);

    let sharedWinsKunal = 0;
    let sharedWinsVaishnavi = 0;
    let sharedTies = 0;

    if (kunalProfile && vaishProfile) {
      const roomsMap = new Map<string, typeof allAttempts>();
      for (const att of allAttempts) {
        if (att.room_id) {
          const list = roomsMap.get(att.room_id) ?? [];
          list.push(att);
          roomsMap.set(att.room_id, list);
        }
      }
      for (const [, list] of roomsMap.entries()) {
        const kAtt = list.find((x) => x.user_id === kunalProfile.id);
        const vAtt = list.find((x) => x.user_id === vaishProfile.id);
        if (kAtt && vAtt) {
          if (kAtt.total_score > vAtt.total_score) sharedWinsKunal += 1;
          else if (vAtt.total_score > kAtt.total_score) sharedWinsVaishnavi += 1;
          else sharedTies += 1;
        }
      }
    }

    // Rule-based Weakness Diagnosis for viewer
    const viewerAttempts = allAttempts.filter((a) => a.user_id === viewerUserId);
    const viewerFullMocks = viewerAttempts.filter(
      (a) =>
        a.test_category === "full_mock" &&
        (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
    );
    const viewerCard = studentCards.find((s) => s.user_id === viewerUserId);
    const viewerHeatmap = (chapterHeatmapByUser[viewerUserId] ?? []).filter(
      (c) => c.is_verified_tag
    );

    const avgNegFullMock =
      viewerFullMocks.length > 0
        ? viewerFullMocks.reduce((s, c) => s + c.negative_marks_lost, 0) /
          viewerFullMocks.length
        : 0;
    const totalAttemptedQs = viewerAttempts.reduce(
      (s, c) => s + c.correct_count + c.incorrect_count,
      0
    );
    const totalActiveSecs = viewerAttempts.reduce(
      (s, c) => s + (c.active_question_seconds || c.elapsed_seconds),
      0
    );
    const overallAttemptRate =
      viewerAttempts.length > 0
        ? viewerAttempts.reduce((s, c) => s + c.attempt_rate, 0) /
          viewerAttempts.length
        : 0;

    const diagnosis = diagnosePreparationWeaknesses({
      overallAccuracy: viewerCard?.overall_accuracy ?? 0,
      overallAttemptRate,
      avgNegativeMarksPerFullMock: avgNegFullMock,
      avgSecondsPerAttemptedQuestion:
        totalAttemptedQs > 0 ? totalActiveSecs / totalAttemptedQs : 0,
      repeatedMistakeCount: viewerMistakesRes.rows[0]?.repeated_count ?? 0,
      frequentlyUnattemptedChapters: viewerHeatmap
        .filter((c) => c.sampleSize >= 3 && c.attemptRate < 40)
        .map((c) => c.chapter_name),
      recentFullMockScores: viewerFullMocks.map((m) => m.total_score),
    });

    return {
      settings,
      profiles: profilesRes.rows,
      student_cards: studentCards,
      attempts: allAttempts.map((a) => ({
        ...a,
        subjects: (subjByResultId.get(a.result_id) ?? []).map((sr) => ({
          subject_code: sr.subject_code,
          subject_name: sr.subject_name,
          score: Number(sr.score),
          maximum_marks: Number(sr.maximum_marks),
          accuracy: Number(sr.accuracy),
          negative_marks_lost: Number(sr.negative_marks_lost),
          time_spent: sr.time_spent,
        })),
      })),
      chapter_heatmap_by_user: chapterHeatmapByUser,
      question_type_stats_by_user: questionTypeStatsByUser,
      head_to_head: {
        kunal_name: kunalProfile?.display_name ?? "Kunal Phogat",
        vaishnavi_name: vaishProfile?.display_name ?? "Vaishnavi Jawak",
        kunal_wins: sharedWinsKunal,
        vaishnavi_wins: sharedWinsVaishnavi,
        ties: sharedTies,
      },
      active_rooms: activeRoomsRes.rows,
      upcoming_exams: upcomingRes.rows,
      announcements: announcementsRes.rows,
      pending_tests: pendingTestsRes.rows.map((t) => ({
        ...t,
        maximum_marks: Number(t.maximum_marks),
      })),
      viewer_mistake_summary: viewerMistakesRes.rows[0] ?? {
        due_count: 0,
        repeated_count: 0,
        total_open: 0,
      },
      study_targets: targetsRes.rows.map((t) => ({
        ...t,
        target_score: Number(t.target_score),
        maximum_marks: Number(t.maximum_marks),
      })),
      achievements: achievementsRes.rows,
      viewer_diagnosis: diagnosis,
    };
  });
}
