import { z } from "zod";

export type UserRole = "admin" | "student";
export type StudentSlug = "kunal" | "vaishnavi";
export type SubjectCode = "physics" | "chemistry" | "mathematics";
export type TestCategory = "full_mock" | "subject_test" | "chapter_test";
export type TestStatus = "draft" | "published" | "scheduled" | "archived";
export type PresentationMode = "structured" | "original_pdf" | "hybrid";
export type QuestionType = "mcq" | "numerical";
export type DifficultyLevel = "easy" | "moderate" | "hard";

export type EvaluationType =
  | "single_option"
  | "multi_accepted_option"
  | "exact_numeric"
  | "rounded_numeric"
  | "tolerance_numeric"
  | "dropped";

export type RoundingRule =
  | "none"
  | "nearest_integer"
  | "1_decimal"
  | "2_decimals"
  | "3_decimals";

export type DroppedStatus =
  | "active"
  | "dropped_bonus_all"
  | "dropped_bonus_attempted"
  | "dropped_exclude";

export type ResponseStatus =
  | "not_visited"
  | "not_answered"
  | "answered"
  | "marked_for_review"
  | "answered_and_marked_for_review";

export type RoomStatus =
  | "waiting"
  | "ready"
  | "countdown"
  | "in_progress"
  | "awaiting_partner_submission"
  | "completed"
  | "cancelled"
  | "expired";

export type AttemptType =
  | "initial"
  | "reattempt_full"
  | "reattempt_incorrect"
  | "reattempt_unattempted"
  | "reattempt_combined"
  | "revision_practice";

export type ExamMode = "independent" | "shared_room";
export type AttemptStatus =
  | "in_progress"
  | "submitted"
  | "expired_finalised"
  | "abandoned_finalised";

export type MistakeCategory =
  | "conceptual_misunderstanding"
  | "formula_recall"
  | "calculation_error"
  | "question_interpretation"
  | "incorrect_application"
  | "time_management"
  | "guessing"
  | "careless_error"
  | "not_studied"
  | "other";

export type MasteryStatus =
  | "new"
  | "needs_revision"
  | "practising"
  | "corrected"
  | "mastered";

export interface MarkingRuleSet {
  correct: number;
  incorrect: number;
  unattempted: number;
}

export interface MarkingPolicy {
  mcq: MarkingRuleSet;
  numerical: MarkingRuleSet;
  dropped_policy:
    | "full_marks_to_all"
    | "full_marks_if_attempted"
    | "exclude_from_total";
  section_b_attempt_limit: number | null;
}

export const DEFAULT_JEE_MARKING_POLICY: MarkingPolicy = {
  mcq: { correct: 4, incorrect: -1, unattempted: 0 },
  numerical: { correct: 4, incorrect: -1, unattempted: 0 },
  dropped_policy: "full_marks_to_all",
  section_b_attempt_limit: null,
};

export interface HeatmapThresholds {
  critical_below: number;
  weak_below: number;
  developing_below: number;
  strong_below: number;
  min_sample_size: number;
}

export const DEFAULT_HEATMAP_THRESHOLDS: HeatmapThresholds = {
  critical_below: 40,
  weak_below: 60,
  developing_below: 75,
  strong_below: 90,
  min_sample_size: 5,
};

export interface PercentileReferencePoint {
  score: number;
  percentile: number;
}

export interface PercentileReferenceDataset {
  label: string;
  source: string;
  points: PercentileReferencePoint[];
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  student_slug: StudentSlug | null;
  display_name: string;
  avatar_url: string | null;
  bio: string | null;
  timezone: string;
  theme_preference: "dark" | "light" | "system";
  roles: UserRole[];
  isAdmin: boolean;
}

export interface SubjectRecord {
  id: string;
  code: SubjectCode;
  name: string;
  display_order: number;
}

export interface ChapterRecord {
  id: string;
  subject_id: string;
  subject_code?: SubjectCode;
  subject_name?: string;
  name: string;
  syllabus_unit: string | null;
  display_order: number;
}

export interface QuestionOptionClient {
  id: string;
  question_id: string;
  option_label: "A" | "B" | "C" | "D";
  option_text: string;
  image_path: string | null;
}

/**
 * Client-safe Question payload during an active examination.
 * NEVER includes answer_keys or solutions!
 */
export interface ExamQuestionClient {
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
  positive_marks: number;
  negative_marks: number;
  image_url: string | null;
  pdf_page: number | null;
  pdf_bounding_box: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  options: QuestionOptionClient[];
}

/**
 * Strictly sanitized live partner progress during a shared room examination.
 * NEVER contains selected_answer, current_question, correctness, or score.
 */
export interface SanitizedPartnerProgress {
  user_id: string;
  display_name: string;
  student_slug: StudentSlug | null;
  avatar_url: string | null;
  is_online: boolean;
  attempted_count: number;
  total_questions: number;
  progress_percentage: number;
  submission_status: "not_started" | "in_progress" | "submitted" | "auto_submitted";
}

export const MISTAKE_CATEGORY_LABELS: Record<MistakeCategory, string> = {
  conceptual_misunderstanding: "Conceptual misunderstanding",
  formula_recall: "Formula recall",
  calculation_error: "Calculation error",
  question_interpretation: "Question interpretation",
  incorrect_application: "Incorrect application",
  time_management: "Time management",
  guessing: "Guessing",
  careless_error: "Careless error",
  not_studied: "Not studied",
  other: "Other",
};

export const MASTERY_STATUS_LABELS: Record<MasteryStatus, string> = {
  new: "New",
  needs_revision: "Needs revision",
  practising: "Practising",
  corrected: "Corrected",
  mastered: "Mastered",
};

/* Zod Request Validators */
export const LoginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

export const InviteRedeemSchema = z.object({
  email: z.string().trim().email("Enter a valid invited email"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128, "Password is too long"),
  display_name: z.string().trim().min(2).max(80).optional(),
  invite_code: z.string().trim().optional(),
});

export const SaveResponseSchema = z.object({
  question_id: z.string().uuid(),
  selected_answer: z.string().max(120).nullable(),
  response_status: z.enum([
    "not_visited",
    "not_answered",
    "answered",
    "marked_for_review",
    "answered_and_marked_for_review",
  ]),
  revision_number: z.number().int().min(1),
  current_question_id: z.string().uuid().optional(),
  client_updated_at: z.string().optional(),
});

export const BatchSyncResponsesSchema = z.object({
  responses: z.array(SaveResponseSchema).max(200),
  current_question_id: z.string().uuid().optional(),
});

export const TimeEventsBatchSchema = z.object({
  session_id: z.string().min(1).max(120),
  events: z
    .array(
      z.object({
        question_id: z.string().uuid(),
        started_at: z.string(),
        ended_at: z.string(),
      })
    )
    .max(100),
});

export const IntegrityEventSchema = z.object({
  event_type: z.enum([
    "tab_hidden",
    "window_blur",
    "tab_visible",
    "window_focus",
    "fullscreen_exit",
    "offline",
    "online",
  ]),
  event_timestamp: z.string().optional(),
  duration_seconds: z.number().min(0).max(86400).nullable().optional(),
});
