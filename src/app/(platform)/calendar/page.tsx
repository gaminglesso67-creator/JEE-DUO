"use client";

import * as React from "react";
import Link from "next/link";
import { Calendar as CalendarIcon, Clock, Plus, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  SelectField,
  Textarea,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatISTDateTime } from "@/lib/utils";

export default function CalendarPage() {
  const [isAdmin, setIsAdmin] = React.useState(false);
  const [scheduled, setScheduled] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [completed, setCompleted] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [revisions, setRevisions] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [countdown, setCountdown] = React.useState<{
    jee_exam_target_date: string | null;
    jee_exam_label: string;
  } | null>(null);
  const [tests, setTests] = React.useState<
    Array<{ id: string; title: string }>
  >([]);

  // Admin schedule creation fields
  const [title, setTitle] = React.useState("");
  const [linkedTestId, setLinkedTestId] = React.useState("");
  const [eventCat, setEventCat] = React.useState<
    "full_mock" | "subject_test" | "chapter_test" | "revision_session" | "milestone"
  >("full_mock");
  const [dateIst, setDateIst] = React.useState("");
  const [durationMin, setDurationMin] = React.useState(180);
  const [notes, setNotes] = React.useState("");

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const [profRes, calRes, testsRes] = await Promise.all([
        fetch("/api/profile"),
        fetch("/api/calendar"),
        fetch("/api/tests"),
      ]);
      const profData = await profRes.json();
      const calData = await calRes.json();
      const testsData = await testsRes.json();

      if (!calRes.ok) {
        setError(calData.error || "Unable to load shared calendar.");
        return;
      }
      setIsAdmin(Boolean(profData.user?.isAdmin));
      setScheduled(calData.scheduled ?? []);
      setCompleted(calData.completed ?? []);
      setRevisions(calData.revisions ?? []);
      setCountdown(calData.countdown ?? null);
      setTests(testsData.tests ?? []);
    } catch {
      setError("Network error loading calendar.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function handleSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !dateIst) return;
    // Interpret datetime-local input in Asia/Kolkata (+05:30) and store UTC ISO
    const utcIso = new Date(`${dateIst}:00+05:30`).toISOString();
    const res = await fetch("/api/calendar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        test_id: linkedTestId || null,
        title: title.trim(),
        event_category: eventCat,
        duration_minutes: durationMin,
        scheduled_at: utcIso,
        notes: notes || null,
      }),
    });
    if (res.ok) {
      setTitle("");
      setDateIst("");
      setNotes("");
      await load();
    }
  }

  if (loading) return <PageSkeleton cards={4} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Shared Examination Calendar</h1>
          <p className="text-sm text-secondary mt-1">
            All timestamps are stored in UTC and displayed in Asia/Kolkata (IST). Scheduled exams never auto-start a shared room without both students confirming readiness.
          </p>
        </div>
        {countdown?.jee_exam_target_date ? (
          <Badge variant="accent">
            <Clock className="h-3.5 w-3.5" />
            {countdown.jee_exam_label}:{" "}
            {formatISTDateTime(countdown.jee_exam_target_date, {
              hour: undefined,
              minute: undefined,
            })}
          </Badge>
        ) : null}
      </div>

      {isAdmin ? (
        <Card>
          <CardHeader>
            <CardTitle>Schedule Examination or Milestone (Admin)</CardTitle>
            <CardDescription>
              Schedule an upcoming mock, revision block, or JEE milestone for both students.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={handleSchedule}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end"
            >
              <div>
                <Label>Event Title</Label>
                <Input
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Sunday Full Mock #5"
                />
              </div>
              <div>
                <Label>Category</Label>
                <SelectField
                  value={eventCat}
                  onChange={(e) =>
                    setEventCat(e.target.value as typeof eventCat)
                  }
                >
                  <option value="full_mock">Full Syllabus Mock</option>
                  <option value="subject_test">Subject Test</option>
                  <option value="chapter_test">Chapter Test</option>
                  <option value="revision_session">Revision Session</option>
                  <option value="milestone">JEE Milestone</option>
                </SelectField>
              </div>
              <div>
                <Label>Link Published Examination (Optional)</Label>
                <SelectField
                  value={linkedTestId}
                  onChange={(e) => setLinkedTestId(e.target.value)}
                >
                  <option value="">None / General Event</option>
                  {tests.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <Label>Date &amp; Time (Asia/Kolkata IST)</Label>
                <Input
                  required
                  type="datetime-local"
                  value={dateIst}
                  onChange={(e) => setDateIst(e.target.value)}
                />
              </div>
              <div>
                <Label>Duration (Minutes)</Label>
                <Input
                  type="number"
                  min={5}
                  max={600}
                  value={durationMin}
                  onChange={(e) => setDurationMin(Number(e.target.value))}
                />
              </div>
              <Button type="submit">
                <Plus className="h-4 w-4" />
                Add to Shared Calendar
              </Button>
              <div className="sm:col-span-2 lg:col-span-3">
                <Textarea
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Optional syllabus reminders or shared lobby target time..."
                  className="min-h-[60px]"
                />
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CalendarIcon className="h-4 w-4 text-accent" />
              Scheduled Assessments ({scheduled.length})
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {scheduled.length === 0 ? (
              <EmptyState
                title="No scheduled events"
                description="Scheduled mocks and revision milestones appear here in IST."
              />
            ) : (
              scheduled.map((ev) => (
                <div
                  key={String(ev.id)}
                  className="p-3 rounded-xl border border-border bg-elevated/40 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      {String(ev.title)}
                    </span>
                    {isAdmin ? (
                      <button
                        type="button"
                        onClick={async () => {
                          await fetch(`/api/calendar?id=${String(ev.id)}`, {
                            method: "DELETE",
                          });
                          void load();
                        }}
                        className="text-secondary hover:text-error cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    ) : null}
                  </div>
                  <div className="text-secondary tabular-nums">
                    {formatISTDateTime(String(ev.scheduled_at))} •{" "}
                    {Number(ev.duration_minutes)}m
                  </div>
                  {ev.test_id ? (
                    <Link
                      href={`/tests/${String(ev.test_id)}`}
                      className="text-accent hover:underline inline-block pt-1"
                    >
                      Open Linked Examination →
                    </Link>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>My Spaced-Repetition Due Dates</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {revisions.length === 0 ? (
              <p className="text-secondary py-6 text-center">
                No scheduled mistake revisions pending.
              </p>
            ) : (
              revisions.slice(0, 10).map((rev) => (
                <Link
                  key={String(rev.id)}
                  href="/revision"
                  className="block p-3 rounded-xl border border-border bg-elevated/35 hover:border-border-strong"
                >
                  <div className="font-medium">
                    {String(rev.subject_name)} — Q{Number(rev.question_number)}
                  </div>
                  <div className="text-secondary truncate">
                    {String(rev.test_title)}
                  </div>
                  <div className="text-warning tabular-nums mt-0.5">
                    Due: {formatISTDateTime(String(rev.next_revision_at))}
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Completed Examination Log</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {completed.length === 0 ? (
              <p className="text-secondary py-6 text-center">
                Completed examinations appear here automatically.
              </p>
            ) : (
              completed.slice(0, 10).map((c) => (
                <Link
                  key={String(c.attempt_id)}
                  href={`/results/${String(c.attempt_id)}`}
                  className="block p-3 rounded-xl border border-border bg-elevated/35 hover:border-border-strong"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium">{String(c.display_name)}</span>
                    <strong className="tabular-nums">
                      {Number(c.total_score)}/{Number(c.maximum_marks)}
                    </strong>
                  </div>
                  <div className="text-secondary truncate mt-0.5">
                    {String(c.test_title)}
                  </div>
                  <div className="text-muted tabular-nums mt-0.5">
                    {formatISTDateTime(String(c.submitted_at))}
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
