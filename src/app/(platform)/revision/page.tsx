"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Eye, Play, RefreshCcw, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SelectField,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { MathText } from "@/components/ui/math-text";

type RevisionMode =
  | "due_now"
  | "all_incorrect"
  | "repeated"
  | "physics"
  | "chemistry"
  | "mathematics";

export default function RevisionPage() {
  const router = useRouter();
  const [notes, setNotes] = React.useState<Array<Record<string, unknown>>>([]);
  const [intervals, setIntervals] = React.useState<number[]>([1, 3, 7, 14]);
  const [mode, setMode] = React.useState<RevisionMode>("due_now");
  const [selectedChapter, setSelectedChapter] = React.useState("all");
  const [currentIdx, setCurrentIdx] = React.useState(0);
  const [revealAnswer, setRevealAnswer] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [launchingCbt, setLaunchingCbt] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/mistakes");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load revision queue.");
        return;
      }
      setNotes(data.notes ?? []);
      setIntervals(data.revision_intervals_days ?? [1, 3, 7, 14]);
    } catch {
      setError("Network error loading revision system.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  const distinctChapters = React.useMemo(() => {
    const s = new Set<string>();
    for (const n of notes) {
      if (n.chapter_name) s.add(String(n.chapter_name));
    }
    return Array.from(s).sort();
  }, [notes]);

  const [mountNowMs] = React.useState(() => Date.now());

  const queue = React.useMemo(() => {
    return notes.filter((n) => {
      if (n.mastery_status === "mastered") return false;
      if (
        selectedChapter !== "all" &&
        String(n.chapter_name ?? "") !== selectedChapter
      ) {
        return false;
      }
      if (mode === "due_now") {
        if (!n.next_revision_at) return true;
        return new Date(String(n.next_revision_at)).getTime() <= mountNowMs;
      }
      if (mode === "all_incorrect") {
        return n.source_outcome === "incorrect";
      }
      if (mode === "repeated") {
        return Number(n.occurrence_count ?? 1) >= 2;
      }
      return n.subject_code === mode;
    });
  }, [notes, mode, selectedChapter, mountNowMs]);

  const activeItem = queue[currentIdx] ?? queue[0];

  async function recordRevisionOutcome(outcome: "advance" | "mastered" | "retry") {
    if (!activeItem) return;
    await fetch("/api/mistakes", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question_id: String(activeItem.question_id),
        mastery_status:
          outcome === "mastered"
            ? "mastered"
            : outcome === "advance"
            ? "practising"
            : "needs_revision",
        advance_revision_stage: outcome === "advance",
      }),
    });
    setRevealAnswer(false);
    setCurrentIdx(0);
    await load();
  }

  async function deleteRevisionLog(id: string) {
    if (!window.confirm("Remove this question from your revision logs?")) return;
    await fetch(`/api/mistakes?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    setRevealAnswer(false);
    setCurrentIdx(0);
    await load();
  }

  async function clearAllRevisionLogs() {
    if (
      !window.confirm(
        "Delete ALL of your revision & mistake logs? This cannot be undone."
      )
    ) {
      return;
    }
    await fetch("/api/mistakes?all=true", { method: "DELETE" });
    setRevealAnswer(false);
    setCurrentIdx(0);
    await load();
  }

  async function launchTimedCbtPractice() {
    if (queue.length === 0) return;
    // Group by test_version_id of first due item so CBT engine scores consistently
    const targetVersionId = String(queue[0].test_version_id);
    const matchingQuestionIds = queue
      .filter((q) => String(q.test_version_id) === targetVersionId)
      .map((q) => String(q.question_id));

    setLaunchingCbt(true);
    try {
      const res = await fetch("/api/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          test_version_id: targetVersionId,
          attempt_type: "revision_practice",
          custom_question_ids: matchingQuestionIds,
          acknowledged_instructions: true,
        }),
      });
      const data = await res.json();
      if (res.ok && data.attemptId) {
        router.push(`/exam/${data.attemptId}`);
      }
    } finally {
      setLaunchingCbt(false);
    }
  }

  if (loading) return <PageSkeleton cards={3} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Spaced-Repetition Revision Center</h1>
          <p className="text-sm text-secondary mt-1">
            Systematic revision intervals (Day {intervals.join(" → Day ")}) across due, subject-specific, chapter-specific, and repeated mistakes.
          </p>
        </div>

        {queue.length > 0 ? (
          <Button
            type="button"
            disabled={launchingCbt}
            onClick={() => void launchTimedCbtPractice()}
          >
            <Play className="h-4 w-4" />
            {launchingCbt
              ? "Launching CBT..."
              : "Practise Queue in Timed CBT Mode"}
          </Button>
        ) : null}
      </div>

      <Card>
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <SelectField
            value={mode}
            onChange={(e) => {
              setMode(e.target.value as RevisionMode);
              setCurrentIdx(0);
              setRevealAnswer(false);
            }}
          >
            <option value="due_now">Due for Revision Today</option>
            <option value="all_incorrect">All Incorrect Questions</option>
            <option value="repeated">Repeated Mistakes (2+ Occurrences)</option>
            <option value="physics">Physics Mistakes</option>
            <option value="chemistry">Chemistry Mistakes</option>
            <option value="mathematics">Mathematics Mistakes</option>
          </SelectField>

          <SelectField
            value={selectedChapter}
            onChange={(e) => {
              setSelectedChapter(e.target.value);
              setCurrentIdx(0);
              setRevealAnswer(false);
            }}
          >
            <option value="all">All Chapters</option>
            {distinctChapters.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </SelectField>
        </CardContent>
      </Card>

      {!activeItem ? (
        <EmptyState
          icon={<RefreshCcw className="h-5 w-5" />}
          title="Revision queue clear for this filter"
          description="All matching questions are scheduled for future intervals or marked Mastered. Switch the filter above to practise another subject or chapter."
        />
      ) : (
        <Card className="max-w-3xl mx-auto">
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Badge variant="accent">{String(activeItem.subject_name)}</Badge>
                <Badge variant="outline">
                  {String(activeItem.chapter_name ?? "Unclassified")}
                </Badge>
                <Badge variant="outline">
                  Stage {Number(activeItem.revision_stage ?? 0) + 1} (Day{" "}
                  {intervals[Number(activeItem.revision_stage ?? 0)] ?? 1})
                </Badge>
              </div>
              <span className="text-xs text-secondary tabular-nums">
                Card {currentIdx + 1} of {queue.length}
              </span>
            </div>
            <CardTitle className="mt-2">
              {String(activeItem.test_title)} — Question #
              {Number(activeItem.question_number)}
            </CardTitle>
            <CardDescription>
              Solve on paper before revealing the official key and your previous mistake note.
            </CardDescription>
          </CardHeader>

          <CardContent className="space-y-5">
            <MathText
              text={String(activeItem.question_text)}
              className="text-base"
            />

            {!revealAnswer ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => setRevealAnswer(true)}
              >
                <Eye className="h-4 w-4" />
                Reveal Answer, Solution &amp; Mistake Note
              </Button>
            ) : (
              <div className="space-y-4 pt-2 border-t border-border">
                <div className="grid grid-cols-2 gap-3 text-xs p-3 rounded-lg bg-elevated border border-border tabular-nums">
                  <div>
                    <span className="text-secondary">Your Previous Answer: </span>
                    <strong className="text-error">
                      {activeItem.previous_answer
                        ? String(activeItem.previous_answer)
                        : "Unattempted"}
                    </strong>
                  </div>
                  <div>
                    <span className="text-secondary">Official Key: </span>
                    <strong className="text-success">
                      {Array.isArray(activeItem.accepted_answers)
                        ? (activeItem.accepted_answers as string[]).join(" / ")
                        : "—"}
                    </strong>
                  </div>
                </div>

                {activeItem.solution_text ? (
                  <div className="p-3 rounded-lg bg-surface border border-border text-xs">
                    <div className="font-semibold text-secondary mb-1">
                      Official Explanation:
                    </div>
                    <MathText text={String(activeItem.solution_text)} />
                  </div>
                ) : null}

                {activeItem.personal_note ? (
                  <div className="p-3 rounded-lg bg-accent/10 border border-accent/30 text-xs">
                    <div className="font-semibold text-accent mb-1">
                      Your Personal Note:
                    </div>
                    <p>{String(activeItem.personal_note)}</p>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void recordRevisionOutcome("retry")}
                  >
                    Still Unsure (Repeat Tomorrow)
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => void recordRevisionOutcome("advance")}
                  >
                    Solved — Schedule Next Interval
                  </Button>
                  <Button
                    type="button"
                    variant="success"
                    size="sm"
                    onClick={() => void recordRevisionOutcome("mastered")}
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    Mark Mastered
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-error hover:text-error hover:bg-error/10"
                    onClick={() => void deleteRevisionLog(String(activeItem.id))}
                  >
                    <Trash2 className="h-4 w-4" />
                    Delete Log
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-error hover:text-error hover:bg-error/10"
                    onClick={() => void clearAllRevisionLogs()}
                  >
                    <Trash2 className="h-4 w-4" />
                    Clear All Logs
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
