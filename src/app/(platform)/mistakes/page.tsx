"use client";

import * as React from "react";
import Link from "next/link";
import { BookX, Download, Eye, Lock, Save, Share2 } from "lucide-react";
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
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { MathText } from "@/components/ui/math-text";
import {
  MASTERY_STATUS_LABELS,
  MISTAKE_CATEGORY_LABELS,
  type MasteryStatus,
  type MistakeCategory,
} from "@/lib/types";
import { formatISTDate } from "@/lib/utils";

export default function MistakeNotebookPage() {
  const [notes, setNotes] = React.useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  // Filters
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [statusFilter, setStatusFilter] = React.useState("all");
  const [categoryFilter, setCategoryFilter] = React.useState("all");

  // Active edit state
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [draftText, setDraftText] = React.useState("");
  const [draftType, setDraftType] = useStateOrNull<MistakeCategory>(null);
  const [draftMastery, setDraftMastery] =
    React.useState<MasteryStatus>("needs_revision");
  const [draftShared, setDraftShared] = React.useState<"private" | "shared">(
    "private"
  );
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/mistakes");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load mistake notebook.");
        return;
      }
      setNotes(data.notes ?? []);
    } catch {
      setError("Network error loading mistake notebook.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  const filtered = notes.filter((n) => {
    if (subjectFilter !== "all" && n.subject_code !== subjectFilter)
      return false;
    if (statusFilter !== "all" && n.mastery_status !== statusFilter)
      return false;
    if (categoryFilter !== "all" && (n.mistake_type ?? "unclassified") !== categoryFilter)
      return false;
    return true;
  });

  async function saveNoteUpdate(questionId: string) {
    setSaving(true);
    try {
      const res = await fetch("/api/mistakes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question_id: questionId,
          mistake_type: draftType,
          personal_note: draftText,
          mastery_status: draftMastery,
          shared_status: draftShared,
        }),
      });
      if (res.ok) {
        setEditingId(null);
        await load();
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <PageSkeleton cards={4} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Mistake Notebook</h1>
          <p className="text-sm text-secondary mt-1">
            Incorrect and unattempted questions are captured automatically. Personal explanations stay strictly private unless you explicitly share a note.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/revision">Open Spaced-Repetition Queue</Link>
          </Button>
          <Button asChild variant="outline" size="sm">
            <a href="/api/export?scope=mistakes" download>
              <Download className="h-4 w-4" />
              Export CSV
            </a>
          </Button>
        </div>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
          <SelectField
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
          >
            <option value="all">All Subjects</option>
            <option value="physics">Physics</option>
            <option value="chemistry">Chemistry</option>
            <option value="mathematics">Mathematics</option>
          </SelectField>

          <SelectField
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="all">All Mastery Statuses</option>
            {Object.entries(MASTERY_STATUS_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </SelectField>

          <SelectField
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">All Error Classifications</option>
            <option value="unclassified">Not Yet Classified</option>
            {Object.entries(MISTAKE_CATEGORY_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </SelectField>
        </CardContent>
      </Card>

      {filtered.length === 0 ? (
        <EmptyState
          icon={<BookX className="h-5 w-5" />}
          title="No mistakes matching current filters"
          description="Questions missed or left unattempted in completed exams are automatically recorded here for systematic error elimination."
        />
      ) : (
        <div className="space-y-4">
          {filtered.map((item) => {
            const id = String(item.id);
            const qId = String(item.question_id);
            const accepted = Array.isArray(item.accepted_answers)
              ? (item.accepted_answers as string[])
              : [];

            return (
              <Card key={id}>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="accent">{String(item.subject_name)}</Badge>
                      <Badge variant="outline">
                        {String(item.chapter_name ?? "Unclassified")}
                      </Badge>
                      <Badge
                        variant={
                          item.mastery_status === "mastered"
                            ? "success"
                            : item.mastery_status === "corrected"
                            ? "accent"
                            : "warning"
                        }
                      >
                        {MASTERY_STATUS_LABELS[
                          item.mastery_status as MasteryStatus
                        ] ?? String(item.mastery_status)}
                      </Badge>
                      {Number(item.occurrence_count ?? 1) >= 2 ? (
                        <Badge variant="error">
                          Repeated ×{Number(item.occurrence_count)}
                        </Badge>
                      ) : null}
                      {item.mistake_type ? (
                        <Badge variant="default">
                          {
                            MISTAKE_CATEGORY_LABELS[
                              item.mistake_type as MistakeCategory
                            ]
                          }
                        </Badge>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-2 text-xs text-secondary">
                      {item.shared_status === "shared" ? (
                        <span className="inline-flex items-center gap-1 text-accent">
                          <Share2 className="h-3 w-3" />
                          Shared ({String(item.owner_name)})
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1">
                          <Lock className="h-3 w-3" />
                          Private
                        </span>
                      )}
                      <span>
                        Next rev: {formatISTDate(String(item.next_revision_at ?? ""))}
                      </span>
                    </div>
                  </div>
                  <CardTitle className="text-sm mt-1">
                    {String(item.test_title)} — Q{Number(item.question_number)}
                  </CardTitle>
                </CardHeader>

                <CardContent className="space-y-3 text-xs">
                  <MathText
                    text={String(item.question_text)}
                    className="text-sm text-foreground"
                  />

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2.5 rounded-lg bg-elevated/60 border border-border tabular-nums">
                    <div>
                      <span className="text-secondary">Previous Answer: </span>
                      <strong className="text-error">
                        {item.previous_answer
                          ? String(item.previous_answer)
                          : "Unattempted"}
                      </strong>
                    </div>
                    <div>
                      <span className="text-secondary">Official Answer: </span>
                      <strong className="text-success">
                        {accepted.length > 0
                          ? accepted.join(" / ")
                          : "Locked until release"}
                      </strong>
                    </div>
                  </div>

                  {item.personal_note ? (
                    <div className="p-3 rounded-lg border border-border bg-surface">
                      <div className="font-semibold text-secondary mb-1">
                        Personal Explanation:
                      </div>
                      <p className="whitespace-pre-wrap text-foreground">
                        {String(item.personal_note)}
                      </p>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    {item.attempt_id ? (
                      <Button asChild variant="ghost" size="xs">
                        <Link href={`/results/${String(item.attempt_id)}`}>
                          <Eye className="h-3.5 w-3.5" />
                          Open Source Attempt
                        </Link>
                      </Button>
                    ) : (
                      <span />
                    )}

                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setEditingId(editingId === id ? null : id);
                        setDraftText(String(item.personal_note ?? ""));
                        setDraftType(
                          (item.mistake_type as MistakeCategory) ?? null
                        );
                        setDraftMastery(
                          (item.mastery_status as MasteryStatus) ??
                            "needs_revision"
                        );
                        setDraftShared(
                          (item.shared_status as "private" | "shared") ??
                            "private"
                        );
                      }}
                    >
                      Classify &amp; Edit Note
                    </Button>
                  </div>

                  {editingId === id ? (
                    <div className="p-3.5 rounded-xl border border-accent/40 bg-elevated/40 space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <CardDescription className="mb-1">
                            Mistake Classification
                          </CardDescription>
                          <SelectField
                            value={draftType ?? ""}
                            onChange={(e) =>
                              setDraftType(
                                (e.target.value as MistakeCategory) || null
                              )
                            }
                            className="h-8 text-xs"
                          >
                            <option value="">Select classification...</option>
                            {Object.entries(MISTAKE_CATEGORY_LABELS).map(
                              ([k, lbl]) => (
                                <option key={k} value={k}>
                                  {lbl}
                                </option>
                              )
                            )}
                          </SelectField>
                        </div>

                        <div>
                          <CardDescription className="mb-1">
                            Mastery Status
                          </CardDescription>
                          <SelectField
                            value={draftMastery}
                            onChange={(e) =>
                              setDraftMastery(e.target.value as MasteryStatus)
                            }
                            className="h-8 text-xs"
                          >
                            {Object.entries(MASTERY_STATUS_LABELS).map(
                              ([k, lbl]) => (
                                <option key={k} value={k}>
                                  {lbl}
                                </option>
                              )
                            )}
                          </SelectField>
                        </div>

                        <div>
                          <CardDescription className="mb-1">
                            Note Privacy
                          </CardDescription>
                          <SelectField
                            value={draftShared}
                            onChange={(e) =>
                              setDraftShared(
                                e.target.value as "private" | "shared"
                              )
                            }
                            className="h-8 text-xs"
                          >
                            <option value="private">Private (Only Me)</option>
                            <option value="shared">
                              Shared with Partner
                            </option>
                          </SelectField>
                        </div>
                      </div>

                      <Textarea
                        value={draftText}
                        onChange={(e) => setDraftText(e.target.value)}
                        placeholder="Document the exact concept, formula, or sign error so you never repeat it..."
                      />

                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          disabled={saving}
                          onClick={() => void saveNoteUpdate(qId)}
                        >
                          <Save className="h-3.5 w-3.5" />
                          {saving ? "Saving..." : "Save Note"}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}

function useStateOrNull<T>(initial: T | null) {
  return React.useState<T | null>(initial);
}
