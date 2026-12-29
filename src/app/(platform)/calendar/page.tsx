"use client";

import * as React from "react";
import Link from "next/link";
import {
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Clock,
  Plus,
  Trash2,
} from "lucide-react";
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
import { ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatISTDateTime } from "@/lib/utils";

interface CalendarDayEvent {
  id: string;
  kind: "scheduled" | "completed" | "revision";
  dateKey: string; // YYYY-MM-DD in IST
  title: string;
  subtitle?: string;
  href?: string;
  rawId?: string;
  timeLabel?: string;
}

function toIstDateKey(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  // Format YYYY-MM-DD in Asia/Kolkata
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(d);
  const y = parts.find((p) => p.type === "year")?.value;
  const m = parts.find((p) => p.type === "month")?.value;
  const day = parts.find((p) => p.type === "day")?.value;
  return y && m && day ? `${y}-${m}-${day}` : null;
}

function toIstTimeLabel(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(d);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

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

  // Calendar view state (year, 0-indexed month)
  const todayIstKey = React.useMemo(
    () => toIstDateKey(new Date().toISOString()) ?? "2026-12-29",
    []
  );
  const [viewYear, setViewYear] = React.useState<number>(() =>
    Number(todayIstKey.slice(0, 4))
  );
  const [viewMonth, setViewMonth] = React.useState<number>(
    () => Number(todayIstKey.slice(5, 7)) - 1
  );
  const [selectedDateKey, setSelectedDateKey] = React.useState<string>(
    todayIstKey
  );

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
        fetch("/api/calendar", { cache: "no-store" }),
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
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function handleSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim() || !dateIst) return;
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

  async function handleDeleteScheduled(id: string) {
    await fetch(`/api/calendar?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    await load();
  }

  // Group all calendar events by YYYY-MM-DD (IST)
  const eventsByDate = React.useMemo(() => {
    const map = new Map<string, CalendarDayEvent[]>();
    const push = (ev: CalendarDayEvent) => {
      const list = map.get(ev.dateKey) ?? [];
      list.push(ev);
      map.set(ev.dateKey, list);
    };

    for (const s of scheduled) {
      const dk = toIstDateKey(String(s.scheduled_at ?? ""));
      if (!dk) continue;
      push({
        id: `sched-${String(s.id)}`,
        rawId: String(s.id),
        kind: "scheduled",
        dateKey: dk,
        title: String(s.title ?? "Scheduled Exam"),
        subtitle: `${String(s.event_category ?? "").replace(/_/g, " ")} • ${Number(
          s.duration_minutes ?? 0
        )} min`,
        timeLabel: toIstTimeLabel(String(s.scheduled_at ?? "")),
        href: s.test_id ? `/tests/${String(s.test_id)}` : undefined,
      });
    }

    for (const c of completed) {
      const dk = toIstDateKey(String(c.submitted_at ?? ""));
      if (!dk) continue;
      const who = c.display_name ? `${String(c.display_name).split(" ")[0]}: ` : "";
      const scoreStr =
        c.total_score !== null && c.total_score !== undefined
          ? `${Number(c.total_score)}/${Number(c.maximum_marks ?? 300)}`
          : "Submitted";
      push({
        id: `comp-${String(c.attempt_id)}`,
        kind: "completed",
        dateKey: dk,
        title: `${who}${String(c.test_title ?? "Test")}`,
        subtitle: `Score: ${scoreStr}`,
        timeLabel: toIstTimeLabel(String(c.submitted_at ?? "")),
        href: `/results/${String(c.attempt_id)}`,
      });
    }

    for (const r of revisions) {
      const dk = toIstDateKey(String(r.next_revision_at ?? ""));
      if (!dk) continue;
      push({
        id: `rev-${String(r.id)}`,
        kind: "revision",
        dateKey: dk,
        title: `Revision: ${String(r.chapter_name ?? r.subject_name ?? "Mistake")}`,
        subtitle: String(r.subject_name ?? ""),
        href: "/revision",
      });
    }

    return map;
  }, [scheduled, completed, revisions]);

  // Build 6-week (or 5-week) monthly grid cells
  const calendarCells = React.useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1);
    const startWeekday = firstDay.getDay(); // 0=Sun
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{
      dateKey: string | null;
      dayNumber: number | null;
    }> = [];

    for (let i = 0; i < startWeekday; i++) {
      cells.push({ dateKey: null, dayNumber: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const mm = String(viewMonth + 1).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      cells.push({
        dateKey: `${viewYear}-${mm}-${dd}`,
        dayNumber: d,
      });
    }
    while (cells.length % 7 !== 0) {
      cells.push({ dateKey: null, dayNumber: null });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const monthTitle = new Intl.DateTimeFormat("en-IN", {
    month: "long",
    year: "numeric",
  }).format(new Date(viewYear, viewMonth, 1));

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const jumpToday = () => {
    setViewYear(Number(todayIstKey.slice(0, 4)));
    setViewMonth(Number(todayIstKey.slice(5, 7)) - 1);
    setSelectedDateKey(todayIstKey);
  };

  const selectedDayEvents = eventsByDate.get(selectedDateKey) ?? [];

  if (loading) return <PageSkeleton cards={4} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Shared Examination Calendar</h1>
          <p className="text-sm text-secondary mt-1">
            Scheduled tests, completed attempts, and revision milestones displayed by date (IST).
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

      {/* Monthly Calendar Grid + Selected Day Details */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <Card className="xl:col-span-8">
          <CardHeader className="pb-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarIcon className="h-4 w-4 text-accent" />
                <CardTitle className="text-lg">{monthTitle}</CardTitle>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={prevMonth}
                  aria-label="Previous month"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  onClick={jumpToday}
                >
                  Today
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={nextMonth}
                  aria-label="Next month"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-secondary pt-1">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-accent" />
                Scheduled Exam
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-success" />
                Completed Test
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-warning" />
                Revision Due
              </span>
            </div>
          </CardHeader>

          <CardContent className="p-2 sm:p-4">
            <div className="grid grid-cols-7 gap-1 mb-1">
              {WEEKDAYS.map((day) => (
                <div
                  key={day}
                  className="text-center text-[11px] font-medium text-secondary py-1.5"
                >
                  {day}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1">
              {calendarCells.map((cell, idx) => {
                if (!cell.dateKey || cell.dayNumber === null) {
                  return (
                    <div
                      key={`empty-${idx}`}
                      className="min-h-20 sm:min-h-24 rounded-lg bg-elevated/20 border border-transparent"
                    />
                  );
                }

                const dayEvents = eventsByDate.get(cell.dateKey) ?? [];
                const isToday = cell.dateKey === todayIstKey;
                const isSelected = cell.dateKey === selectedDateKey;

                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => {
                      setSelectedDateKey(cell.dateKey!);
                      if (isAdmin && !dateIst) {
                        setDateIst(`${cell.dateKey!}T09:00`);
                      }
                    }}
                    className={`min-h-20 sm:min-h-24 p-1.5 rounded-lg border text-left flex flex-col gap-1 transition-colors cursor-pointer overflow-hidden ${
                      isSelected
                        ? "border-accent bg-accent/10"
                        : isToday
                        ? "border-accent/50 bg-elevated/60"
                        : "border-border bg-surface hover:bg-elevated/50"
                    }`}
                  >
                    <div className="flex items-center justify-between w-full">
                      <span
                        className={`text-xs font-semibold tabular-nums px-1.5 py-0.5 rounded-md ${
                          isToday
                            ? "bg-accent text-accent-foreground"
                            : "text-foreground"
                        }`}
                      >
                        {cell.dayNumber}
                      </span>
                      {dayEvents.length > 0 ? (
                        <span className="text-[10px] text-secondary tabular-nums">
                          {dayEvents.length}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex flex-col gap-1 w-full overflow-hidden">
                      {dayEvents.slice(0, 3).map((ev) => (
                        <div
                          key={ev.id}
                          title={`${ev.title}${ev.subtitle ? ` — ${ev.subtitle}` : ""}`}
                          className={`text-[10px] leading-tight px-1.5 py-0.5 rounded truncate font-medium ${
                            ev.kind === "scheduled"
                              ? "bg-accent/20 text-accent border border-accent/30"
                              : ev.kind === "completed"
                              ? "bg-success/15 text-success border border-success/30"
                              : "bg-warning/15 text-warning border border-warning/30"
                          }`}
                        >
                          {ev.title}
                        </div>
                      ))}
                      {dayEvents.length > 3 ? (
                        <div className="text-[10px] text-secondary pl-1">
                          +{dayEvents.length - 3} more
                        </div>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        {/* Selected Date Detail Panel */}
        <Card className="xl:col-span-4">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base tabular-nums">
                  {selectedDateKey}
                </CardTitle>
                <CardDescription>
                  {selectedDayEvents.length === 0
                    ? "No tests or revisions on this date"
                    : `${selectedDayEvents.length} item(s) on this date`}
                </CardDescription>
              </div>
              {isAdmin ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setDateIst(`${selectedDateKey}T09:00`)}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Schedule Here
                </Button>
              ) : null}
            </div>
          </CardHeader>
          <CardContent className="space-y-3">
            {selectedDayEvents.length === 0 ? (
              <p className="text-xs text-secondary py-4 text-center">
                Select any highlighted date on the calendar to inspect scheduled exams, completed scores, or due revisions.
              </p>
            ) : (
              selectedDayEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="p-3 rounded-lg border border-border bg-elevated/40 space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Badge
                        variant={
                          ev.kind === "scheduled"
                            ? "accent"
                            : ev.kind === "completed"
                            ? "success"
                            : "warning"
                        }
                        className="mb-1"
                      >
                        {ev.kind === "scheduled"
                          ? "Scheduled"
                          : ev.kind === "completed"
                          ? "Completed"
                          : "Revision Due"}
                      </Badge>
                      <div className="text-xs font-semibold text-foreground">
                        {ev.title}
                      </div>
                      {ev.subtitle ? (
                        <div className="text-[11px] text-secondary mt-0.5">
                          {ev.subtitle}
                          {ev.timeLabel ? ` • ${ev.timeLabel} IST` : ""}
                        </div>
                      ) : null}
                    </div>
                    {isAdmin && ev.kind === "scheduled" && ev.rawId ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => void handleDeleteScheduled(ev.rawId!)}
                        className="text-error hover:text-error"
                        aria-label="Remove scheduled event"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    ) : null}
                  </div>
                  {ev.href ? (
                    <Button asChild variant="secondary" size="xs" className="w-full">
                      <Link href={ev.href}>
                        {ev.kind === "completed"
                          ? "View Result"
                          : ev.kind === "revision"
                          ? "Open Revision"
                          : "Open Examination"}
                      </Link>
                    </Button>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>

      {/* Admin Schedule Examination Form */}
      {isAdmin ? (
        <Card>
          <CardHeader>
            <CardTitle>Schedule Examination or Milestone (Admin)</CardTitle>
            <CardDescription>
              Click any date cell above or pick a date/time below to schedule an exam for both students.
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
                <Label>Linked Published Exam (optional)</Label>
                <SelectField
                  value={linkedTestId}
                  onChange={(e) => {
                    setLinkedTestId(e.target.value);
                    const found = tests.find((t) => t.id === e.target.value);
                    if (found && !title.trim()) setTitle(found.title);
                  }}
                >
                  <option value="">None (Milestone / General)</option>
                  {tests.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <Label>Category</Label>
                <SelectField
                  value={eventCat}
                  onChange={(e) =>
                    setEventCat(e.target.value as typeof eventCat)
                  }
                >
                  <option value="full_mock">Full Mock</option>
                  <option value="subject_test">Subject Test</option>
                  <option value="chapter_test">Chapter Test</option>
                  <option value="revision_session">Revision Session</option>
                  <option value="milestone">Milestone</option>
                </SelectField>
              </div>
              <div>
                <Label>Date &amp; Time (IST)</Label>
                <Input
                  required
                  type="datetime-local"
                  value={dateIst}
                  onChange={(e) => setDateIst(e.target.value)}
                />
              </div>
              <div>
                <Label>Duration (minutes)</Label>
                <Input
                  type="number"
                  min={15}
                  max={360}
                  value={durationMin}
                  onChange={(e) => setDurationMin(Number(e.target.value) || 180)}
                />
              </div>
              <div>
                <Label>Notes (optional)</Label>
                <Textarea
                  rows={1}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Join shared room 5 min early"
                />
              </div>
              <div className="sm:col-span-2 lg:col-span-3">
                <Button type="submit" size="sm">
                  <Plus className="h-4 w-4" />
                  Add to Shared Calendar
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
