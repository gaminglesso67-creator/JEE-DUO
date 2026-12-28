import { describe, expect, it } from "vitest";
import {
  calculateComparableImprovement,
  calculateISTStreak,
  canReleaseSharedRoomResults,
  classifyChapterPerformance,
  computeQuestionActiveSecondsMap,
  estimateReferencePercentile,
  evaluateNumericalMatch,
  isAttemptExpired,
  scoreAttempt,
  scoreSingleQuestion,
  type ScorableAnswerKey,
  type ScorableQuestion,
  type ScorableResponse,
} from "@/lib/engine/scoring";
import { parseAnswerKeyInput } from "@/lib/services/admin-service";
import { parseQuestionsFromPageTexts } from "@/lib/pdf/pdf-client";
import { DEFAULT_JEE_MARKING_POLICY } from "@/lib/types";

describe("JEE Main Deterministic Marking Engine", () => {
  it("calculates exact JEE Main 75-question specification example (35C, 15I, 25U => 125/300, 70% acc)", () => {
    const questions: ScorableQuestion[] = [];
    const keys: ScorableAnswerKey[] = [];
    const responses: ScorableResponse[] = [];

    const subjects = ["phys", "chem", "math"];
    for (let i = 1; i <= 75; i++) {
      const qId = `q-${i}`;
      const subj = subjects[Math.floor((i - 1) / 25)];
      const isNum = (i - 1) % 25 >= 20;
      questions.push({
        id: qId,
        question_number: i,
        subject_id: subj,
        question_type: isNum ? "numerical" : "mcq",
      });
      keys.push({
        question_id: qId,
        accepted_answers: [isNum ? "42" : "B"],
        evaluation_type: isNum ? "exact_numeric" : "single_option",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "active",
      });

      if (i <= 35) {
        responses.push({
          question_id: qId,
          selected_answer: isNum ? "42" : "B",
          response_status: i % 5 === 0 ? "answered_and_marked_for_review" : "answered",
        });
      } else if (i <= 50) {
        responses.push({
          question_id: qId,
          selected_answer: isNum ? "99" : "A",
          response_status: "answered",
        });
      } else if (i <= 60) {
        // Marked for review WITHOUT answer -> must receive 0 marks (unattempted)
        responses.push({
          question_id: qId,
          selected_answer: null,
          response_status: "marked_for_review",
        });
      }
    }

    const summary = scoreAttempt({
      questions,
      answerKeys: keys,
      responses,
      policy: DEFAULT_JEE_MARKING_POLICY,
      elapsedSeconds: 9200,
    });

    expect(summary.total_score).toBe(125);
    expect(summary.maximum_marks).toBe(300);
    expect(summary.correct_count).toBe(35);
    expect(summary.incorrect_count).toBe(15);
    expect(summary.unattempted_count).toBe(25);
    expect(summary.negative_marks_lost).toBe(15);
    expect(summary.accuracy).toBe(70);
    expect(summary.attempt_rate).toBe(66.67);
    expect(summary.score_percentage).toBe(41.67);
    expect(summary.subject_results).toHaveLength(3);
  });

  it("applies negative marking (-1) to incorrect numerical-value questions and evaluates review states accurately", () => {
    const q: ScorableQuestion = {
      id: "num-1",
      question_number: 21,
      subject_id: "phys",
      question_type: "numerical",
    };
    const key: ScorableAnswerKey = {
      question_id: "num-1",
      accepted_answers: ["-9.8"],
      evaluation_type: "exact_numeric",
      tolerance: 0,
      rounding_rule: "none",
      dropped_status: "active",
    };

    const wrongRes = scoreSingleQuestion({
      question: q,
      key,
      response: {
        question_id: "num-1",
        selected_answer: "9.8",
        response_status: "answered",
      },
    });
    expect(wrongRes.correctness).toBe("incorrect");
    expect(wrongRes.marks_awarded).toBe(-1);
    expect(wrongRes.negative_marks).toBe(1);

    const reviewCorrectRes = scoreSingleQuestion({
      question: q,
      key,
      response: {
        question_id: "num-1",
        selected_answer: "-9.80",
        response_status: "answered_and_marked_for_review",
      },
    });
    expect(reviewCorrectRes.correctness).toBe("correct");
    expect(reviewCorrectRes.marks_awarded).toBe(4);

    const reviewEmptyRes = scoreSingleQuestion({
      question: q,
      key,
      response: {
        question_id: "num-1",
        selected_answer: "-9.8",
        response_status: "marked_for_review",
      },
    });
    expect(reviewEmptyRes.correctness).toBe("unattempted");
    expect(reviewEmptyRes.marks_awarded).toBe(0);
  });

  it("evaluates exact, rounded, explicit tolerance, negative, and multi-value numerical answers without arbitrary tolerance", () => {
    // Exact: 2.50 === 2.5, but 2.51 !== 2.5
    expect(
      evaluateNumericalMatch({
        studentRaw: "2.50",
        acceptedAnswers: ["2.5"],
        evaluationType: "exact_numeric",
        tolerance: 0,
        roundingRule: "none",
      })
    ).toBe(true);

    expect(
      evaluateNumericalMatch({
        studentRaw: "2.501",
        acceptedAnswers: ["2.5"],
        evaluationType: "exact_numeric",
        tolerance: 0,
        roundingRule: "none",
      })
    ).toBe(false);

    // Explicit tolerance ±0.05
    expect(
      evaluateNumericalMatch({
        studentRaw: "9.83",
        acceptedAnswers: ["9.8"],
        evaluationType: "tolerance_numeric",
        tolerance: 0.05,
        roundingRule: "none",
      })
    ).toBe(true);

    // Rounding to 2 decimals
    expect(
      evaluateNumericalMatch({
        studentRaw: "1.732",
        acceptedAnswers: ["1.73"],
        evaluationType: "rounded_numeric",
        tolerance: 0,
        roundingRule: "2_decimals",
      })
    ).toBe(true);

    // Multiple accepted numerical answers
    expect(
      evaluateNumericalMatch({
        studentRaw: "-12.5",
        acceptedAnswers: ["12.5", "-12.5"],
        evaluationType: "exact_numeric",
        tolerance: 0,
        roundingRule: "none",
      })
    ).toBe(true);
  });

  it("supports all three configurable dropped-question policies", () => {
    const q: ScorableQuestion = {
      id: "drop-q",
      question_number: 5,
      subject_id: "chem",
      question_type: "mcq",
    };

    // 1. Bonus to all
    const bonusAll = scoreSingleQuestion({
      question: q,
      key: {
        question_id: "drop-q",
        accepted_answers: [],
        evaluation_type: "dropped",
        tolerance: 0,
        roundingRule: "none",
        dropped_status: "dropped_bonus_all",
      } as unknown as ScorableAnswerKey,
      response: undefined,
    });
    expect(bonusAll.marks_awarded).toBe(4);
    expect(bonusAll.max_marks_contribution).toBe(4);

    // 2. Bonus only if attempted
    const bonusAttemptedUnatt = scoreSingleQuestion({
      question: q,
      key: {
        question_id: "drop-q",
        accepted_answers: [],
        evaluation_type: "dropped",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "dropped_bonus_attempted",
      },
      response: undefined,
    });
    expect(bonusAttemptedUnatt.marks_awarded).toBe(0);

    const bonusAttemptedDone = scoreSingleQuestion({
      question: q,
      key: {
        question_id: "drop-q",
        accepted_answers: [],
        evaluation_type: "dropped",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "dropped_bonus_attempted",
      },
      response: {
        question_id: "drop-q",
        selected_answer: "D",
        response_status: "answered",
      },
    });
    expect(bonusAttemptedDone.marks_awarded).toBe(4);

    // 3. Exclude from total maximum marks
    const excluded = scoreSingleQuestion({
      question: q,
      key: {
        question_id: "drop-q",
        accepted_answers: [],
        evaluation_type: "dropped",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "dropped_exclude",
      },
      response: {
        question_id: "drop-q",
        selected_answer: "A",
        response_status: "answered",
      },
    });
    expect(excluded.marks_awarded).toBe(0);
    expect(excluded.max_marks_contribution).toBe(0);
  });

  it("deduplicates overlapping active question-view intervals across multiple browser sessions", () => {
    const t0 = new Date("2026-12-28T10:00:00Z").getTime();
    const { perQuestionSeconds, totalActiveSeconds } =
      computeQuestionActiveSecondsMap([
        // Tab 1: 0s -> 30s on q1
        {
          question_id: "q1",
          started_at: new Date(t0).toISOString(),
          ended_at: new Date(t0 + 30_000).toISOString(),
        },
        // Overlapping Tab 2: 15s -> 45s on q1 (union should be 45s, NOT 60s!)
        {
          question_id: "q1",
          started_at: new Date(t0 + 15_000).toISOString(),
          ended_at: new Date(t0 + 45_000).toISOString(),
        },
      ]);

    expect(perQuestionSeconds.get("q1")).toBe(45);
    expect(totalActiveSeconds).toBe(45);
  });

  it("calculates comparable reattempt improvement while excluding subset practice attempts", () => {
    const imp = calculateComparableImprovement([
      {
        id: "a1",
        attempt_number: 1,
        attempt_type: "initial",
        total_score: 140,
        maximum_marks: 300,
        accuracy: 70,
        negative_marks_lost: 20,
        unattempted_count: 15,
        total_questions: 75,
        elapsed_seconds: 10000,
        submitted_at: "2026-12-20T10:00:00Z",
      },
      {
        id: "a2",
        attempt_number: 2,
        attempt_type: "reattempt_incorrect", // Subset practice -> must NOT skew full-paper score delta!
        total_score: 60,
        maximum_marks: 80,
        accuracy: 90,
        negative_marks_lost: 2,
        unattempted_count: 0,
        total_questions: 20,
        elapsed_seconds: 2000,
        submitted_at: "2026-12-21T10:00:00Z",
      },
      {
        id: "a3",
        attempt_number: 3,
        attempt_type: "reattempt_full",
        total_score: 185,
        maximum_marks: 300,
        accuracy: 82,
        negative_marks_lost: 11,
        unattempted_count: 10,
        total_questions: 75,
        elapsed_seconds: 9400,
        submitted_at: "2026-12-25T10:00:00Z",
      },
    ]);

    expect(imp).not.toBeNull();
    expect(imp!.latest_minus_first).toBe(45);
    expect(imp!.best_minus_first).toBe(45);
    expect(imp!.accuracy_improvement_pp).toBe(12);
    expect(imp!.negative_marks_reduction).toBe(9);
    expect(imp!.unanswered_reduction).toBe(5);
  });

  it("calculates Asia/Kolkata daily streaks accurately and filters trivial attempts", () => {
    const streak = calculateISTStreak(
      [
        // Dec 26 23:30 IST (= Dec 26 18:00 UTC)
        {
          submitted_at: "2026-12-26T18:00:00Z",
          total_questions: 25,
          elapsed_seconds: 1800,
        },
        // Dec 27 00:30 IST (= Dec 26 19:00 UTC -> next IST calendar day!)
        {
          submitted_at: "2026-12-26T19:00:00Z",
          total_questions: 75,
          elapsed_seconds: 9000,
        },
        // Dec 28 14:00 IST (= Dec 28 08:30 UTC)
        {
          submitted_at: "2026-12-28T08:30:00Z",
          total_questions: 15,
          elapsed_seconds: 900,
        },
        // Trivial 2-question attempt on Dec 24 -> ignored
        {
          submitted_at: "2026-12-24T08:00:00Z",
          total_questions: 2,
          elapsed_seconds: 15,
        },
      ],
      {
        minQuestions: 5,
        minDurationSeconds: 60,
        referenceNow: new Date("2026-12-28T13:00:00Z"),
      }
    );

    expect(streak.currentStreak).toBe(3);
    expect(streak.longestStreak).toBe(3);
  });

  it("enforces timer expiration, shared room release rules, sample-size heatmap guards, and answer-key validation", () => {
    const now = new Date("2026-12-28T12:00:00Z").getTime();
    expect(isAttemptExpired("2026-12-28T11:59:59Z", now)).toBe(true);
    expect(isAttemptExpired("2026-12-28T12:05:00Z", now)).toBe(false);

    // Shared room stays locked when only 1 of 2 submitted and deadline hasn't expired
    expect(
      canReleaseSharedRoomResults(
        [
          { submission_status: "submitted" },
          { submission_status: "in_progress" },
        ],
        "2026-12-28T13:00:00Z",
        now
      )
    ).toBe(false);

    // Shared room unlocks when both submitted
    expect(
      canReleaseSharedRoomResults(
        [
          { submission_status: "submitted" },
          { submission_status: "submitted" },
        ],
        "2026-12-28T13:00:00Z",
        now
      )
    ).toBe(true);

    // Shared room unlocks after room expiration even if partner abandoned
    expect(
      canReleaseSharedRoomResults(
        [
          { submission_status: "submitted" },
          { submission_status: "in_progress" },
        ],
        "2026-12-28T11:55:00Z",
        now
      )
    ).toBe(true);

    // Heatmap guard: 2/2 (100%) must NOT be classified as 'mastered' when min_sample_size is 5
    const smallSample = classifyChapterPerformance({
      correct: 2,
      incorrect: 0,
      unattempted: 0,
    });
    expect(smallSample.band).toBe("insufficient_evidence");

    // Reference percentile returns null unless administrator provides dataset
    expect(estimateReferencePercentile(180, 300, null)).toBeNull();

    // Answer key parser flags missing, duplicated, and type-inconsistent entries
    const parsedKey = parseAnswerKeyInput({
      format: "csv",
      rawContent: "1,B\n1,C\n2,XYZ",
      expectedQuestions: [
        { question_number: 1, question_type: "mcq" },
        { question_number: 2, question_type: "numerical" },
        { question_number: 3, question_type: "mcq" },
      ],
    });
    expect(parsedKey.entries[1].warnings.join(" ")).toContain("Duplicate");
    expect(parsedKey.entries[2].warnings.join(" ")).toContain("non-numeric");
    expect(parsedKey.globalWarnings.join(" ")).toContain("Missing answer key for Question #3");

    // PDF text segmentation flags incomplete options as uncertain without inventing options
    const pdfDrafts = parseQuestionsFromPageTexts([
      {
        page: 1,
        text: "PHYSICS\n1. Find acceleration of block.\n(A) 2 m/s^2  (B) 4 m/s^2",
      },
    ]);
    expect(pdfDrafts).toHaveLength(1);
    expect(pdfDrafts[0].uncertain).toBe(true);
    expect(pdfDrafts[0].options.filter((o) => o.option_text.length > 0)).toHaveLength(2);
  });
});
