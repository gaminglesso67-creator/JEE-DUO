import { withRlsTransaction, withServiceTransaction } from "@/lib/db/postgres";
import {
  scoreAttempt,
  type RawTimeInterval,
  type ScorableAnswerKey,
  type ScorableQuestion,
  type ScorableResponse,
} from "@/lib/engine/scoring";
import { dispatchNotification } from "@/lib/services/notifications";
import {
  DEFAULT_JEE_MARKING_POLICY,
  type DifficultyLevel,
  type DroppedStatus,
  type EvaluationType,
  type MarkingPolicy,
  type PresentationMode,
  type QuestionType,
  type RoundingRule,
  type TestCategory,
} from "@/lib/types";

/* ============================================================================
   1. Answer Key Parser & Duplicate / Inconsistency Validator (Section 8 Step 4)
   Accepts CSV, JSON, or line-based extracted PDF text.
   Never silently invents missing answers!
   ============================================================================ */

export interface ParsedAnswerKeyEntry {
  question_number: number;
  external_question_id?: string;
  accepted_answers: string[];
  evaluation_type: EvaluationType;
  tolerance: number;
  rounding_rule: RoundingRule;
  dropped_status: DroppedStatus;
  extracted_raw_answer: string;
  warnings: string[];
}

export function parseAnswerKeyInput(params: {
  format: "csv" | "json" | "text";
  rawContent: string;
  expectedQuestions?: Array<{
    question_number: number;
    question_type: QuestionType;
  }>;
}): {
  entries: ParsedAnswerKeyEntry[];
  globalWarnings: string[];
} {
  const entries: ParsedAnswerKeyEntry[] = [];
  const globalWarnings: string[] = [];
  const seenQNums = new Map<number, number>();
  const expectedMap = new Map(
    (params.expectedQuestions ?? []).map((q) => [
      q.question_number,
      q.question_type,
    ])
  );

  const normalizeEntry = (
    qNum: number,
    rawAns: string,
    extId?: string,
    explicitDropped?: boolean
  ): ParsedAnswerKeyEntry => {
    const warnings: string[] = [];
    const prevCount = seenQNums.get(qNum) ?? 0;
    if (prevCount > 0) {
      warnings.push(`Duplicate answer entry for Question #${qNum}`);
    }
    seenQNums.set(qNum, prevCount + 1);

    const trimmed = rawAns.trim();
    const isDropped =
      explicitDropped ||
      /^(drop|dropped|bonus|cancelled)$/i.test(trimmed);

    const expectedType = expectedMap.get(qNum);

    if (isDropped) {
      return {
        question_number: qNum,
        external_question_id: extId,
        accepted_answers: [],
        evaluation_type: "dropped",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "dropped_bonus_all",
        extracted_raw_answer: trimmed || "DROPPED",
        warnings,
      };
    }

    const tokens = trimmed
      .split(/[|;/]/)
      .map((t) => t.trim())
      .filter(Boolean);

    if (tokens.length === 0) {
      warnings.push(`Missing answer value for Question #${qNum}`);
    }

    const allMcqLetters =
      tokens.length > 0 && tokens.every((t) => /^[A-Da-d1-4]$/.test(t));

    // Convert NTA "1"/"2"/"3"/"4" option codes to A/B/C/D ONLY when question is explicitly MCQ
    const normalizedMcqTokens = tokens.map((t) => {
      if (/^[A-Da-d]$/.test(t)) return t.toUpperCase();
      if (expectedType === "mcq" && /^[1-4]$/.test(t)) {
        return ["A", "B", "C", "D"][Number(t) - 1];
      }
      return t;
    });

    const isMcq =
      expectedType === "mcq" ||
      (expectedType === undefined &&
        tokens.length > 0 &&
        tokens.every((t) => /^[A-Da-d]$/.test(t)));

    if (expectedType === "mcq" && !allMcqLetters && tokens.length > 0) {
      warnings.push(
        `Inconsistent answer "${trimmed}" for MCQ Question #${qNum} (expected A, B, C or D)`
      );
    }

    if (
      expectedType === "numerical" &&
      tokens.some((t) => !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:\.\.[+-]?(?:\d+\.?\d*|\.\d+))?$/.test(t))
    ) {
      warnings.push(
        `Inconsistent non-numeric answer "${trimmed}" for Numerical Question #${qNum}`
      );
    }

    const evalType: EvaluationType = isMcq
      ? normalizedMcqTokens.length > 1
        ? "multi_accepted_option"
        : "single_option"
      : "exact_numeric";

    return {
      question_number: qNum,
      external_question_id: extId,
      accepted_answers: isMcq ? normalizedMcqTokens : tokens,
      evaluation_type: evalType,
      tolerance: 0,
      rounding_rule: "none",
      dropped_status: "active",
      extracted_raw_answer: trimmed,
      warnings,
    };
  };

  if (params.format === "json") {
    try {
      const parsed = JSON.parse(params.rawContent);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.answers)
        ? parsed.answers
        : typeof parsed === "object" && parsed !== null
        ? Object.entries(parsed).map(([k, v]) => ({
            question_number: Number(k.replace(/\D+/g, "")),
            answer: v,
          }))
        : [];

      for (const item of arr) {
        const rawId =
          item.question_number ??
          item.question_id ??
          item.q ??
          item.number ??
          NaN;
        const qNum =
          typeof rawId === "string"
            ? Number(rawId.replace(/\D+/g, ""))
            : Number(rawId);
        if (!Number.isInteger(qNum) || qNum < 1) {
          globalWarnings.push(
            `Skipped JSON entry with invalid question_number: ${JSON.stringify(item)}`
          );
          continue;
        }
        const rawAns = Array.isArray(item.accepted_answers)
          ? item.accepted_answers.join("|")
          : String(item.answer ?? item.correct_answer ?? "");
        const extId =
          item.external_question_id ??
          (typeof item.question_id === "string" ? item.question_id : undefined);
        const entry = normalizeEntry(
          qNum,
          rawAns,
          extId,
          item.dropped === true
        );
        if (typeof item.tolerance === "number" && item.tolerance > 0) {
          entry.tolerance = item.tolerance;
          entry.evaluation_type = "tolerance_numeric";
        }
        entries.push(entry);
      }
    } catch (err) {
      globalWarnings.push(
        `Invalid JSON syntax: ${err instanceof Error ? err.message : "Parse error"}`
      );
    }
  } else if (params.format === "csv") {
    const lines = params.rawContent
      .replace(/\u2212/g, "-")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    let answerColIdx = 1;
    let extColIdx = 2;
    for (let i = 0; i < lines.length; i++) {
      const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      if (
        i === 0 &&
        /question|q_no|qnum|number|id/i.test(cols[0] ?? "")
      ) {
        // Detect standard 5-col JEE DUO CSV: question_id,type,correct_answer,marks,negative_marks
        const ansIdx = cols.findIndex((c) =>
          /^(correct_answer|answer|key|ans)$/i.test(c)
        );
        if (ansIdx >= 1) {
          answerColIdx = ansIdx;
          extColIdx = -1;
        }
        continue; // Header row
      }
      const rawIdCol = cols[0] ?? "";
      const qNum = Number(rawIdCol.replace(/\D+/g, ""));
      if (!Number.isInteger(qNum) || qNum < 1) {
        globalWarnings.push(`Skipped unrecognized CSV row ${i + 1}: "${lines[i]}"`);
        continue;
      }
      const ans = cols[answerColIdx] ?? "";
      const extId =
        extColIdx >= 0 && cols[extColIdx]
          ? cols[extColIdx]
          : /^Q\d+/i.test(rawIdCol)
          ? rawIdCol.toUpperCase()
          : undefined;
      entries.push(normalizeEntry(qNum, ans, extId));
    }
  } else {
    // Multi-stage deterministic PDF / plain-text answer-key parser
    // Normalise Unicode minus signs and dashes, and stop before "Source appendix" / reference tables
    const withoutAppendix = params.rawContent.split(/\bSource\s+appendix\b/i)[0] ?? params.rawContent;
    const normalizedText = withoutAppendix
      .replace(/\u2212/g, "-")
      .replace(/[\u2013\u2014]/g, "-")
      .replace(/\r\n/g, "\n");

    const cleanOption = (raw: string) =>
      raw
        .trim()
        .replace(/^option\s+/i, "")
        .replace(/^\(([A-Da-d])\)$/, "$1")
        .trim();

    // Pass 1: Structured JEE DUO table rows (single-line or multi-line cells):
    // e.g. "Q001 MCQ A 4 -1", "Q001\nMCQ\nA\n4\n-1", "Q021 NUM 24 4 -1", "Q001 A", "Q001: (A)"
    const structuredTableRegex =
      /(?:^|[\s\n])\[?(Q0*(\d{1,3}))\]?(?:\s*[:.\-]\s*|\s+)(?:(?:MCQ|NUM|NUMERICAL|INTEGER|SCQ)\s+)?(?:Option\s+)?\(?([A-Da-d]|DROP|DROPPED|BONUS|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:\s*\|\s*[A-Da-d0-9.+-]+)*)\)?(?=\s|$|,|;)/gi;

    let m: RegExpExecArray | null;
    while ((m = structuredTableRegex.exec(normalizedText)) !== null) {
      const extId = m[1].toUpperCase();
      const qNum = Number(m[2]);
      const ans = cleanOption(m[3]);
      if (qNum >= 1 && qNum <= 300) {
        entries.push(normalizeEntry(qNum, ans, extId));
      }
    }

    // Pass 2: Subject-separated or general numbered lists ("1. A", "1 - B", "1-A, 2-B", "Question 1: 24")
    if (entries.length === 0) {
      const lines = normalizedText.split("\n");
      let subjectOffset = 0;
      const seenInSubject = new Set<number>();
      let currentSubject: "physics" | "chemistry" | "mathematics" | null = null;

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        // Skip known document headings / metadata lines
        if (
          /^(JEE\s+DUO|ANSWER\s+KEY|Paper\s+ID|Version|Page\s+\d+|Question\s+ID|Total\s+Marks)/i.test(
            line
          )
        ) {
          continue;
        }
        if (/^Physics\b/i.test(line) && line.length < 30) {
          currentSubject = "physics";
          subjectOffset = 0;
          seenInSubject.clear();
          continue;
        }
        if (/^Chemistry\b/i.test(line) && line.length < 30) {
          currentSubject = "chemistry";
          subjectOffset = 25;
          seenInSubject.clear();
          continue;
        }
        if (/^Math(?:ematics)?\b/i.test(line) && line.length < 30) {
          currentSubject = "mathematics";
          subjectOffset = 50;
          seenInSubject.clear();
          continue;
        }

        const pairRegex =
          /(?:^|[\s,;])(?:(?:Question|Q)\.?\s*(?:No\.?\s*)?|#)?(\d{1,3})\s*[:.)\-]\s*(?:Option\s+)?\(?([A-Da-d]|DROP|DROPPED|BONUS|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:\s*\|\s*[A-Da-d0-9.+-]+)*)\)?(?=\s|$|,|;)/gi;
        let pm: RegExpExecArray | null;
        while ((pm = pairRegex.exec(line)) !== null) {
          const rawNum = Number(pm[1]);
          const ans = cleanOption(pm[2]);
          if (rawNum >= 1 && rawNum <= 300) {
            // Apply subject offset only when subject-relative numbering (1..25) restarts under Chemistry/Maths
            const canonicalNum =
              currentSubject &&
              currentSubject !== "physics" &&
              rawNum <= 25 &&
              !seenInSubject.has(rawNum)
                ? subjectOffset + rawNum
                : rawNum;
            seenInSubject.add(rawNum);
            entries.push(normalizeEntry(canonicalNum, ans));
          }
        }
      }
    }

    if (entries.length === 0 && params.rawContent.trim().length > 0) {
      globalWarnings.push(
        "Could not automatically recognize question-answer pairs from raw text; please verify manually."
      );
    }
  }

  for (const [expectedNum] of expectedMap.entries()) {
    if (!seenQNums.has(expectedNum)) {
      globalWarnings.push(`Missing answer key for Question #${expectedNum}`);
    }
  }

  return { entries, globalWarnings };
}

/* ============================================================================
   2. Draft / Version Creation, Updating, Verification Validation & Publishing
   ============================================================================ */

export interface AdminQuestionUpsertInput {
  question_number: number;
  external_question_id?: string | null;
  subject_id: string;
  chapter_id?: string | null;
  chapter_tag_verified?: boolean;
  section?: "A" | "B";
  subtopic?: string | null;
  concept?: string | null;
  source_year?: number | null;
  source_shift?: string | null;
  question_type: QuestionType;
  question_text: string;
  difficulty?: DifficultyLevel;
  positive_marks?: number | null;
  negative_marks?: number | null;
  image_path?: string | null;
  pdf_page?: number | null;
  pdf_bounding_box?: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  verification_status?: "pending" | "uncertain" | "verified";
  options?: Array<{
    option_label: "A" | "B" | "C" | "D";
    option_text: string;
    image_path?: string | null;
  }>;
  answer_key?: {
    accepted_answers: string[];
    evaluation_type: EvaluationType;
    tolerance?: number;
    rounding_rule?: RoundingRule;
    allow_negative?: boolean;
    allow_decimal?: boolean;
    dropped_status?: DroppedStatus;
    extracted_raw_answer?: string | null;
    verification_status?: "pending" | "warning" | "verified";
    warning_notes?: string | null;
  };
  solution?: {
    solution_text?: string | null;
    solution_image_path?: string | null;
    solution_pdf_reference?: Record<string, unknown> | null;
    source_reference?: string | null;
  };
}

export async function createOrUpdateDraftExamination(params: {
  adminUserId: string;
  testId?: string;
  title: string;
  description?: string;
  category: TestCategory;
  primarySubjectId?: string | null;
  primaryChapterId?: string | null;
  topic?: string | null;
  source?: string | null;
  examYear?: number | null;
  examShift?: string | null;
  difficulty?: "easy" | "moderate" | "hard" | "mixed";
  durationSeconds: number;
  maximumMarks: number;
  presentationMode: PresentationMode;
  markingPolicy?: MarkingPolicy;
  instructions?: string;
  availableFrom?: string | null;
  availableUntil?: string | null;
  questions?: AdminQuestionUpsertInput[];
}) {
  return withRlsTransaction(params.adminUserId, async (tx) => {
    let testId = params.testId;
    let versionId: string;

    if (!testId) {
      const tIns = await tx.query<{ id: string }>(
        `INSERT INTO public.tests (
           title, description, category, primary_subject_id, primary_chapter_id,
           topic, source, exam_year, exam_shift, difficulty, status, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'draft', $11)
         RETURNING id`,
        [
          params.title.trim(),
          params.description ?? null,
          params.category,
          params.primarySubjectId || null,
          params.primaryChapterId || null,
          params.topic ?? null,
          params.source ?? null,
          params.examYear ?? null,
          params.examShift ?? null,
          params.difficulty ?? "moderate",
          params.adminUserId,
        ]
      );
      testId = tIns.rows[0].id;

      const vIns = await tx.query<{ id: string }>(
        `INSERT INTO public.test_versions (
           test_id, version_number, presentation_mode, duration_seconds, maximum_marks,
           total_questions, marking_policy, instructions, available_from, available_until, publication_status
         ) VALUES ($1, 1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, 'draft')
         RETURNING id`,
        [
          testId,
          params.presentationMode,
          params.durationSeconds,
          params.maximumMarks,
          params.questions?.length ?? 0,
          JSON.stringify(params.markingPolicy ?? DEFAULT_JEE_MARKING_POLICY),
          params.instructions ?? null,
          params.availableFrom || null,
          params.availableUntil || null,
        ]
      );
      versionId = vIns.rows[0].id;

      await tx.query(
        `UPDATE public.tests SET active_version_id = $1 WHERE id = $2`,
        [versionId, testId]
      );
    } else {
      // Check active version: if published, block silent mutation and require creating a revised version!
      const verCheck = await tx.query<{
        id: string;
        publication_status: string;
      }>(
        `SELECT tv.id, tv.publication_status
         FROM public.tests t
         JOIN public.test_versions tv ON tv.id = t.active_version_id
         WHERE t.id = $1
         FOR UPDATE`,
        [testId]
      );
      const currentVer = verCheck.rows[0];
      if (!currentVer) {
        throw new Error("Examination version not found.");
      }
      if (currentVer.publication_status !== "draft") {
        throw new Error(
          "IMMUTABLE_VERSION: Published examination versions cannot be silently overwritten. Create a revised version or use the auditable answer-key correction workflow."
        );
      }

      versionId = currentVer.id;

      await tx.query(
        `UPDATE public.tests
         SET title = $1,
             description = $2,
             category = $3,
             primary_subject_id = $4,
             primary_chapter_id = $5,
             topic = $6,
             source = $7,
             exam_year = $8,
             exam_shift = $9,
             difficulty = $10
         WHERE id = $11`,
        [
          params.title.trim(),
          params.description ?? null,
          params.category,
          params.primarySubjectId || null,
          params.primaryChapterId || null,
          params.topic ?? null,
          params.source ?? null,
          params.examYear ?? null,
          params.examShift ?? null,
          params.difficulty ?? "moderate",
          testId,
        ]
      );

      await tx.query(
        `UPDATE public.test_versions
         SET presentation_mode = $1,
             duration_seconds = $2,
             maximum_marks = $3,
             marking_policy = $4::jsonb,
             instructions = $5,
             available_from = $6,
             available_until = $7
         WHERE id = $8`,
        [
          params.presentationMode,
          params.durationSeconds,
          params.maximumMarks,
          JSON.stringify(params.markingPolicy ?? DEFAULT_JEE_MARKING_POLICY),
          params.instructions ?? null,
          params.availableFrom || null,
          params.availableUntil || null,
          versionId,
        ]
      );
    }

    if (params.questions) {
      // Replace draft questions cleanly
      await tx.query(
        `DELETE FROM public.questions WHERE test_version_id = $1`,
        [versionId]
      );

      for (const q of params.questions) {
        const qIns = await tx.query<{ id: string }>(
          `INSERT INTO public.questions (
             test_version_id, question_number, external_question_id, subject_id,
             chapter_id, chapter_tag_verified, section, subtopic, concept,
             source_year, source_shift, question_type, question_text, difficulty,
             positive_marks, negative_marks, image_path, pdf_page, pdf_bounding_box, verification_status
           ) VALUES (
             $1, $2, $3, $4,
             $5, $6, $7, $8, $9,
             $10, $11, $12, $13, $14,
             $15, $16, $17, $18, $19::jsonb, $20
           )
           RETURNING id`,
          [
            versionId,
            q.question_number,
            q.external_question_id ?? null,
            q.subject_id,
            q.chapter_id || null,
            Boolean(q.chapter_id && (q.chapter_tag_verified ?? true)),
            q.section ?? "A",
            q.subtopic ?? null,
            q.concept ?? null,
            q.source_year ?? null,
            q.source_shift ?? null,
            q.question_type,
            q.question_text ?? "",
            q.difficulty ?? "moderate",
            q.positive_marks ?? null,
            q.negative_marks ?? null,
            q.image_path ?? null,
            q.pdf_page ?? null,
            q.pdf_bounding_box ? JSON.stringify(q.pdf_bounding_box) : null,
            q.verification_status ?? "pending",
          ]
        );
        const questionId = qIns.rows[0].id;

        if (q.question_type === "mcq" && q.options && q.options.length > 0) {
          for (let idx = 0; idx < q.options.length; idx++) {
            const opt = q.options[idx];
            await tx.query(
              `INSERT INTO public.question_options (question_id, option_label, option_text, image_path, display_order)
               VALUES ($1, $2, $3, $4, $5)`,
              [
                questionId,
                opt.option_label,
                opt.option_text ?? "",
                opt.image_path ?? null,
                idx + 1,
              ]
            );
          }
        }

        if (q.answer_key) {
          await tx.query(
            `INSERT INTO public.answer_keys (
               question_id, accepted_answers, evaluation_type, tolerance,
               rounding_rule, allow_negative, allow_decimal, dropped_status,
               extracted_raw_answer, verification_status, warning_notes, updated_by
             ) VALUES (
               $1, $2::jsonb, $3, $4,
               $5, $6, $7, $8,
               $9, $10, $11, $12
             )`,
            [
              questionId,
              JSON.stringify(q.answer_key.accepted_answers ?? []),
              q.answer_key.evaluation_type,
              q.answer_key.tolerance ?? 0,
              q.answer_key.rounding_rule ?? "none",
              q.answer_key.allow_negative ?? true,
              q.answer_key.allow_decimal ?? true,
              q.answer_key.dropped_status ?? "active",
              q.answer_key.extracted_raw_answer ?? null,
              q.answer_key.verification_status ?? "pending",
              q.answer_key.warning_notes ?? null,
              params.adminUserId,
            ]
          );
        }

        if (
          q.solution &&
          (q.solution.solution_text ||
            q.solution.solution_image_path ||
            q.solution.solution_pdf_reference)
        ) {
          await tx.query(
            `INSERT INTO public.solutions (
               question_id, solution_text, solution_image_path, solution_pdf_reference, source_reference
             ) VALUES ($1, $2, $3, $4::jsonb, $5)`,
            [
              questionId,
              q.solution.solution_text ?? null,
              q.solution.solution_image_path ?? null,
              q.solution.solution_pdf_reference
                ? JSON.stringify(q.solution.solution_pdf_reference)
                : null,
              q.solution.source_reference ?? null,
            ]
          );
        }
      }

      await tx.query(
        `UPDATE public.test_versions SET total_questions = $1 WHERE id = $2`,
        [params.questions.length, versionId]
      );
    }

    return { testId, versionId };
  });
}

/**
 * Validates examination readiness before publication (Section 8 Step 4 & Step 7):
 * Blocks publishing if questions are missing, unverified, missing verified answer keys,
 * have duplicate/non-contiguous numbering, or lack a PDF in original_pdf mode.
 */
export async function validateTestVersionForPublish(
  adminUserId: string,
  versionId: string
): Promise<{ valid: boolean; errors: string[]; warnings: string[] }> {
  return withRlsTransaction(adminUserId, async (tx) => {
    const errors: string[] = [];
    const warnings: string[] = [];

    const verRes = await tx.query<{
      id: string;
      presentation_mode: PresentationMode;
      duration_seconds: number;
      maximum_marks: string | number;
    }>(
      `SELECT id, presentation_mode, duration_seconds, maximum_marks
       FROM public.test_versions
       WHERE id = $1`,
      [versionId]
    );
    const ver = verRes.rows[0];
    if (!ver) {
      return { valid: false, errors: ["Test version does not exist."], warnings: [] };
    }

    const qRes = await tx.query<{
      id: string;
      question_number: number;
      question_type: QuestionType;
      question_text: string;
      image_path: string | null;
      pdf_page: number | null;
      verification_status: string;
      chapter_id: string | null;
      chapter_tag_verified: boolean;
      opt_count: number;
      ak_id: string | null;
      accepted_answers: string[] | null;
      dropped_status: string | null;
      ak_verification: string | null;
    }>(
      `SELECT q.id,
              q.question_number,
              q.question_type,
              q.question_text,
              q.image_path,
              q.pdf_page,
              q.verification_status,
              q.chapter_id,
              q.chapter_tag_verified,
              (SELECT COUNT(*)::int FROM public.question_options qo WHERE qo.question_id = q.id) AS opt_count,
              ak.id AS ak_id,
              ak.accepted_answers,
              ak.dropped_status,
              ak.verification_status AS ak_verification
       FROM public.questions q
       LEFT JOIN public.answer_keys ak ON ak.question_id = q.id
       WHERE q.test_version_id = $1
       ORDER BY q.question_number ASC`,
      [versionId]
    );

    if (qRes.rows.length === 0) {
      errors.push("Examination must contain at least 1 question before publishing.");
    }

    if (ver.presentation_mode === "original_pdf") {
      const pdfCheck = await tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.test_files
         WHERE test_version_id = $1 AND file_type = 'question_paper'`,
        [versionId]
      );
      if ((pdfCheck.rows[0]?.cnt ?? 0) === 0) {
        errors.push(
          "Original PDF mode requires an uploaded question-paper PDF file."
        );
      }
    }

    let unverifiedChapterCount = 0;

    for (let idx = 0; idx < qRes.rows.length; idx++) {
      const q = qRes.rows[idx];
      if (q.question_number !== idx + 1) {
        errors.push(
          `Question numbering gap detected at #${q.question_number} (expected #${idx + 1}).`
        );
      }
      if (q.verification_status !== "verified") {
        errors.push(
          `Question #${q.question_number} has not been verified (status: ${q.verification_status}).`
        );
      }
      if (
        ver.presentation_mode === "structured" &&
        !q.question_text.trim() &&
        !q.image_path
      ) {
        errors.push(
          `Question #${q.question_number} has neither text nor diagram image in Structured CBT mode.`
        );
      }
      if (ver.presentation_mode === "structured" && q.question_type === "mcq" && q.opt_count < 4) {
        errors.push(
          `MCQ Question #${q.question_number} has ${q.opt_count} option(s); 4 options (A–D) are required in Structured CBT mode.`
        );
      }
      if (!q.ak_id || q.ak_verification !== "verified") {
        errors.push(
          `Answer key for Question #${q.question_number} is missing or not verified.`
        );
      } else {
        const isDropped = q.dropped_status && q.dropped_status !== "active";
        const answers = Array.isArray(q.accepted_answers) ? q.accepted_answers : [];
        if (!isDropped && answers.length === 0) {
          errors.push(
            `Question #${q.question_number} is active (not dropped) but has no accepted answer.`
          );
        }
      }
      if (!q.chapter_id || !q.chapter_tag_verified) {
        unverifiedChapterCount += 1;
      }
    }

    if (unverifiedChapterCount > 0) {
      warnings.push(
        `${unverifiedChapterCount} question(s) have unverified chapter tags and will appear under "Unclassified" in chapter analytics.`
      );
    }

    return {
      valid: errors.length === 0,
      errors,
      warnings,
    };
  });
}

export async function publishExaminationVersion(params: {
  adminUserId: string;
  testId: string;
  versionId: string;
  scheduleAt?: string | null;
}) {
  const validation = await validateTestVersionForPublish(
    params.adminUserId,
    params.versionId
  );
  if (!validation.valid) {
    throw new Error(
      `VALIDATION_FAILED: ${validation.errors.slice(0, 4).join(" ")}`
    );
  }

  return withServiceTransaction(async (tx) => {
    const isScheduled =
      params.scheduleAt && new Date(params.scheduleAt).getTime() > Date.now();

    await tx.query(
      `UPDATE public.test_versions
       SET publication_status = 'published',
           published_at = now(),
           available_from = COALESCE($1::timestamptz, available_from)
       WHERE id = $2`,
      [params.scheduleAt ?? null, params.versionId]
    );

    const testUpd = await tx.query<{ title: string; category: string }>(
      `UPDATE public.tests
       SET status = $1,
           active_version_id = $2
       WHERE id = $3
       RETURNING title, category`,
      [isScheduled ? "scheduled" : "published", params.versionId, params.testId]
    );
    const test = testUpd.rows[0];

    if (isScheduled && params.scheduleAt) {
      await tx.query(
        `INSERT INTO public.scheduled_tests (
           test_id, title, event_category, scheduled_at, available_from, created_by
         ) VALUES ($1, $2, $3, $4::timestamptz, $4::timestamptz, $5)`,
        [
          params.testId,
          test.title,
          test.category,
          params.scheduleAt,
          params.adminUserId,
        ]
      );
    }

    await tx.query(
      `INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'exam_published', 'test_version', $2, $3::jsonb)`,
      [
        params.adminUserId,
        params.versionId,
        JSON.stringify({ testId: params.testId, scheduled: Boolean(isScheduled) }),
      ]
    );

    const members = await tx.query<{ id: string }>(
      `SELECT id FROM public.profiles WHERE is_active = true`
    );
    for (const m of members.rows) {
      await dispatchNotification(
        {
          userId: m.id,
          type: isScheduled ? "exam_scheduled" : "exam_published",
          title: isScheduled
            ? `Examination Scheduled: ${test.title}`
            : `New Examination Published: ${test.title}`,
          message: isScheduled
            ? `"${test.title}" has been scheduled on the shared JEE DUO calendar.`
            : `"${test.title}" is now available in the Examination Library.`,
          targetUrl: `/tests/${params.testId}`,
          dedupeKey: `pub:${params.versionId}:${m.id}`,
        },
        tx
      );
    }

    return { published: true, warnings: validation.warnings };
  });
}

/* ============================================================================
   3. Create Revised Examination Version (Preserves All Historical Attempts!)
   ============================================================================ */

export async function createRevisedExaminationVersion(params: {
  adminUserId: string;
  testId: string;
  revisionNotes?: string;
}): Promise<{ newVersionId: string; versionNumber: number }> {
  return withRlsTransaction(params.adminUserId, async (tx) => {
    const curRes = await tx.query<{
      id: string;
      version_number: number;
      presentation_mode: string;
      duration_seconds: number;
      maximum_marks: string | number;
      total_questions: number;
      marking_policy: MarkingPolicy;
      instructions: string | null;
    }>(
      `SELECT tv.*
       FROM public.tests t
       JOIN public.test_versions tv ON tv.id = t.active_version_id
       WHERE t.id = $1
       LIMIT 1`,
      [params.testId]
    );
    const cur = curRes.rows[0];
    if (!cur) throw new Error("Source test version not found.");

    const maxVerRes = await tx.query<{ max_v: number }>(
      `SELECT COALESCE(MAX(version_number), 1)::int AS max_v
       FROM public.test_versions
       WHERE test_id = $1`,
      [params.testId]
    );
    const nextVersionNumber = (maxVerRes.rows[0]?.max_v ?? 1) + 1;

    const newVerIns = await tx.query<{ id: string }>(
      `INSERT INTO public.test_versions (
         test_id, version_number, presentation_mode, duration_seconds, maximum_marks,
         total_questions, marking_policy, instructions, publication_status, revision_notes
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, 'draft', $9)
       RETURNING id`,
      [
        params.testId,
        nextVersionNumber,
        cur.presentation_mode,
        cur.duration_seconds,
        cur.maximum_marks,
        cur.total_questions,
        JSON.stringify(cur.marking_policy),
        cur.instructions,
        params.revisionNotes ?? `Revised draft cloned from v${cur.version_number}`,
      ]
    );
    const newVersionId = newVerIns.rows[0].id;

    // Clone files
    await tx.query(
      `INSERT INTO public.test_files (
         test_version_id, file_type, original_filename, mime_type,
         file_size_bytes, bucket_name, storage_path, page_count, uploaded_by
       )
       SELECT $1, file_type, original_filename, mime_type,
              file_size_bytes, bucket_name, storage_path, page_count, $2
       FROM public.test_files
       WHERE test_version_id = $3`,
      [newVersionId, params.adminUserId, cur.id]
    );

    // Clone questions, options, answer keys, solutions
    const oldQs = await tx.query<{ id: string; question_number: number }>(
      `SELECT id, question_number FROM public.questions WHERE test_version_id = $1 ORDER BY question_number ASC`,
      [cur.id]
    );

    for (const oq of oldQs.rows) {
      const qClone = await tx.query<{ id: string }>(
        `INSERT INTO public.questions (
           test_version_id, question_number, external_question_id, subject_id,
           chapter_id, chapter_tag_verified, section, subtopic, concept,
           source_year, source_shift, question_type, question_text, difficulty,
           positive_marks, negative_marks, image_path, pdf_page, pdf_bounding_box, verification_status
         )
         SELECT $1, question_number, external_question_id, subject_id,
                chapter_id, chapter_tag_verified, section, subtopic, concept,
                source_year, source_shift, question_type, question_text, difficulty,
                positive_marks, negative_marks, image_path, pdf_page, pdf_bounding_box, verification_status
         FROM public.questions
         WHERE id = $2
         RETURNING id`,
        [newVersionId, oq.id]
      );
      const newQId = qClone.rows[0].id;

      await tx.query(
        `INSERT INTO public.question_options (question_id, option_label, option_text, image_path, display_order)
         SELECT $1, option_label, option_text, image_path, display_order
         FROM public.question_options
         WHERE question_id = $2`,
        [newQId, oq.id]
      );

      await tx.query(
        `INSERT INTO public.answer_keys (
           question_id, accepted_answers, evaluation_type, tolerance,
           rounding_rule, allow_negative, allow_decimal, dropped_status,
           extracted_raw_answer, verification_status, warning_notes, updated_by
         )
         SELECT $1, accepted_answers, evaluation_type, tolerance,
                rounding_rule, allow_negative, allow_decimal, dropped_status,
                extracted_raw_answer, verification_status, warning_notes, $2
         FROM public.answer_keys
         WHERE question_id = $3`,
        [newQId, params.adminUserId, oq.id]
      );

      await tx.query(
        `INSERT INTO public.solutions (
           question_id, solution_text, solution_image_path, solution_pdf_reference, source_reference
         )
         SELECT $1, solution_text, solution_image_path, solution_pdf_reference, source_reference
         FROM public.solutions
         WHERE question_id = $2`,
        [newQId, oq.id]
      );
    }

    return { newVersionId, versionNumber: nextVersionNumber };
  });
}

/* ============================================================================
   4. Auditable Post-Publication Answer Key Correction & Recalculation (Sec 27)
   Preserves original responses, snapshots original scoring record, creates
   scoring_revisions audit row, recalculates finalised attempts, and notifies students!
   ============================================================================ */

export async function applyPublishedAnswerKeyCorrection(params: {
  adminUserId: string;
  testVersionId: string;
  reason: string;
  updates: Array<{
    questionId: string;
    acceptedAnswers: string[];
    evaluationType: EvaluationType;
    tolerance?: number;
    roundingRule?: RoundingRule;
    droppedStatus?: DroppedStatus;
  }>;
}): Promise<{ recalculatedAttempts: number; newScoringVersion: number }> {
  return withServiceTransaction(async (tx) => {
    const verUpd = await tx.query<{
      scoring_version: number;
      test_id: string;
      test_title: string;
    }>(
      `UPDATE public.test_versions tv
       SET scoring_version = tv.scoring_version + 1
       FROM public.tests t
       WHERE tv.id = $1 AND t.id = tv.test_id
       RETURNING tv.scoring_version, t.id AS test_id, t.title AS test_title`,
      [params.testVersionId]
    );
    const ver = verUpd.rows[0];
    if (!ver) throw new Error("Test version not found.");

    for (const u of params.updates) {
      await tx.query(
        `UPDATE public.answer_keys
         SET accepted_answers = $1::jsonb,
             evaluation_type = $2,
             tolerance = $3,
             rounding_rule = $4,
             dropped_status = $5,
             verification_status = 'verified',
             key_version = key_version + 1,
             updated_by = $6,
             updated_at = now()
         WHERE question_id = $7`,
        [
          JSON.stringify(u.acceptedAnswers),
          u.evaluationType,
          u.tolerance ?? 0,
          u.roundingRule ?? "none",
          u.droppedStatus ?? "active",
          params.adminUserId,
          u.questionId,
        ]
      );
    }

    // Recalculate ONLY finalised attempts (NEVER touch in_progress attempts!)
    const attemptsRes = await tx.query<{
      attempt_id: string;
      user_id: string;
      start_at: string;
      submitted_at: string;
      scoring_policy_snapshot: MarkingPolicy;
      result_id: string;
      prev_total_score: string | number;
      prev_scoring_version: number;
      prev_correct: number;
      prev_incorrect: number;
      prev_unattempted: number;
      prev_accuracy: string | number;
      elapsed_seconds: number;
      original_result_snapshot: Record<string, unknown> | null;
      released_at: string | null;
    }>(
      `SELECT a.id AS attempt_id,
              a.user_id,
              a.start_at,
              COALESCE(a.submitted_at, now()) AS submitted_at,
              a.scoring_policy_snapshot,
              r.id AS result_id,
              r.total_score AS prev_total_score,
              r.scoring_version AS prev_scoring_version,
              r.correct_count AS prev_correct,
              r.incorrect_count AS prev_incorrect,
              r.unattempted_count AS prev_unattempted,
              r.accuracy AS prev_accuracy,
              r.elapsed_seconds,
              r.original_result_snapshot,
              r.released_at
       FROM public.attempts a
       JOIN public.results r ON r.attempt_id = a.id
       WHERE a.test_version_id = $1
         AND a.status <> 'in_progress'`,
      [params.testVersionId]
    );

    const affectedUsers = new Set<string>();

    for (const att of attemptsRes.rows) {
      const qRes = await tx.query<{
        id: string;
        question_number: number;
        subject_id: string;
        question_type: QuestionType;
        positive_marks: string | number | null;
        negative_marks: string | number | null;
      }>(
        `SELECT q.id, q.question_number, q.subject_id, q.question_type, q.positive_marks, q.negative_marks
         FROM public.attempt_questions aq
         JOIN public.questions q ON q.id = aq.question_id
         WHERE aq.attempt_id = $1
         ORDER BY aq.display_order ASC`,
        [att.attempt_id]
      );

      const qIds = qRes.rows.map((q) => q.id);
      const keysRes = await tx.query<{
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
        [qIds]
      );

      const respRes = await tx.query<ScorableResponse>(
        `SELECT question_id, selected_answer, response_status
         FROM public.responses
         WHERE attempt_id = $1`,
        [att.attempt_id]
      );

      const timeRes = await tx.query<RawTimeInterval>(
        `SELECT question_id, started_at, ended_at
         FROM public.question_time_events
         WHERE attempt_id = $1`,
        [att.attempt_id]
      );

      const evaluated = scoreAttempt({
        questions: qRes.rows.map(
          (q): ScorableQuestion => ({
            id: q.id,
            question_number: q.question_number,
            subject_id: q.subject_id,
            question_type: q.question_type,
            positive_marks:
              q.positive_marks !== null ? Number(q.positive_marks) : null,
            negative_marks:
              q.negative_marks !== null ? Number(q.negative_marks) : null,
          })
        ),
        answerKeys: keysRes.rows.map((k) => ({
          ...k,
          tolerance: Number(k.tolerance ?? 0),
        })),
        responses: respRes.rows,
        policy: att.scoring_policy_snapshot,
        timeEvents: timeRes.rows,
        elapsedSeconds: att.elapsed_seconds,
      });

      const previousSnapshot = {
        scoring_version: att.prev_scoring_version,
        total_score: Number(att.prev_total_score),
        correct_count: att.prev_correct,
        incorrect_count: att.prev_incorrect,
        unattempted_count: att.prev_unattempted,
        accuracy: Number(att.prev_accuracy),
      };

      await tx.query(
        `INSERT INTO public.scoring_revisions (
           result_id, attempt_id, previous_scoring_version, new_scoring_version,
           previous_total_score, new_total_score, previous_snapshot, reason, recalculated_by
         ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
        [
          att.result_id,
          att.attempt_id,
          att.prev_scoring_version,
          ver.scoring_version,
          Number(att.prev_total_score),
          evaluated.total_score,
          JSON.stringify(previousSnapshot),
          params.reason,
          params.adminUserId,
        ]
      );

      await tx.query(
        `UPDATE public.results
         SET total_score = $1,
             maximum_marks = $2,
             score_percentage = $3,
             correct_count = $4,
             incorrect_count = $5,
             unattempted_count = $6,
             negative_marks_lost = $7,
             attempt_rate = $8,
             accuracy = $9,
             scoring_version = $10,
             original_result_snapshot = COALESCE(original_result_snapshot, $11::jsonb),
             calculated_at = now()
         WHERE id = $12`,
        [
          evaluated.total_score,
          evaluated.maximum_marks,
          evaluated.score_percentage,
          evaluated.correct_count,
          evaluated.incorrect_count,
          evaluated.unattempted_count,
          evaluated.negative_marks_lost,
          evaluated.attempt_rate,
          evaluated.accuracy,
          ver.scoring_version,
          JSON.stringify(previousSnapshot),
          att.result_id,
        ]
      );

      await tx.query(`DELETE FROM public.question_results WHERE result_id = $1`, [
        att.result_id,
      ]);
      for (const qr of evaluated.question_results) {
        await tx.query(
          `INSERT INTO public.question_results (
             result_id, question_id, selected_answer, correctness,
             marks_awarded, negative_marks, time_spent_seconds
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            att.result_id,
            qr.question_id,
            qr.selected_answer,
            qr.correctness,
            qr.marks_awarded,
            qr.negative_marks,
            qr.time_spent_seconds,
          ]
        );
      }

      await tx.query(`DELETE FROM public.subject_results WHERE result_id = $1`, [
        att.result_id,
      ]);
      for (const sr of evaluated.subject_results) {
        await tx.query(
          `INSERT INTO public.subject_results (
             result_id, subject_id, score, maximum_marks,
             correct_count, incorrect_count, unattempted_count,
             negative_marks_lost, accuracy, time_spent
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            att.result_id,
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

      if (att.released_at) {
        affectedUsers.add(att.user_id);
      }
    }

    await tx.query(
      `INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'answer_key_corrected', 'test_version', $2, $3::jsonb)`,
      [
        params.adminUserId,
        params.testVersionId,
        JSON.stringify({
          reason: params.reason,
          newScoringVersion: ver.scoring_version,
          recalculatedAttempts: attemptsRes.rows.length,
        }),
      ]
    );

    for (const uid of affectedUsers) {
      await dispatchNotification(
        {
          userId: uid,
          type: "key_corrected",
          title: `Answer Key Revised: ${ver.test_title}`,
          message: `Official key revision v${ver.scoring_version} applied (${params.reason}). Both original and revised scores are preserved on your result report.`,
          targetUrl: `/results`,
        },
        tx
      );
    }

    return {
      recalculatedAttempts: attemptsRes.rows.length,
      newScoringVersion: ver.scoring_version,
    };
  });
}
