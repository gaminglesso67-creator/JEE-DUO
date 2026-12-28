"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  Eye,
  FileText,
  Play,
  RefreshCcw,
  ShieldAlert,
  Users,
  WifiOff,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { formatDurationHuman, formatISTDateTime } from "@/lib/utils";
import type { AttemptType, MarkingPolicy } from "@/lib/types";

interface AttemptHistoryRow {
  id: string;
  attempt_number: number;
  attempt_type: AttemptType;
  exam_mode: string;
  status: string;
  submitted_at: string | null;
  total_score: number | null;
  maximum_marks: number;
  accuracy: number | null;
  correct_count: number | null;
  incorrect_count: number | null;
  unattempted_count: number | null;
  negative_marks_lost: number;
  elapsed_seconds: number | null;
  released_at: string | null;
}

export function TestDetailInstructionsClient({
  test,
  distribution,
  history,
  improvement,
}: {
  test: {
    id: string;
    title: string;
    description: string | null;
    category: string;
    source: string | null;
    exam_year: number | null;
    exam_shift: string | null;
    difficulty: string;
    version_id: string;
    version_number: number;
    presentation_mode: string;
    duration_seconds: number;
    maximum_marks: number;
    total_questions: number;
    marking_policy: MarkingPolicy;
    instructions: string | null;
    has_pdf: boolean;
  };
  distribution: Array<{
    subject_name: string;
    mcq_count: number;
    numerical_count: number;
  }>;
  history: AttemptHistoryRow[];
  improvement: {
    first_score: number;
    latest_score: number;
    best_score: number;
    latest_minus_first: number;
    best_minus_first: number;
    accuracy_improvement_pp: number;
    negative_marks_reduction: number;
    unanswered_reduction: number;
    avg_time_per_question_delta_sec: number;
  } | null;
}) {
  const router = useRouter();
  const [acknowledged, setAcknowledged] = React.useState(false);
  const [chosenMode, setChosenMode] = React.useState<
    "structured" | "original_pdf"
  >(
    test.presentation_mode === "original_pdf" ? "original_pdf" : "structured"
  );
  const [loadingAction, setLoadingAction] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const activeAttempt = history.find((h) => h.status === "in_progress");
  const releasedAttempts = history.filter((h) => Boolean(h.released_at));
  const releasedFullAttempts = releasedAttempts.filter(
    (h) => h.attempt_type === "initial" || h.attempt_type === "reattempt_full"
  );
  const latestReleasedSource =
    releasedFullAttempts.length > 0
      ? releasedFullAttempts[releasedFullAttempts.length - 1]
      : releasedAttempts.length > 0
      ? releasedAttempts[releasedAttempts.length - 1]
      : null;

  async function launchAttempt(
    attemptType: AttemptType,
    parentAttemptId?: string
  ) {
    setError(null);
    if (!acknowledged) {
      setError(
        "Please read and check the candidate acknowledgement box before starting."
      );
      return;
    }

    setLoadingAction(attemptType);
    try {
      const res = await fetch("/api/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          test_id: test.id,
          test_version_id: test.version_id,
          presentation_mode: chosenMode,
          attempt_type: attemptType,
          parent_attempt_id: parentAttemptId,
          acknowledged_instructions: true,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to start examination.");
        return;
      }
      router.push(`/exam/${data.attemptId}`);
    } catch {
      setError("Network error while creating examination attempt.");
    } finally {
      setLoadingAction(null);
    }
  }

  async function createSharedRoom() {
    setLoadingAction("room");
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", test_id: test.id }),
      });
      const data = await res.json();
      if (res.ok && data.roomId) {
        router.push(`/rooms/${data.roomId}`);
      } else {
        setError(data.error || "Could not create shared room.");
      }
    } finally {
      setLoadingAction(null);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="accent">
              {test.category.replace("_", " ").toUpperCase()}
            </Badge>
            <Badge variant="outline">Version v{test.version_number}</Badge>
            {test.exam_year ? (
              <Badge variant="outline">
                {test.exam_year} {test.exam_shift ?? ""}
              </Badge>
            ) : null}
          </div>
          <h1 className="type-page-title">{test.title}</h1>
          {test.description ? (
            <p className="text-sm text-secondary max-w-3xl">
              {test.description}
            </p>
          ) : null}
        </div>

        <Button
          type="button"
          variant="secondary"
          disabled={loadingAction === "room"}
          onClick={() => void createSharedRoom()}
        >
          <Users className="h-4 w-4" />
          {loadingAction === "room"
            ? "Opening Lobby..."
            : "Create Shared Room with Partner"}
        </Button>
      </div>

      {/* Section 9: Official NTA-Style Examination Instructions Screen */}
      <Card>
        <CardHeader>
          <CardTitle>Official Examination Instructions & Disclosures</CardTitle>
          <CardDescription>
            Read all marking, timer, offline synchronisation, integrity, and result-release policies carefully before confirming readiness.
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-6">
          {/* Summary Grid */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3.5 rounded-xl bg-elevated/60 border border-border">
              <div className="text-xs text-secondary">Total Questions</div>
              <div className="text-xl font-semibold tabular-nums mt-0.5">
                {test.total_questions}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-elevated/60 border border-border">
              <div className="text-xs text-secondary">Duration</div>
              <div className="text-xl font-semibold tabular-nums mt-0.5">
                {formatDurationHuman(test.duration_seconds)}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-elevated/60 border border-border">
              <div className="text-xs text-secondary">Maximum Marks</div>
              <div className="text-xl font-semibold tabular-nums mt-0.5">
                {test.maximum_marks}
              </div>
            </div>
            <div className="p-3.5 rounded-xl bg-elevated/60 border border-border">
              <div className="text-xs text-secondary">Marking Scheme</div>
              <div className="text-xl font-semibold tabular-nums mt-0.5">
                +{test.marking_policy.mcq.correct} /{" "}
                {test.marking_policy.mcq.incorrect} / 0
              </div>
            </div>
          </div>

          {/* Subject Distribution */}
          <div>
            <h3 className="text-sm font-semibold mb-2.5">
              Subject & Section Distribution
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {distribution.map((d) => (
                <div
                  key={d.subject_name}
                  className="p-3 rounded-xl border border-border bg-elevated/35 text-xs space-y-1"
                >
                  <div className="font-semibold text-sm text-foreground">
                    {d.subject_name}
                  </div>
                  <div className="text-secondary tabular-nums">
                    Section A (MCQ): <strong>{d.mcq_count}</strong> • Section B
                    (Numerical): <strong>{d.numerical_count}</strong>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 5-State Question Palette Legend */}
          <div>
            <h3 className="text-sm font-semibold mb-2.5">
              NTA Question Palette States & Evaluation Rules
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg border border-border bg-elevated/30">
                <span className="h-7 w-7 rounded-md border border-dashed border-zinc-400 bg-zinc-700/40 text-foreground font-semibold flex items-center justify-center">
                  1
                </span>
                <span>1. Not visited — You have not opened the question yet.</span>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg border border-border bg-elevated/30">
                <span className="h-7 w-7 rounded-md bg-red-600 text-white font-semibold flex items-center justify-center">
                  2
                </span>
                <span>2. Not answered — Visited, no answer saved (0 marks).</span>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg border border-border bg-elevated/30">
                <span className="h-7 w-7 rounded-md bg-green-600 text-white font-semibold flex items-center justify-center">
                  3
                </span>
                <span>3. Answered — Saved and evaluated for marks.</span>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg border border-border bg-elevated/30">
                <span className="h-7 w-7 rounded-full bg-purple-700 text-white font-semibold flex items-center justify-center">
                  4
                </span>
                <span>
                  4. Marked for review (unanswered) — Receives 0 marks if left unanswered.
                </span>
              </div>
              <div className="flex items-center gap-2.5 p-2.5 rounded-lg border border-border bg-elevated/30 sm:col-span-2">
                <span className="relative h-7 w-7 rounded-full bg-purple-700 text-white font-semibold flex items-center justify-center shrink-0">
                  5
                  <span className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full bg-green-500 border-2 border-surface" />
                </span>
                <span>
                  5. Answered &amp; Marked for Review —{" "}
                  <strong className="text-foreground">
                    WILL BE EVALUATED NORMALLY
                  </strong>{" "}
                  according to official JEE Main CBT rules.
                </span>
              </div>
            </div>
          </div>

          {/* Disclosures */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3.5 rounded-xl border border-border bg-elevated/30 space-y-1">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <AlertCircle className="h-3.5 w-3.5 text-accent" />
                Server Timer & Auto-Submit
              </div>
              <p className="text-secondary">
                Remaining time is enforced by a server-established expiration timestamp. Refreshing, closing the tab, or changing device clock will NOT pause or extend the timer. Warnings appear at 30, 15, 5, and 1 minute remaining, followed by automatic server finalisation.
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-border bg-elevated/30 space-y-1">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <WifiOff className="h-3.5 w-3.5 text-warning" />
                Disconnection & Result Release
              </div>
              <p className="text-secondary">
                Responses queue locally in IndexedDB while offline and sync on reconnection. However, responses unsynchronised after server expiration cannot be accepted. Independent results release immediately unless an active shared room on the same paper is unreleased; shared room results release only after both attempts finalise.
              </p>
            </div>

            <div className="p-3.5 rounded-xl border border-border bg-elevated/30 space-y-1">
              <div className="font-semibold text-foreground flex items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 text-success" />
                Integrity & Tab-Switch Disclosure
              </div>
              <p className="text-secondary">
                Browser tab visibility and window focus changes are logged during the examination and displayed on the result report for transparent accountability. No webcam, microphone, or screen recording is used, and focus events never automatically deduct marks.
              </p>
            </div>
          </div>

          {test.instructions ? (
            <div className="p-3.5 rounded-xl border border-border bg-elevated/25 text-xs text-secondary whitespace-pre-wrap">
              <strong className="text-foreground block mb-1">
                Paper-Specific Notes:
              </strong>
              {test.instructions}
            </div>
          ) : null}

          {/* Presentation Mode Selector */}
          {test.has_pdf && test.presentation_mode !== "original_pdf" ? (
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <span className="text-xs font-medium text-secondary">
                Examination Interface Mode:
              </span>
              <button
                type="button"
                onClick={() => setChosenMode("structured")}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                  chosenMode === "structured"
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border text-secondary"
                }`}
              >
                Mode A — Structured NTA CBT
              </button>
              <button
                type="button"
                onClick={() => setChosenMode("original_pdf")}
                className={`px-3 py-1.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer ${
                  chosenMode === "original_pdf"
                    ? "border-accent bg-accent/15 text-accent"
                    : "border-border text-secondary"
                }`}
              >
                <FileText className="h-3.5 w-3.5" />
                Mode B — Split-Screen Original PDF
              </button>
            </div>
          ) : null}

          {/* Mandatory Acknowledgement Checkbox */}
          <label className="flex items-start gap-3 p-4 rounded-xl border border-border-strong bg-elevated/50 cursor-pointer">
            <input
              type="checkbox"
              data-testid="acknowledge-instructions"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-0.5 h-4 w-4 rounded border-border"
            />
            <span className="text-xs text-foreground leading-relaxed">
              I have read and understood all examination instructions, marking rules (+
              {test.marking_policy.mcq.correct} / {test.marking_policy.mcq.incorrect} / 0), server-enforced deadline rules, offline synchronisation limitations, and tab-switch tracking disclosures. I am ready to begin.
            </span>
          </label>

          {error ? (
            <div
              role="alert"
              className="p-3 rounded-lg border border-error/40 bg-error/10 text-error text-xs"
            >
              {error}
            </div>
          ) : null}

          {/* Launch Controls */}
          <div className="flex flex-wrap items-center gap-3">
            {activeAttempt ? (
              <Button asChild size="lg">
                <Link href={`/exam/${activeAttempt.id}`}>
                  <Play className="h-4 w-4" />
                  Resume In-Progress Attempt #{activeAttempt.attempt_number}
                </Link>
              </Button>
            ) : (
              <Button
                type="button"
                size="lg"
                data-testid="start-exam-button"
                disabled={loadingAction !== null}
                onClick={() =>
                  void launchAttempt(
                    history.length === 0 ? "initial" : "reattempt_full"
                  )
                }
              >
                <Play className="h-4 w-4" />
                {loadingAction === "initial" ||
                loadingAction === "reattempt_full"
                  ? "Starting Examination..."
                  : history.length === 0
                  ? "Start Examination Independently"
                  : "Start Full-Paper Reattempt"}
              </Button>
            )}

            {latestReleasedSource ? (
              <>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={loadingAction !== null}
                  data-testid="reattempt-incorrect-btn"
                  onClick={() =>
                    void launchAttempt(
                      "reattempt_incorrect",
                      latestReleasedSource.id
                    )
                  }
                >
                  <RefreshCcw className="h-4 w-4" />
                  Reattempt Incorrect Only (
                  {latestReleasedSource.incorrect_count ?? 0})
                </Button>

                <Button
                  type="button"
                  variant="secondary"
                  disabled={loadingAction !== null}
                  data-testid="reattempt-unattempted-btn"
                  onClick={() =>
                    void launchAttempt(
                      "reattempt_unattempted",
                      latestReleasedSource.id
                    )
                  }
                >
                  <RefreshCcw className="h-4 w-4" />
                  Reattempt Unattempted Only (
                  {latestReleasedSource.unattempted_count ?? 0})
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  disabled={loadingAction !== null}
                  onClick={() =>
                    void launchAttempt(
                      "reattempt_combined",
                      latestReleasedSource.id
                    )
                  }
                >
                  Practice Incorrect + Unattempted
                </Button>
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {/* Section 16: Reattempt History & Comparable Improvement Metrics */}
      {history.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Immutable Attempt History & Reattempt Progression</CardTitle>
            <CardDescription>
              Subset practice attempts are explicitly labelled separately and never mixed with full-paper raw scores.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {improvement ? (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-3.5 rounded-xl bg-elevated/50 border border-border text-xs">
                <div>
                  <div className="text-secondary">Latest − First (Full)</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5 text-success">
                    {improvement.latest_minus_first >= 0 ? "+" : ""}
                    {improvement.latest_minus_first} marks
                  </div>
                </div>
                <div>
                  <div className="text-secondary">Best − First (Full)</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5 text-accent">
                    +{improvement.best_minus_first} marks
                  </div>
                </div>
                <div>
                  <div className="text-secondary">Accuracy Gain</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">
                    {improvement.accuracy_improvement_pp >= 0 ? "+" : ""}
                    {improvement.accuracy_improvement_pp} pp
                  </div>
                </div>
                <div>
                  <div className="text-secondary">Negative Marks Reduced</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">
                    {improvement.negative_marks_reduction} marks
                  </div>
                </div>
                <div>
                  <div className="text-secondary">Unanswered Reduced</div>
                  <div className="text-base font-semibold tabular-nums mt-0.5">
                    {improvement.unanswered_reduction} Qs
                  </div>
                </div>
              </div>
            ) : null}

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-elevated text-secondary border-b border-border">
                  <tr>
                    <th className="p-2.5 text-left">Attempt</th>
                    <th className="p-2.5 text-left">Type</th>
                    <th className="p-2.5 text-left">Mode</th>
                    <th className="p-2.5 text-left">Date (IST)</th>
                    <th className="p-2.5 text-left">Score</th>
                    <th className="p-2.5 text-left">Accuracy</th>
                    <th className="p-2.5 text-left">+C / −I / U</th>
                    <th className="p-2.5 text-left">Duration</th>
                    <th className="p-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {history.map((h) => {
                    const isSubset =
                      h.attempt_type !== "initial" &&
                      h.attempt_type !== "reattempt_full";
                    return (
                      <tr key={h.id}>
                        <td className="p-2.5 font-semibold tabular-nums">
                          Attempt #{h.attempt_number}
                        </td>
                        <td className="p-2.5">
                          <Badge variant={isSubset ? "warning" : "default"}>
                            {isSubset
                              ? `Seen Subset (${h.attempt_type.replace("reattempt_", "")})`
                              : h.attempt_type === "initial"
                              ? "First Full Attempt"
                              : "Full Paper Reattempt"}
                          </Badge>
                        </td>
                        <td className="p-2.5 capitalize">
                          {h.exam_mode.replace("_", " ")}
                        </td>
                        <td className="p-2.5 tabular-nums text-secondary">
                          {formatISTDateTime(h.submitted_at)}
                        </td>
                        <td className="p-2.5 font-semibold tabular-nums">
                          {h.released_at && h.total_score !== null ? (
                            `${h.total_score} / ${h.maximum_marks}`
                          ) : h.status === "in_progress" ? (
                            <span className="text-accent">In Progress</span>
                          ) : (
                            <span className="text-warning">
                              Awaiting Partner
                            </span>
                          )}
                        </td>
                        <td className="p-2.5 tabular-nums">
                          {h.released_at && h.accuracy !== null
                            ? `${h.accuracy}%`
                            : "—"}
                        </td>
                        <td className="p-2.5 tabular-nums">
                          {h.released_at ? (
                            <span>
                              <span className="text-success">
                                {h.correct_count}
                              </span>{" "}
                              /{" "}
                              <span className="text-error">
                                {h.incorrect_count}
                              </span>{" "}
                              /{" "}
                              <span className="text-secondary">
                                {h.unattempted_count}
                              </span>
                            </span>
                          ) : (
                            "—"
                          )}
                        </td>
                        <td className="p-2.5 tabular-nums text-secondary">
                          {h.elapsed_seconds
                            ? formatDurationHuman(h.elapsed_seconds)
                            : "—"}
                        </td>
                        <td className="p-2.5 text-right">
                          {h.status === "in_progress" ? (
                            <Button asChild size="xs">
                              <Link href={`/exam/${h.id}`}>Resume</Link>
                            </Button>
                          ) : (
                            <Button asChild variant="outline" size="xs">
                              <Link href={`/results/${h.id}`}>
                                <Eye className="h-3.5 w-3.5" />
                                {h.released_at ? "Report" : "Status"}
                              </Link>
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
