import {
  DEFAULT_HEATMAP_THRESHOLDS,
  DEFAULT_JEE_MARKING_POLICY,
  type AttemptType,
  type DroppedStatus,
  type EvaluationType,
  type HeatmapThresholds,
  type MarkingPolicy,
  type PercentileReferenceDataset,
  type QuestionType,
  type ResponseStatus,
  type RoundingRule,
  type SubjectCode,
} from "@/lib/types";
import { toISTDateKey } from "@/lib/utils";

/* ============================================================================
   1. Precise Numerical Parsing & Comparison (Avoids IEEE-754 drift)
   ============================================================================ */

const NUMERIC_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

export function parseStrictNumericAnswer(
  raw: string | null | undefined,
  options?: { allowNegative?: boolean; allowDecimal?: boolean }
): number | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!trimmed || !NUMERIC_PATTERN.test(trimmed)) return null;

  const allowNegative = options?.allowNegative ?? true;
  const allowDecimal = options?.allowDecimal ?? true;

  if (!allowNegative && trimmed.startsWith("-")) {
    return null;
  }
  if (!allowDecimal && trimmed.includes(".")) {
    return null;
  }

  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return null;
  // Normalize -0 to 0
  return Object.is(parsed, -0) ? 0 : parsed;
}

export function applyRoundingRule(value: number, rule: RoundingRule): number {
  const decimalsMap: Record<RoundingRule, number | null> = {
    none: null,
    nearest_integer: 0,
    "1_decimal": 1,
    "2_decimals": 2,
    "3_decimals": 3,
  };
  const places = decimalsMap[rule];
  if (places === null) return value;
  const factor = Math.pow(10, places);
  // Half-away-from-zero standard mathematical rounding with epsilon guard for decimal representation
  const sign = value < 0 ? -1 : 1;
  const absRounded = Math.round((Math.abs(value) + 1e-12) * factor) / factor;
  const result = sign * absRounded;
  return Object.is(result, -0) ? 0 : result;
}

/**
 * Exact scaled integer comparison up to 6 decimal places so `0.1 + 0.2` or `9.80` vs `9.8`
 * never suffers floating-point inaccuracy, and zero unconfigured tolerance is ever introduced.
 */
function toMicroUnits(val: number): bigint {
  return BigInt(Math.round(val * 1_000_000));
}

export function evaluateNumericalMatch(params: {
  studentRaw: string;
  acceptedAnswers: string[];
  evaluationType: EvaluationType;
  tolerance: number;
  roundingRule: RoundingRule;
  allowNegative?: boolean;
  allowDecimal?: boolean;
}): boolean {
  const studentVal = parseStrictNumericAnswer(params.studentRaw, {
    allowNegative: params.allowNegative ?? true,
    allowDecimal: params.allowDecimal ?? true,
  });
  if (studentVal === null) return false;
  if (!params.acceptedAnswers || params.acceptedAnswers.length === 0) return false;

  const effectiveRounding: RoundingRule =
    params.evaluationType === "rounded_numeric" && params.roundingRule === "none"
      ? "2_decimals"
      : params.roundingRule;

  const studentComparable =
    params.evaluationType === "rounded_numeric" || effectiveRounding !== "none"
      ? applyRoundingRule(studentVal, effectiveRounding)
      : studentVal;

  const studentMicro = toMicroUnits(studentComparable);
  const toleranceMicro =
    params.evaluationType === "tolerance_numeric"
      ? toMicroUnits(Math.max(0, params.tolerance))
      : BigInt(0);

  for (const acceptedRaw of params.acceptedAnswers) {
    // Support explicit range syntax "min..max" if admin enters official NTA range
    if (acceptedRaw.includes("..")) {
      const [minStr, maxStr] = acceptedRaw.split("..");
      const minVal = parseStrictNumericAnswer(minStr);
      const maxVal = parseStrictNumericAnswer(maxStr);
      if (minVal !== null && maxVal !== null) {
        const lo = toMicroUnits(Math.min(minVal, maxVal));
        const hi = toMicroUnits(Math.max(minVal, maxVal));
        if (studentMicro >= lo && studentMicro <= hi) {
          return true;
        }
      }
      continue;
    }

    const acceptedVal = parseStrictNumericAnswer(acceptedRaw);
    if (acceptedVal === null) continue;

    const acceptedComparable =
      params.evaluationType === "rounded_numeric" || effectiveRounding !== "none"
        ? applyRoundingRule(acceptedVal, effectiveRounding)
        : acceptedVal;

    const acceptedMicro = toMicroUnits(acceptedComparable);
    const diff =
      studentMicro >= acceptedMicro
        ? studentMicro - acceptedMicro
        : acceptedMicro - studentMicro;

    if (diff <= toleranceMicro) {
      return true;
    }
  }

  return false;
}

/* ============================================================================
   2. Deterministic JEE Main Question & Attempt Marking Engine
   ============================================================================ */

export interface ScorableQuestion {
  id: string;
  question_number: number;
  subject_id: string;
  subject_code?: SubjectCode;
  subject_name?: string;
  chapter_id?: string | null;
  chapter_name?: string | null;
  chapter_tag_verified?: boolean;
  question_type: QuestionType;
  positive_marks?: number | null;
  negative_marks?: number | null;
}

export interface ScorableAnswerKey {
  question_id: string;
  accepted_answers: string[];
  evaluation_type: EvaluationType;
  tolerance: number;
  rounding_rule: RoundingRule;
  allow_negative?: boolean;
  allow_decimal?: boolean;
  dropped_status: DroppedStatus;
}

export interface ScorableResponse {
  question_id: string;
  selected_answer: string | null;
  response_status: ResponseStatus;
}

export type QuestionCorrectness =
  | "correct"
  | "incorrect"
  | "unattempted"
  | "dropped_bonus"
  | "dropped_excluded";

export interface EvaluatedQuestionResult {
  question_id: string;
  subject_id: string;
  selected_answer: string | null;
  is_attempted: boolean;
  correctness: QuestionCorrectness;
  marks_awarded: number;
  negative_marks: number;
  max_marks_contribution: number;
  time_spent_seconds: number;
}

export interface EvaluatedSubjectSummary {
  subject_id: string;
  score: number;
  maximum_marks: number;
  correct_count: number;
  incorrect_count: number;
  unattempted_count: number;
  negative_marks_lost: number;
  accuracy: number;
  time_spent: number;
}

export interface EvaluatedAttemptSummary {
  total_score: number;
  maximum_marks: number;
  score_percentage: number;
  correct_count: number;
  incorrect_count: number;
  unattempted_count: number;
  attempted_count: number;
  negative_marks_lost: number;
  attempt_rate: number;
  accuracy: number;
  elapsed_seconds: number;
  active_question_seconds: number;
  question_results: EvaluatedQuestionResult[];
  subject_results: EvaluatedSubjectSummary[];
}

/**
 * NTA CBT Rule (Section 10):
 * - "Answered" and "Answered and marked for review" MUST be evaluated normally.
 * - "Not visited", "Not answered", and "Marked for review without answer" receive 0 marks (unattempted).
 */
export function isResponseAttempted(
  response: ScorableResponse | undefined
): boolean {
  if (!response) return false;
  if (
    response.response_status !== "answered" &&
    response.response_status !== "answered_and_marked_for_review"
  ) {
    return false;
  }
  return (
    response.selected_answer !== null &&
    response.selected_answer !== undefined &&
    response.selected_answer.trim().length > 0
  );
}

function round2(n: number): number {
  const val = Math.round((n + Number.EPSILON) * 100) / 100;
  return Object.is(val, -0) ? 0 : val;
}

export function resolveEffectiveDroppedStatus(
  key: ScorableAnswerKey | undefined,
  policy: MarkingPolicy
): DroppedStatus {
  if (!key) return "active";
  if (key.dropped_status !== "active") return key.dropped_status;
  if (key.evaluation_type === "dropped") {
    if (policy.dropped_policy === "full_marks_if_attempted") {
      return "dropped_bonus_attempted";
    }
    if (policy.dropped_policy === "exclude_from_total") {
      return "dropped_exclude";
    }
    return "dropped_bonus_all";
  }
  return "active";
}

export function scoreSingleQuestion(params: {
  question: ScorableQuestion;
  key: ScorableAnswerKey | undefined;
  response: ScorableResponse | undefined;
  policy?: MarkingPolicy;
  timeSpentSeconds?: number;
}): EvaluatedQuestionResult {
  const policy = params.policy ?? DEFAULT_JEE_MARKING_POLICY;
  const rule =
    params.question.question_type === "mcq" ? policy.mcq : policy.numerical;

  const posMarks =
    params.question.positive_marks !== null &&
    params.question.positive_marks !== undefined
      ? Number(params.question.positive_marks)
      : rule.correct;

  // rule.incorrect is typically -1; store negative_marks magnitude as positive number lost, and delta as signed
  const rawIncorrect =
    params.question.negative_marks !== null &&
    params.question.negative_marks !== undefined
      ? -Math.abs(Number(params.question.negative_marks))
      : rule.incorrect <= 0
      ? rule.incorrect
      : -rule.incorrect;

  const unattemptedMarks = rule.unattempted ?? 0;
  const attempted = isResponseAttempted(params.response);
  const selected = attempted ? params.response!.selected_answer!.trim() : null;
  const timeSpent = Math.max(0, Math.floor(params.timeSpentSeconds ?? 0));

  const droppedStatus = resolveEffectiveDroppedStatus(params.key, policy);

  if (droppedStatus === "dropped_exclude") {
    return {
      question_id: params.question.id,
      subject_id: params.question.subject_id,
      selected_answer: selected,
      is_attempted: false,
      correctness: "dropped_excluded",
      marks_awarded: 0,
      negative_marks: 0,
      max_marks_contribution: 0,
      time_spent_seconds: timeSpent,
    };
  }

  if (droppedStatus === "dropped_bonus_all") {
    return {
      question_id: params.question.id,
      subject_id: params.question.subject_id,
      selected_answer: selected,
      is_attempted: attempted,
      correctness: "dropped_bonus",
      marks_awarded: posMarks,
      negative_marks: 0,
      max_marks_contribution: posMarks,
      time_spent_seconds: timeSpent,
    };
  }

  if (droppedStatus === "dropped_bonus_attempted") {
    return {
      question_id: params.question.id,
      subject_id: params.question.subject_id,
      selected_answer: selected,
      is_attempted: attempted,
      correctness: attempted ? "dropped_bonus" : "unattempted",
      marks_awarded: attempted ? posMarks : 0,
      negative_marks: 0,
      max_marks_contribution: posMarks,
      time_spent_seconds: timeSpent,
    };
  }

  if (!attempted || selected === null) {
    return {
      question_id: params.question.id,
      subject_id: params.question.subject_id,
      selected_answer: null,
      is_attempted: false,
      correctness: "unattempted",
      marks_awarded: unattemptedMarks,
      negative_marks: 0,
      max_marks_contribution: posMarks,
      time_spent_seconds: timeSpent,
    };
  }

  let isCorrect = false;
  const key = params.key;
  if (key && Array.isArray(key.accepted_answers) && key.accepted_answers.length > 0) {
    if (params.question.question_type === "mcq") {
      const normalizedSelected = selected.toUpperCase();
      const acceptedUpper = key.accepted_answers.map((a) =>
        String(a).trim().toUpperCase()
      );
      isCorrect = acceptedUpper.includes(normalizedSelected);
    } else {
      const evalType: EvaluationType =
        key.evaluation_type === "single_option" ||
        key.evaluation_type === "multi_accepted_option"
          ? "exact_numeric"
          : key.evaluation_type;

      isCorrect = evaluateNumericalMatch({
        studentRaw: selected,
        acceptedAnswers: key.accepted_answers.map(String),
        evaluationType: evalType,
        tolerance: Number(key.tolerance ?? 0),
        roundingRule: key.rounding_rule ?? "none",
        allowNegative: key.allow_negative ?? true,
        allowDecimal: key.allow_decimal ?? true,
      });
    }
  }

  if (isCorrect) {
    return {
      question_id: params.question.id,
      subject_id: params.question.subject_id,
      selected_answer: selected,
      is_attempted: true,
      correctness: "correct",
      marks_awarded: posMarks,
      negative_marks: 0,
      max_marks_contribution: posMarks,
      time_spent_seconds: timeSpent,
    };
  }

  return {
    question_id: params.question.id,
    subject_id: params.question.subject_id,
    selected_answer: selected,
    is_attempted: true,
    correctness: "incorrect",
    marks_awarded: rawIncorrect,
    negative_marks: Math.abs(rawIncorrect),
    max_marks_contribution: posMarks,
    time_spent_seconds: timeSpent,
  };
}

/* ============================================================================
   3. Interval-Union Active Question Time Deduplication (Section 18)
   Prevents double-counting overlapping browser tabs/sessions!
   ============================================================================ */

export interface RawTimeInterval {
  question_id: string;
  started_at: string | Date | number;
  ended_at: string | Date | number;
}

export function mergeIntervalsSeconds(
  intervals: Array<{ startMs: number; endMs: number }>
): number {
  const valid = intervals
    .filter(
      (iv) =>
        Number.isFinite(iv.startMs) &&
        Number.isFinite(iv.endMs) &&
        iv.endMs > iv.startMs
    )
    .sort((a, b) => a.startMs - b.startMs);

  if (valid.length === 0) return 0;

  let totalMs = 0;
  let curStart = valid[0].startMs;
  let curEnd = valid[0].endMs;

  for (let i = 1; i < valid.length; i++) {
    const next = valid[i];
    if (next.startMs <= curEnd) {
      curEnd = Math.max(curEnd, next.endMs);
    } else {
      totalMs += curEnd - curStart;
      curStart = next.startMs;
      curEnd = next.endMs;
    }
  }
  totalMs += curEnd - curStart;

  return Math.round(totalMs / 1000);
}

export function computeQuestionActiveSecondsMap(
  events: RawTimeInterval[],
  bounds?: { attemptStartMs?: number; attemptEndMs?: number }
): {
  perQuestionSeconds: Map<string, number>;
  totalActiveSeconds: number;
} {
  const byQuestion = new Map<string, Array<{ startMs: number; endMs: number }>>();
  const allIntervals: Array<{ startMs: number; endMs: number }> = [];

  for (const ev of events) {
    let startMs = new Date(ev.started_at).getTime();
    let endMs = new Date(ev.ended_at).getTime();
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    if (bounds?.attemptStartMs !== undefined) {
      startMs = Math.max(startMs, bounds.attemptStartMs);
    }
    if (bounds?.attemptEndMs !== undefined) {
      endMs = Math.min(endMs, bounds.attemptEndMs);
    }
    if (endMs <= startMs) continue;

    const list = byQuestion.get(ev.question_id) ?? [];
    list.push({ startMs, endMs });
    byQuestion.set(ev.question_id, list);
    allIntervals.push({ startMs, endMs });
  }

  const perQuestionSeconds = new Map<string, number>();
  for (const [qid, list] of byQuestion.entries()) {
    perQuestionSeconds.set(qid, mergeIntervalsSeconds(list));
  }

  return {
    perQuestionSeconds,
    totalActiveSeconds: mergeIntervalsSeconds(allIntervals),
  };
}

export function scoreAttempt(params: {
  questions: ScorableQuestion[];
  answerKeys: Map<string, ScorableAnswerKey> | ScorableAnswerKey[];
  responses: Map<string, ScorableResponse> | ScorableResponse[];
  policy?: MarkingPolicy;
  timeEvents?: RawTimeInterval[];
  elapsedSeconds?: number;
  attemptBounds?: { attemptStartMs?: number; attemptEndMs?: number };
}): EvaluatedAttemptSummary {
  const policy = params.policy ?? DEFAULT_JEE_MARKING_POLICY;
  const keyMap =
    params.answerKeys instanceof Map
      ? params.answerKeys
      : new Map(params.answerKeys.map((k) => [k.question_id, k]));

  const respMap =
    params.responses instanceof Map
      ? params.responses
      : new Map(params.responses.map((r) => [r.question_id, r]));

  const { perQuestionSeconds, totalActiveSeconds } =
    computeQuestionActiveSecondsMap(params.timeEvents ?? [], params.attemptBounds);

  const questionResults: EvaluatedQuestionResult[] = [];
  const subjectAgg = new Map<
    string,
    {
      score: number;
      maximum_marks: number;
      correct_count: number;
      incorrect_count: number;
      unattempted_count: number;
      negative_marks_lost: number;
      time_spent: number;
    }
  >();

  let totalScore = 0;
  let maxMarks = 0;
  let correctCount = 0;
  let incorrectCount = 0;
  let unattemptedCount = 0;
  let negativeLost = 0;

  for (const q of params.questions) {
    const qRes = scoreSingleQuestion({
      question: q,
      key: keyMap.get(q.id),
      response: respMap.get(q.id),
      policy,
      timeSpentSeconds: perQuestionSeconds.get(q.id) ?? 0,
    });
    questionResults.push(qRes);

    totalScore += qRes.marks_awarded;
    maxMarks += qRes.max_marks_contribution;
    negativeLost += qRes.negative_marks;

    const isPositiveOutcome =
      qRes.correctness === "correct" || qRes.correctness === "dropped_bonus";
    const isNegativeOutcome = qRes.correctness === "incorrect";
    const isUnattemptedOutcome = qRes.correctness === "unattempted";

    if (isPositiveOutcome) correctCount += 1;
    else if (isNegativeOutcome) incorrectCount += 1;
    else if (isUnattemptedOutcome) unattemptedCount += 1;

    const sub = subjectAgg.get(q.subject_id) ?? {
      score: 0,
      maximum_marks: 0,
      correct_count: 0,
      incorrect_count: 0,
      unattempted_count: 0,
      negative_marks_lost: 0,
      time_spent: 0,
    };

    sub.score += qRes.marks_awarded;
    sub.maximum_marks += qRes.max_marks_contribution;
    if (isPositiveOutcome) sub.correct_count += 1;
    else if (isNegativeOutcome) sub.incorrect_count += 1;
    else if (isUnattemptedOutcome) sub.unattempted_count += 1;
    sub.negative_marks_lost += qRes.negative_marks;
    sub.time_spent += qRes.time_spent_seconds;

    subjectAgg.set(q.subject_id, sub);
  }

  const effectiveQuestionTotal =
    correctCount + incorrectCount + unattemptedCount;
  // For accuracy: Correct answers / Attempted questions * 100
  // Note: dropped_bonus_all unattempted questions count toward correct_count in bonus marks,
  // while attempted count for accuracy uses actual attempted items (or correct+incorrect when bonus applies)
  const gradedAttemptedCount = questionResults.filter(
    (qr) =>
      qr.correctness === "correct" ||
      qr.correctness === "incorrect" ||
      (qr.correctness === "dropped_bonus" && qr.is_attempted)
  ).length;
  const gradedCorrectCount = questionResults.filter(
    (qr) =>
      qr.correctness === "correct" ||
      (qr.correctness === "dropped_bonus" && qr.is_attempted)
  ).length;

  const accuracy =
    gradedAttemptedCount > 0
      ? round2((gradedCorrectCount / gradedAttemptedCount) * 100)
      : 0;

  const actualAttemptedCount = questionResults.filter(
    (qr) => qr.is_attempted
  ).length;

  const attemptRate =
    effectiveQuestionTotal > 0
      ? round2((actualAttemptedCount / effectiveQuestionTotal) * 100)
      : 0;

  const scorePercentage =
    maxMarks > 0 ? round2((totalScore / maxMarks) * 100) : 0;

  const subjectResults: EvaluatedSubjectSummary[] = [];
  for (const [subject_id, agg] of subjectAgg.entries()) {
    const subAttempted = agg.correct_count + agg.incorrect_count;
    const subAcc =
      subAttempted > 0 ? round2((agg.correct_count / subAttempted) * 100) : 0;
    subjectResults.push({
      subject_id,
      score: round2(agg.score),
      maximum_marks: round2(agg.maximum_marks),
      correct_count: agg.correct_count,
      incorrect_count: agg.incorrect_count,
      unattempted_count: agg.unattempted_count,
      negative_marks_lost: round2(agg.negative_marks_lost),
      accuracy: subAcc,
      time_spent: agg.time_spent,
    });
  }

  return {
    total_score: round2(totalScore),
    maximum_marks: round2(maxMarks),
    score_percentage: scorePercentage,
    correct_count: correctCount,
    incorrect_count: incorrectCount,
    unattempted_count: unattemptedCount,
    attempted_count: actualAttemptedCount,
    negative_marks_lost: round2(negativeLost),
    attempt_rate: attemptRate,
    accuracy,
    elapsed_seconds: Math.max(0, Math.floor(params.elapsedSeconds ?? 0)),
    active_question_seconds: totalActiveSeconds,
    question_results: questionResults,
    subject_results: subjectResults,
  };
}

/* ============================================================================
   4. Shared Room Release, Expiration, Streaks, Reattempts & Heatmap Rules
   ============================================================================ */

export function isAttemptExpired(
  expiresAt: string | Date,
  nowMs: number = Date.now()
): boolean {
  return nowMs >= new Date(expiresAt).getTime();
}

export function canReleaseSharedRoomResults(
  participants: Array<{
    submission_status: "not_started" | "in_progress" | "submitted" | "auto_submitted";
  }>,
  roomExpiresAt: string | Date | null,
  nowMs: number = Date.now()
): boolean {
  if (participants.length < 2) return false;
  const allSubmitted = participants.every(
    (p) =>
      p.submission_status === "submitted" ||
      p.submission_status === "auto_submitted"
  );
  if (allSubmitted) return true;
  if (roomExpiresAt && nowMs >= new Date(roomExpiresAt).getTime()) {
    return true;
  }
  return false;
}

export interface ComparableAttemptMetricInput {
  id: string;
  attempt_number: number;
  attempt_type: AttemptType;
  total_score: number;
  maximum_marks: number;
  accuracy: number;
  negative_marks_lost: number;
  unattempted_count: number;
  total_questions: number;
  elapsed_seconds: number;
  submitted_at: string;
}

/**
 * Calculates improvement strictly across full-paper comparable attempts
 * (`initial` and `reattempt_full`), never mixing subset practice attempts
 * with full-paper raw scores (Section 16).
 */
export function calculateComparableImprovement(
  attempts: ComparableAttemptMetricInput[]
) {
  const comparable = attempts
    .filter(
      (a) => a.attempt_type === "initial" || a.attempt_type === "reattempt_full"
    )
    .sort((a, b) => a.attempt_number - b.attempt_number);

  if (comparable.length < 2) {
    return null;
  }

  const first = comparable[0];
  const latest = comparable[comparable.length - 1];
  let best = comparable[0];
  for (const item of comparable) {
    if (item.total_score > best.total_score) {
      best = item;
    }
  }

  const firstAvgTime =
    first.total_questions > 0 ? first.elapsed_seconds / first.total_questions : 0;
  const latestAvgTime =
    latest.total_questions > 0
      ? latest.elapsed_seconds / latest.total_questions
      : 0;

  return {
    first_score: first.total_score,
    latest_score: latest.total_score,
    best_score: best.total_score,
    latest_minus_first: round2(latest.total_score - first.total_score),
    best_minus_first: round2(best.total_score - first.total_score),
    accuracy_improvement_pp: round2(latest.accuracy - first.accuracy),
    negative_marks_reduction: round2(
      first.negative_marks_lost - latest.negative_marks_lost
    ),
    unanswered_reduction: first.unattempted_count - latest.unattempted_count,
    avg_time_per_question_delta_sec: round2(firstAvgTime - latestAvgTime),
  };
}

/**
 * Calculates daily testing streak in Asia/Kolkata calendar dates (Section 22).
 * Filters out trivial attempts below configured question/duration thresholds.
 */
export function calculateISTStreak(
  completedAttempts: Array<{
    submitted_at: string | Date;
    total_questions: number;
    elapsed_seconds: number;
  }>,
  rules: {
    minQuestions?: number;
    minDurationSeconds?: number;
    referenceNow?: Date;
  } = {}
): {
  currentStreak: number;
  longestStreak: number;
  qualifyingDates: string[];
} {
  const minQ = rules.minQuestions ?? 5;
  const minDur = rules.minDurationSeconds ?? 60;
  const now = rules.referenceNow ?? new Date();

  const dateSet = new Set<string>();
  for (const att of completedAttempts) {
    if (att.total_questions >= minQ && att.elapsed_seconds >= minDur) {
      dateSet.add(toISTDateKey(att.submitted_at));
    }
  }

  const sortedDates = Array.from(dateSet).sort();
  if (sortedDates.length === 0) {
    return { currentStreak: 0, longestStreak: 0, qualifyingDates: [] };
  }

  const dayIndex = (yyyyMmDd: string): number => {
    const [y, m, d] = yyyyMmDd.split("-").map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  };

  let longest = 1;
  let running = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    const diff = dayIndex(sortedDates[i]) - dayIndex(sortedDates[i - 1]);
    if (diff === 1) {
      running += 1;
      if (running > longest) longest = running;
    } else if (diff > 1) {
      running = 1;
    }
  }

  const todayKey = toISTDateKey(now);
  const todayIdx = dayIndex(todayKey);
  const lastIdx = dayIndex(sortedDates[sortedDates.length - 1]);

  if (todayIdx - lastIdx > 1) {
    return {
      currentStreak: 0,
      longestStreak: longest,
      qualifyingDates: sortedDates,
    };
  }

  let current = 1;
  for (let i = sortedDates.length - 1; i > 0; i--) {
    if (dayIndex(sortedDates[i]) - dayIndex(sortedDates[i - 1]) === 1) {
      current += 1;
    } else {
      break;
    }
  }

  return {
    currentStreak: current,
    longestStreak: longest,
    qualifyingDates: sortedDates,
  };
}

export type ChapterBand =
  | "insufficient_evidence"
  | "critical"
  | "weak"
  | "developing"
  | "strong"
  | "mastered";

export function classifyChapterPerformance(params: {
  correct: number;
  incorrect: number;
  unattempted: number;
  thresholds?: HeatmapThresholds;
}): {
  sampleSize: number;
  attempted: number;
  accuracy: number;
  attemptRate: number;
  band: ChapterBand;
} {
  const t = params.thresholds ?? DEFAULT_HEATMAP_THRESHOLDS;
  const sampleSize = params.correct + params.incorrect + params.unattempted;
  const attempted = params.correct + params.incorrect;
  const accuracy = attempted > 0 ? round2((params.correct / attempted) * 100) : 0;
  const attemptRate =
    sampleSize > 0 ? round2((attempted / sampleSize) * 100) : 0;

  // Section 18: Do not label a chapter mastered based on 1-2 questions!
  if (sampleSize < t.min_sample_size || attempted === 0) {
    return {
      sampleSize,
      attempted,
      accuracy,
      attemptRate,
      band: "insufficient_evidence",
    };
  }

  let band: ChapterBand;
  if (accuracy < t.critical_below) band = "critical";
  else if (accuracy < t.weak_below) band = "weak";
  else if (accuracy < t.developing_below) band = "developing";
  else if (accuracy < t.strong_below) band = "strong";
  else band = "mastered";

  return { sampleSize, attempted, accuracy, attemptRate, band };
}

export interface DiagnosticFinding {
  code:
    | "low_accuracy"
    | "excessive_negative_marking"
    | "low_attempt_rate"
    | "slow_problem_solving"
    | "repeated_mistakes"
    | "unattempted_chapters"
    | "declining_performance";
  severity: "high" | "medium" | "info";
  title: string;
  evidence: string;
  recommendedAction: string;
}

/**
 * Transparent rule-based weakness diagnosis (Section 18).
 * Never claims psychological causes without student-supplied evidence.
 */
export function diagnosePreparationWeaknesses(input: {
  overallAccuracy: number;
  overallAttemptRate: number;
  avgNegativeMarksPerFullMock: number;
  avgSecondsPerAttemptedQuestion: number;
  repeatedMistakeCount: number;
  frequentlyUnattemptedChapters: string[];
  recentFullMockScores: number[];
}): DiagnosticFinding[] {
  const findings: DiagnosticFinding[] = [];

  if (input.overallAccuracy > 0 && input.overallAccuracy < 65) {
    findings.push({
      code: "low_accuracy",
      severity: input.overallAccuracy < 50 ? "high" : "medium",
      title: "Accuracy below target threshold",
      evidence: `Recorded accuracy across graded questions is ${input.overallAccuracy.toFixed(1)}% (target benchmark: ≥ 75%).`,
      recommendedAction:
        "Prioritise incorrect-question reattempts and verify elimination steps before committing to borderline MCQs.",
    });
  }

  if (input.avgNegativeMarksPerFullMock >= 15) {
    findings.push({
      code: "excessive_negative_marking",
      severity: input.avgNegativeMarksPerFullMock >= 25 ? "high" : "medium",
      title: "High negative-mark loss per mock",
      evidence: `An average of ${input.avgNegativeMarksPerFullMock.toFixed(1)} marks per full mock are lost to −1 penalties.`,
      recommendedAction:
        "Review mistakes tagged in your Mistake Notebook and leave low-confidence guesses unattempted.",
    });
  }

  if (input.overallAttemptRate > 0 && input.overallAttemptRate < 45) {
    findings.push({
      code: "low_attempt_rate",
      severity: "medium",
      title: "Low overall question attempt rate",
      evidence: `Only ${input.overallAttemptRate.toFixed(1)}% of available questions are being attempted.`,
      recommendedAction:
        "Use two-pass scanning in CBT mode: complete high-familiarity Section A items in the first 60 minutes.",
    });
  }

  if (input.avgSecondsPerAttemptedQuestion > 175) {
    findings.push({
      code: "slow_problem_solving",
      severity: "medium",
      title: "Above-par time per attempted question",
      evidence: `Average active time is ${Math.round(input.avgSecondsPerAttemptedQuestion)}s per attempted question (180m / 75Q budget is 144s).`,
      recommendedAction:
        "Mark lengthy derivations for review after 150 seconds and return during the final pass.",
    });
  }

  if (input.repeatedMistakeCount > 0) {
    findings.push({
      code: "repeated_mistakes",
      severity: input.repeatedMistakeCount >= 3 ? "high" : "medium",
      title: "Repeated errors on previously missed questions",
      evidence: `${input.repeatedMistakeCount} question(s) in your Mistake Notebook have been answered incorrectly across multiple attempts.`,
      recommendedAction:
        "Launch a Due-Revision session focusing on repeated mistakes and write a step-by-step personal note.",
    });
  }

  if (input.frequentlyUnattemptedChapters.length > 0) {
    findings.push({
      code: "unattempted_chapters",
      severity: "info",
      title: "Frequently unattempted verified chapters",
      evidence: `Over 60% of questions were left unattempted in: ${input.frequentlyUnattemptedChapters.slice(0, 4).join(", ")}.`,
      recommendedAction:
        "Schedule targeted chapter-wise practice tests on these syllabus units.",
    });
  }

  if (input.recentFullMockScores.length >= 3) {
    const n = input.recentFullMockScores.length;
    const s1 = input.recentFullMockScores[n - 3];
    const s2 = input.recentFullMockScores[n - 2];
    const s3 = input.recentFullMockScores[n - 1];
    if (s3 < s2 && s2 < s1 && s1 - s3 >= 15) {
      findings.push({
        code: "declining_performance",
        severity: "high",
        title: "Consecutive decline across last 3 full mocks",
        evidence: `Full mock score moved from ${s1} → ${s2} → ${s3} (−${(s1 - s3).toFixed(0)} marks).`,
        recommendedAction:
          "Pause new full mocks for 48 hours and complete an incorrect + unattempted consolidation session.",
      });
    }
  }

  return findings;
}

/**
 * Optional estimated national percentile strictly interpolated from an
 * administrator-supplied reference dataset (Section 14). Returns null if unconfigured.
 */
export function estimateReferencePercentile(
  rawScore: number,
  maxMarks: number,
  dataset: PercentileReferenceDataset | null | undefined
): { estimatedPercentile: number; datasetLabel: string } | null {
  if (!dataset || !Array.isArray(dataset.points) || dataset.points.length < 2) {
    return null;
  }
  if (maxMarks <= 0) return null;
  const normalized300 = (rawScore / maxMarks) * 300;
  const pts = [...dataset.points].sort((a, b) => a.score - b.score);

  if (normalized300 <= pts[0].score) {
    return {
      estimatedPercentile: round2(pts[0].percentile),
      datasetLabel: dataset.label,
    };
  }
  const last = pts[pts.length - 1];
  if (normalized300 >= last.score) {
    return {
      estimatedPercentile: round2(last.percentile),
      datasetLabel: dataset.label,
    };
  }

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (normalized300 >= a.score && normalized300 <= b.score) {
      const span = b.score - a.score;
      const ratio = span > 0 ? (normalized300 - a.score) / span : 0;
      const interp = a.percentile + ratio * (b.percentile - a.percentile);
      return {
        estimatedPercentile: Math.min(100, Math.max(0, round2(interp))),
        datasetLabel: dataset.label,
      };
    }
  }

  return null;
}
