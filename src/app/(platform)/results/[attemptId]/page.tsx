"use client";

import * as React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Bookmark,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  Printer,
  RefreshCcw,
  ShieldAlert,
  Trophy,
  XCircle,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SelectField,
  Textarea,
} from "@/components/ui/primitives";
import { ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { MathText } from "@/components/ui/math-text";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime";
import {
  MASTERY_STATUS_LABELS,
  MISTAKE_CATEGORY_LABELS,
  type MasteryStatus,
  type MistakeCategory,
} from "@/lib/types";
import { formatDurationHuman, formatISTDateTime } from "@/lib/utils";
import {
  DEFAULT_CANDIDATE_POPULATION,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
} from "@/lib/engine/percentile";

export default function AttemptResultDetailPage() {
  const params = useParams<{ attemptId: string }>();
  const attemptId = params.attemptId;

  const [report, setReport] = React.useState<Record<string, unknown> | null>(
    null
  );
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Filters for question analysis
  const [outcomeFilter, setOutcomeFilter] = React.useState("all");
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [difficultyFilter, setDifficultyFilter] = React.useState("all");

  // Inline mistake note editing state
  const [editingNoteFor, setEditingNoteFor] = React.useState<string | null>(
    null
  );
  const [noteDraft, setNoteDraft] = React.useState("");
  const [categoryDraft, setCategoryDraft] =
    React.useState<MistakeCategory>("conceptual_misunderstanding");
  const [masteryDraft, setMasteryDraft] =
    React.useState<MasteryStatus>("needs_revision");
  const [savingNote, setSavingNote] = React.useState(false);

  const loadReport = React.useCallback(async () => {
    try {
      const res = await fetch(`/api/results/${attemptId}`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load result report.");
        return;
      }
      setReport(data);
    } catch {
      setError("Network error while loading result report.");
    } finally {
      setLoading(false);
    }
  }, [attemptId]);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void loadReport(), 0);
    return () => clearTimeout(handle);
  }, [loadReport]);

  const lockedRoomId =
    report?.locked === true && typeof report.roomId === "string"
      ? report.roomId
      : null;

  // Automatically unlock immediately via Realtime when partner submits!
  useRealtimeChannel(lockedRoomId ? `room:${lockedRoomId}` : null, (evt) => {
    if (evt.event === "results_released") {
      void loadReport();
    }
  });

  // Fallback gentle 6s reconciliation only while awaiting partner
  React.useEffect(() => {
    if (report?.locked !== true) return;
    const id = setInterval(() => {
      void loadReport();
    }, 6000);
    return () => clearInterval(id);
  }, [report?.locked, loadReport]);

  if (loading) return <PageSkeleton cards={4} />;
  if (error || !report) {
    return (
      <ErrorState
        message={error || "Result report unavailable."}
        onRetry={loadReport}
      />
    );
  }

  // LOCKED STATE: Shared room awaiting partner submission (Section 12)
  if (report.locked === true) {
    return (
      <Card
        data-testid="awaiting-partner-screen"
        className="max-w-xl mx-auto my-12 text-center"
      >
        <CardHeader>
          <div className="h-12 w-12 rounded-2xl bg-warning/15 text-warning flex items-center justify-center mx-auto mb-2">
            <Lock className="h-6 w-6" />
          </div>
          <CardTitle>Responses Locked — Awaiting Partner Submission</CardTitle>
          <CardDescription>
            {String(report.testTitle ?? "Shared Examination")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm text-secondary">
          <p>
            Your answers have been safely submitted and locked on the server. To protect examination fairness, marks, official answer keys, and solutions remain sealed until your partner submits or the room timer expires.
          </p>
          <p className="text-xs text-muted">
            This page updates automatically in real time as soon as results release.
          </p>
          <div className="flex items-center justify-center gap-3 pt-2">
            {lockedRoomId ? (
              <Button asChild variant="secondary" size="sm">
                <Link href={`/rooms/${lockedRoomId}`}>View Room Status</Link>
              </Button>
            ) : null}
            <Button asChild variant="outline" size="sm">
              <Link href="/dashboard">Return to Dashboard</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const att = report.attempt as Record<string, unknown>;
  const overall = report.overall as Record<string, unknown>;
  const subjects = (report.subjects ?? []) as Array<Record<string, unknown>>;
  const questions = (report.questions ?? []) as Array<Record<string, unknown>>;
  const integrity = report.integrity as {
    tab_switch_count: number;
    approximate_away_seconds: number;
  };
  const revisions = (report.scoring_revisions ?? []) as Array<
    Record<string, unknown>
  >;
  const sharedComp = report.shared_comparison as Record<string, unknown> | null;
  const isOwner = Boolean(report.is_owner);

  const filteredQuestions = questions.filter((q) => {
    if (outcomeFilter === "correct") {
      if (q.correctness !== "correct" && q.correctness !== "dropped_bonus")
        return false;
    } else if (outcomeFilter === "incorrect") {
      if (q.correctness !== "incorrect") return false;
    } else if (outcomeFilter === "unattempted") {
      if (q.correctness !== "unattempted") return false;
    } else if (outcomeFilter === "review") {
      if (
        q.response_status !== "marked_for_review" &&
        q.response_status !== "answered_and_marked_for_review"
      )
        return false;
    }
    if (subjectFilter !== "all" && q.subject_code !== subjectFilter)
      return false;
    if (difficultyFilter !== "all" && q.difficulty !== difficultyFilter)
      return false;
    return true;
  });

  async function saveMistakeNote(questionId: string) {
    setSavingNote(true);
    try {
      const res = await fetch("/api/mistakes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: questionId,
          attempt_id: attemptId,
          mistake_type: categoryDraft,
          personal_note: noteDraft,
          mastery_status: masteryDraft,
        }),
      });
      if (res.ok) {
        setEditingNoteFor(null);
        await loadReport();
      }
    } finally {
      setSavingNote(false);
    }
  }

  async function toggleBookmark(questionId: string, current: boolean) {
    await fetch(`/api/attempts/${attemptId}/responses`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question_id: questionId,
        is_bookmarked: !current,
      }),
    });
    await loadReport();
  }

  return (
    <div className="space-y-6" data-testid="released-result-report">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={att.owner_slug === "vaishnavi" ? "vaishnavi" : "kunal"}
            >
              {String(att.owner_name)}
            </Badge>
            <Badge variant="outline">
              Attempt #{Number(att.attempt_number)} •{" "}
              {String(att.exam_mode).replace("_", " ")}
            </Badge>
            <Badge variant="outline">
              Version v{Number(att.version_number)} • Scoring rev{" "}
              {Number(overall.scoring_version)}
            </Badge>
          </div>
          <h1 className="type-page-title">{String(att.test_title)}</h1>
          <p className="text-xs text-secondary tabular-nums">
            Submitted {formatISTDateTime(String(att.submitted_at))}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 no-print">
          <Button asChild variant="secondary" size="sm">
            <Link href={`/tests/${String(att.test_id)}`}>
              <RefreshCcw className="h-3.5 w-3.5" />
              Reattempt Options
            </Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a
              href={`/api/export?scope=attempt&attemptId=${attemptId}`}
              download
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </a>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => window.print()}
          >
            <Printer className="h-3.5 w-3.5" />
            Print
          </Button>
        </div>
      </div>

      {/* Auditable Answer-Key Revision Banner if recalculated */}
      {revisions.length > 0 ? (
        <div className="p-4 rounded-xl border border-accent/40 bg-accent/10 text-xs space-y-1">
          <div className="font-semibold text-foreground">
            Audited Official Answer-Key Revision Applied
          </div>
          {revisions.map((rev) => (
            <div key={String(rev.id)} className="text-secondary tabular-nums">
              v{Number(rev.previous_scoring_version)} → v
              {Number(rev.new_scoring_version)}: Score updated from{" "}
              <strong>{Number(rev.previous_total_score)}</strong> to{" "}
              <strong>{Number(rev.new_total_score)}</strong> ({String(rev.reason)}
              )
            </div>
          ))}
        </div>
      ) : null}

      {/* Overall Result Metrics (Section 15) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Total Score</div>
            <div
              data-testid="result-total-score"
              className="text-2xl font-semibold tabular-nums mt-1"
            >
              {Number(overall.total_score)}{" "}
              <span className="text-sm text-secondary font-normal">
                / {Number(overall.maximum_marks)}
              </span>
            </div>
            <div className="text-[11px] text-secondary tabular-nums mt-0.5">
              {Number(overall.score_percentage)}% of max
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Accuracy</div>
            <div
              data-testid="result-accuracy"
              className="text-2xl font-semibold text-success tabular-nums mt-1"
            >
              {Number(overall.accuracy)}%
            </div>
            <div className="text-[11px] text-secondary tabular-nums mt-0.5">
              Attempt rate: {Number(overall.attempt_rate)}%
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">C / I / U</div>
            <div className="text-xl font-semibold tabular-nums mt-1">
              <span className="text-success">
                {Number(overall.correct_count)}
              </span>{" "}
              /{" "}
              <span className="text-error">
                {Number(overall.incorrect_count)}
              </span>{" "}
              /{" "}
              <span className="text-secondary">
                {Number(overall.unattempted_count)}
              </span>
            </div>
            <div className="text-[11px] text-muted mt-0.5">
              Correct / Incorrect / Unattempted
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Negative Marks Lost</div>
            <div className="text-2xl font-semibold text-error tabular-nums mt-1">
              −{Number(overall.negative_marks_lost)}
            </div>
            <div className="text-[11px] text-secondary mt-0.5">
              Penalty from incorrect answers
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Time Consumed</div>
            <div className="text-xl font-semibold tabular-nums mt-1">
              {formatDurationHuman(Number(overall.elapsed_seconds))}
            </div>
            <div className="text-[11px] text-secondary tabular-nums mt-0.5">
              Active Q view:{" "}
              {formatDurationHuman(Number(overall.active_question_seconds))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Integrity Log</div>
            <div className="text-xl font-semibold tabular-nums mt-1 flex items-center gap-1.5">
              <ShieldAlert className="h-4 w-4 text-accent" />
              {integrity.tab_switch_count} switches
            </div>
            <div className="text-[11px] text-secondary tabular-nums mt-0.5">
              Away ~{integrity.approximate_away_seconds}s
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Estimated JEE Main Percentile & AIR Card */}
      {overall.estimated_percentile !== null &&
      overall.estimated_percentile !== undefined ? (
        <Card data-testid="result-percentile-card">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">
                  Estimated JEE Main Percentile &amp; All India Rank
                </CardTitle>
                <CardDescription>
                  Reference model: {String(overall.percentile_dataset_name ?? "Default")} (v
                  {Number(overall.percentile_dataset_version ?? 1)}) • Population:{" "}
                  {formatIndianNumber(
                    Number(
                      overall.assumed_candidate_population ??
                        DEFAULT_CANDIDATE_POPULATION
                    )
                  )}
                </CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {Boolean(overall.is_practice_estimate) ? (
                  <Badge variant="warning">Practice Estimate (Reattempt)</Badge>
                ) : null}
                <Badge
                  variant={
                    overall.percentile_confidence === "high"
                      ? "success"
                      : overall.percentile_confidence === "medium"
                        ? "default"
                        : "warning"
                  }
                >
                  Confidence: {String(overall.percentile_confidence ?? "low")}
                </Badge>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="p-3 rounded-lg border border-border bg-elevated">
                <div className="text-xs text-secondary">Estimated Percentile</div>
                <div
                  data-testid="result-estimated-percentile"
                  className="text-2xl font-semibold tabular-nums mt-1"
                >
                  {formatPercentile(Number(overall.estimated_percentile))}
                </div>
              </div>
              <div className="p-3 rounded-lg border border-border bg-elevated">
                <div className="text-xs text-secondary">Estimated AIR</div>
                <div
                  data-testid="result-estimated-air"
                  className="text-2xl font-semibold tabular-nums mt-1"
                >
                  {formatIndianNumber(Number(overall.estimated_air))}
                </div>
              </div>
              {(["physics", "chemistry", "mathematics"] as const).map((subj) => {
                const sp = (overall.subject_percentiles ?? {}) as Record<
                  string,
                  number | null | undefined
                >;
                const val = sp[subj];
                return (
                  <div
                    key={subj}
                    className="p-3 rounded-lg border border-border bg-surface"
                  >
                    <div className="text-xs text-secondary capitalize">
                      {subj} Percentile
                    </div>
                    <div className="text-sm font-semibold tabular-nums mt-1">
                      {typeof val === "number"
                        ? formatPercentile(val)
                        : "Insufficient reference data"}
                    </div>
                  </div>
                );
              })}
            </div>

            {overall.estimated_percentile_lower !== null &&
            overall.estimated_percentile_upper !== null ? (
              <div className="flex flex-wrap items-center gap-4 text-xs text-secondary tabular-nums">
                <span>
                  Historical estimate range:{" "}
                  <strong className="text-foreground">
                    {formatPercentile(Number(overall.estimated_percentile_lower))}–
                    {formatPercentile(Number(overall.estimated_percentile_upper))}
                  </strong>
                </span>
                {overall.estimated_air_lower !== null &&
                overall.estimated_air_upper !== null ? (
                  <span>
                    Estimated AIR range:{" "}
                    <strong className="text-foreground">
                      {formatIndianNumber(Number(overall.estimated_air_lower))}–
                      {formatIndianNumber(Number(overall.estimated_air_upper))}
                    </strong>
                  </span>
                ) : null}
              </div>
            ) : null}

            <p className="text-[11px] text-secondary">
              {getPercentileDisclosureText(
                Number(
                  overall.assumed_candidate_population ??
                    DEFAULT_CANDIDATE_POPULATION
                )
              )}
            </p>
          </CardContent>
        </Card>
      ) : null}

      {/* Shared Examination Head-to-Head Comparison (Section 15) */}
      {sharedComp ? (
        <Card data-testid="shared-head-to-head-card">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Trophy className="h-4 w-4 text-warning" />
                  Shared Room Head-to-Head Comparison
                </CardTitle>
                <CardDescription>
                  JEE DUO Rank #{Number(sharedComp.jee_duo_rank)} • Outcome:{" "}
                  {String(sharedComp.winner) === "Tie"
                    ? "Exact Tie"
                    : `${String(sharedComp.winner)} leads`}
                </CardDescription>
              </div>
              <Button asChild variant="outline" size="xs">
                <Link
                  href={`/results/${String(sharedComp.partner_attempt_id)}`}
                >
                  Open {String(sharedComp.partner_name).split(" ")[0]}&apos;s
                  Full Scorecard
                </Link>
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl border border-kunal/35 bg-kunal/10 space-y-1 tabular-nums">
                <div className="text-xs font-medium text-secondary">
                  {String(att.owner_name)}
                </div>
                <div className="text-2xl font-semibold">
                  {Number(overall.total_score)} / {Number(overall.maximum_marks)}
                </div>
                <div className="text-xs text-secondary">
                  Accuracy {Number(overall.accuracy)}% • Attempt Rate{" "}
                  {Number(overall.attempt_rate)}% • Negatives −
                  {Number(overall.negative_marks_lost)}
                </div>
              </div>

              <div className="p-4 rounded-xl border border-vaishnavi/35 bg-vaishnavi/10 space-y-1 tabular-nums">
                <div className="text-xs font-medium text-secondary">
                  {String(sharedComp.partner_name)}
                </div>
                <div className="text-2xl font-semibold">
                  {Number(sharedComp.partner_score)} /{" "}
                  {Number(overall.maximum_marks)}
                </div>
                <div className="text-xs text-secondary">
                  Accuracy {Number(sharedComp.partner_accuracy)}% • Attempt Rate{" "}
                  {Number(sharedComp.partner_attempt_rate)}% • Negatives −
                  {Number(sharedComp.partner_negative_marks)}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-lg bg-elevated/50 border border-border">
                <div className="font-medium text-error">Common Incorrect</div>
                <div className="text-secondary mt-1 tabular-nums">
                  {(sharedComp.common_incorrect_questions as number[]).length > 0
                    ? `Q${(sharedComp.common_incorrect_questions as number[])
                        .slice(0, 12)
                        .join(", Q")}`
                    : "None"}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated/50 border border-border">
                <div className="font-medium text-kunal">
                  Only {String(att.owner_name).split(" ")[0]} Correct
                </div>
                <div className="text-secondary mt-1 tabular-nums">
                  {(sharedComp.only_owner_correct_questions as number[]).length >
                  0
                    ? `Q${(sharedComp.only_owner_correct_questions as number[])
                        .slice(0, 12)
                        .join(", Q")}`
                    : "None"}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated/50 border border-border">
                <div className="font-medium text-vaishnavi">
                  Only {String(sharedComp.partner_name).split(" ")[0]} Correct
                </div>
                <div className="text-secondary mt-1 tabular-nums">
                  {(sharedComp.only_partner_correct_questions as number[])
                    .length > 0
                    ? `Q${(
                        sharedComp.only_partner_correct_questions as number[]
                      )
                        .slice(0, 12)
                        .join(", Q")}`
                    : "None"}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated/50 border border-border">
                <div className="font-medium text-secondary">
                  Both Left Unattempted
                </div>
                <div className="text-secondary mt-1 tabular-nums">
                  {(sharedComp.both_unattempted_questions as number[]).length > 0
                    ? `Q${(sharedComp.both_unattempted_questions as number[])
                        .slice(0, 12)
                        .join(", Q")}`
                    : "None"}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Subject-Wise Breakdown */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {subjects.map((sr) => (
          <Card key={String(sr.subject_id)}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle>{String(sr.subject_name)}</CardTitle>
                <span className="font-semibold text-base tabular-nums">
                  {Number(sr.score)} / {Number(sr.maximum_marks)}
                </span>
              </div>
            </CardHeader>
            <CardContent className="space-y-2.5 text-xs tabular-nums">
              <div className="flex justify-between">
                <span className="text-secondary">Correct / Incorrect / Unatt.</span>
                <span>
                  <strong className="text-success">
                    {Number(sr.correct_count)}
                  </strong>{" "}
                  /{" "}
                  <strong className="text-error">
                    {Number(sr.incorrect_count)}
                  </strong>{" "}
                  / {Number(sr.unattempted_count)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Accuracy</span>
                <strong>{Number(sr.accuracy)}%</strong>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Negative Marks</span>
                <span className="text-error">
                  −{Number(sr.negative_marks_lost)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-secondary">Active Time</span>
                <span>{formatDurationHuman(Number(sr.time_spent))}</span>
              </div>
              {(sr.strongest_chapters as string[])?.length > 0 ? (
                <div className="pt-1 border-t border-border text-[11px]">
                  <span className="text-success font-medium">Strong: </span>
                  {(sr.strongest_chapters as string[]).join(", ")}
                </div>
              ) : null}
              {(sr.weakest_chapters as string[])?.length > 0 ? (
                <div className="text-[11px]">
                  <span className="text-warning font-medium">Needs work: </span>
                  {(sr.weakest_chapters as string[]).join(", ")}
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Question-by-Question Analysis & Mistake Note Editor */}
      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>
              Question-by-Question Analysis ({filteredQuestions.length})
            </CardTitle>
            <CardDescription>
              Review official keys, step-by-step solutions, active time spent, and log private mistake notes.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2 no-print">
            <SelectField
              value={outcomeFilter}
              onChange={(e) => setOutcomeFilter(e.target.value)}
              className="w-40 text-xs h-8"
            >
              <option value="all">All Outcomes</option>
              <option value="correct">Correct</option>
              <option value="incorrect">Incorrect</option>
              <option value="unattempted">Unattempted</option>
              <option value="review">Marked for Review</option>
            </SelectField>
            <SelectField
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              className="w-36 text-xs h-8"
            >
              <option value="all">All Subjects</option>
              <option value="physics">Physics</option>
              <option value="chemistry">Chemistry</option>
              <option value="mathematics">Mathematics</option>
            </SelectField>
            <SelectField
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
              className="w-32 text-xs h-8"
            >
              <option value="all">Any Difficulty</option>
              <option value="easy">Easy</option>
              <option value="moderate">Moderate</option>
              <option value="hard">Hard</option>
            </SelectField>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {filteredQuestions.map((q) => {
            const qId = String(q.question_id);
            const outcome = String(q.correctness);
            const isCorrect =
              outcome === "correct" || outcome === "dropped_bonus";
            const isIncorrect = outcome === "incorrect";
            const accepted = (q.accepted_answers as string[]) ?? [];

            return (
              <div
                key={qId}
                className="p-4 rounded-xl border border-border bg-elevated/25 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm tabular-nums">
                      Q{Number(q.question_number)}
                    </span>
                    <Badge
                      variant={
                        isCorrect
                          ? "success"
                          : isIncorrect
                          ? "error"
                          : "outline"
                      }
                    >
                      {isCorrect ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : isIncorrect ? (
                        <XCircle className="h-3 w-3" />
                      ) : null}
                      {outcome.replace("_", " ")} (
                      {Number(q.marks_awarded) > 0 ? "+" : ""}
                      {Number(q.marks_awarded)})
                    </Badge>
                    <Badge variant="outline">
                      {String(q.subject_name)} • {String(q.chapter_display)}
                    </Badge>
                    <Badge variant="outline" className="capitalize">
                      {String(q.difficulty)}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-secondary inline-flex items-center gap-1 tabular-nums">
                      <Clock className="h-3 w-3" />
                      {Number(q.time_spent_seconds)}s
                    </span>
                    {isOwner ? (
                      <button
                        type="button"
                        onClick={() =>
                          void toggleBookmark(qId, Boolean(q.is_bookmarked))
                        }
                        className={`p-1 rounded hover:bg-elevated cursor-pointer ${
                          q.is_bookmarked ? "text-warning" : "text-secondary"
                        }`}
                        title="Toggle bookmark"
                      >
                        <Bookmark className="h-4 w-4" />
                      </button>
                    ) : null}
                  </div>
                </div>

                <MathText text={String(q.question_text)} className="text-sm" />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs p-2.5 rounded-lg bg-surface border border-border tabular-nums">
                  <div>
                    <span className="text-secondary">Candidate Answer: </span>
                    <strong
                      className={
                        isCorrect
                          ? "text-success"
                          : isIncorrect
                          ? "text-error"
                          : "text-muted"
                      }
                    >
                      {q.selected_answer ? String(q.selected_answer) : "Unattempted"}
                    </strong>
                  </div>
                  <div>
                    <span className="text-secondary">Accepted Official Key: </span>
                    <strong className="text-success">
                      {accepted.length > 0
                        ? accepted.join(" or ")
                        : String(q.dropped_status ?? "Dropped")}
                    </strong>
                  </div>
                </div>

                {/* Detailed Solution (Never fabricated — Section 8 Step 5) */}
                <div className="p-3 rounded-lg bg-surface/80 border border-border text-xs space-y-1">
                  <div className="font-semibold text-secondary">
                    Official Solution:
                  </div>
                  {q.solution_text ? (
                    <MathText text={String(q.solution_text)} />
                  ) : (
                    <p className="text-muted italic">
                      Correct answer is{" "}
                      {accepted.join(" / ") || "Dropped"}. A detailed step-by-step explanation has not been uploaded for this question.
                    </p>
                  )}
                </div>

                {/* Private Personal Mistake Note & Revision Button */}
                <div className="pt-1 flex flex-wrap items-center justify-between gap-2 text-xs no-print">
                  {q.personal_note ? (
                    <div className="text-secondary">
                      <strong className="text-foreground">
                        My Private Mistake Note
                        {q.mistake_type
                          ? ` (${
                              MISTAKE_CATEGORY_LABELS[
                                q.mistake_type as MistakeCategory
                              ] ?? String(q.mistake_type)
                            })`
                          : ""}
                        :
                      </strong>{" "}
                      {String(q.personal_note)}
                    </div>
                  ) : (
                    <span className="text-muted">
                      {isIncorrect || outcome === "unattempted"
                        ? "Auto-added to your Mistake Notebook."
                        : ""}
                    </span>
                  )}

                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setEditingNoteFor(editingNoteFor === qId ? null : qId);
                      setNoteDraft(String(q.personal_note ?? ""));
                      setCategoryDraft(
                        (q.mistake_type as MistakeCategory) ||
                          "conceptual_misunderstanding"
                      );
                      setMasteryDraft(
                        (q.mastery_status as MasteryStatus) || "needs_revision"
                      );
                    }}
                  >
                    {q.personal_note ? "Edit Mistake Note" : "Add Mistake Note"}
                  </Button>
                </div>

                {editingNoteFor === qId ? (
                  <div className="p-3 rounded-xl border border-accent/35 bg-surface space-y-3 no-print">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <SelectField
                        value={categoryDraft}
                        onChange={(e) =>
                          setCategoryDraft(e.target.value as MistakeCategory)
                        }
                        className="h-8 text-xs"
                      >
                        {Object.entries(MISTAKE_CATEGORY_LABELS).map(
                          ([val, lbl]) => (
                            <option key={val} value={val}>
                              {lbl}
                            </option>
                          )
                        )}
                      </SelectField>

                      <SelectField
                        value={masteryDraft}
                        onChange={(e) =>
                          setMasteryDraft(e.target.value as MasteryStatus)
                        }
                        className="h-8 text-xs"
                      >
                        {Object.entries(MASTERY_STATUS_LABELS).map(
                          ([val, lbl]) => (
                            <option key={val} value={val}>
                              {lbl}
                            </option>
                          )
                        )}
                      </SelectField>
                    </div>
                    <Textarea
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="Write your private reflection on why this error happened and the key formula/step..."
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => setEditingNoteFor(null)}
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        disabled={savingNote}
                        onClick={() => void saveMistakeNote(qId)}
                      >
                        {savingNote ? "Saving..." : "Save Private Note"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}
