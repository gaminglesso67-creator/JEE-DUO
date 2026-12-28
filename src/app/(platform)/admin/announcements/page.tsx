"use client";

import * as React from "react";
import { Megaphone, Save, Trash2 } from "lucide-react";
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

export default function AdminAnnouncementsPage() {
  const [announcements, setAnnouncements] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [jeeLabel, setJeeLabel] = React.useState("JEE Main Target Session");
  const [jeeDate, setJeeDate] = React.useState("");
  const [streakMinQ, setStreakMinQ] = React.useState(5);
  const [streakMinSecs, setStreakMinSecs] = React.useState(60);
  const [minSampleSize, setMinSampleSize] = React.useState(5);

  const [annTitle, setAnnTitle] = React.useState("");
  const [annContent, setAnnContent] = React.useState("");
  const [annPriority, setAnnPriority] = React.useState<
    "normal" | "important" | "urgent"
  >("normal");

  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/announcements");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load settings.");
        return;
      }
      setAnnouncements(data.announcements ?? []);
      if (data.settings) {
        setJeeLabel(data.settings.jee_exam_label || "JEE Main Target Session");
        setJeeDate(
          data.settings.jee_exam_target_date
            ? new Date(data.settings.jee_exam_target_date)
                .toISOString()
                .slice(0, 10)
            : ""
        );
        setStreakMinQ(Number(data.settings.qualifying_streak_min_questions ?? 5));
        setStreakMinSecs(
          Number(data.settings.qualifying_streak_min_duration_seconds ?? 60)
        );
        setMinSampleSize(
          Number(data.settings.heatmap_thresholds?.min_sample_size ?? 5)
        );
      }
    } catch {
      setError("Network error loading announcements.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setNotice(null);
    const res = await fetch("/api/admin/announcements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update_settings",
        jee_exam_label: jeeLabel,
        jee_exam_target_date: jeeDate
          ? new Date(`${jeeDate}T03:30:00.000Z`).toISOString()
          : null,
        qualifying_streak_min_questions: streakMinQ,
        qualifying_streak_min_duration_seconds: streakMinSecs,
        heatmap_thresholds: {
          critical_below: 40,
          weak_below: 60,
          developing_below: 75,
          strong_below: 90,
          min_sample_size: minSampleSize,
        },
      }),
    });
    if (res.ok) {
      setNotice("Platform configuration saved.");
    }
  }

  async function publishAnnouncement(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/api/admin/announcements", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "create_announcement",
        title: annTitle,
        content: annContent,
        priority: annPriority,
      }),
    });
    if (res.ok) {
      setAnnTitle("");
      setAnnContent("");
      setNotice("Announcement published and sent to both students.");
      void load();
    }
  }

  if (loading) return <PageSkeleton cards={2} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="type-page-title">Announcements & Platform Configuration</h1>
        <p className="text-sm text-secondary mt-1">
          Configure the JEE Main countdown target, streak qualification rules, and broadcast exam notices.
        </p>
      </div>

      {notice ? (
        <div className="p-3 rounded-xl border border-success/40 bg-success/10 text-success text-xs">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Platform Parameters</CardTitle>
            <CardDescription>
              JEE examination countdown is never assumed — configure your target session date below.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={saveSettings} className="space-y-4">
              <div>
                <Label>Countdown Label</Label>
                <Input
                  value={jeeLabel}
                  onChange={(e) => setJeeLabel(e.target.value)}
                />
              </div>
              <div>
                <Label>Target Examination Date (IST)</Label>
                <Input
                  type="date"
                  value={jeeDate}
                  onChange={(e) => setJeeDate(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <Label>Streak Min Qs</Label>
                  <Input
                    type="number"
                    min={1}
                    value={streakMinQ}
                    onChange={(e) => setStreakMinQ(Number(e.target.value))}
                  />
                </div>
                <div>
                  <Label>Streak Min Sec</Label>
                  <Input
                    type="number"
                    min={0}
                    value={streakMinSecs}
                    onChange={(e) => setStreakMinSecs(Number(e.target.value))}
                  />
                </div>
                <div>
                  <Label>Chapter Min N</Label>
                  <Input
                    type="number"
                    min={2}
                    value={minSampleSize}
                    onChange={(e) => setMinSampleSize(Number(e.target.value))}
                  />
                </div>
              </div>
              <Button type="submit" size="sm">
                <Save className="h-4 w-4" />
                Save Platform Parameters
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Publish Announcement</CardTitle>
            <CardDescription>
              Appears on the shared dashboard and triggers an in-app notification.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={publishAnnouncement} className="space-y-4">
              <div>
                <Label>Announcement Title</Label>
                <Input
                  required
                  value={annTitle}
                  onChange={(e) => setAnnTitle(e.target.value)}
                  placeholder="e.g., Sunday 9:00 AM Shared Full Mock #4"
                />
              </div>
              <div>
                <Label>Priority</Label>
                <SelectField
                  value={annPriority}
                  onChange={(e) =>
                    setAnnPriority(
                      e.target.value as "normal" | "important" | "urgent"
                    )
                  }
                >
                  <option value="normal">Normal</option>
                  <option value="important">Important</option>
                  <option value="urgent">Urgent</option>
                </SelectField>
              </div>
              <div>
                <Label>Details</Label>
                <Textarea
                  required
                  value={annContent}
                  onChange={(e) => setAnnContent(e.target.value)}
                  placeholder="Syllabus details, target timing, or revision instructions..."
                />
              </div>
              <Button type="submit" size="sm">
                <Megaphone className="h-4 w-4" />
                Broadcast Announcement
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Published Announcements</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {announcements.length === 0 ? (
            <EmptyState
              title="No announcements yet"
              description="Announcements posted above will appear on both students' dashboards."
            />
          ) : (
            announcements.map((a) => (
              <div
                key={String(a.id)}
                className="p-3.5 rounded-xl border border-border bg-elevated/40 flex items-start justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-sm">{String(a.title)}</span>
                    <Badge
                      variant={
                        a.priority === "urgent"
                          ? "error"
                          : a.priority === "important"
                          ? "warning"
                          : "default"
                      }
                    >
                      {String(a.priority)}
                    </Badge>
                  </div>
                  <p className="text-xs text-secondary whitespace-pre-wrap">
                    {String(a.content)}
                  </p>
                  <div className="text-[11px] text-muted">
                    Posted by {String(a.author_name)} •{" "}
                    {formatISTDateTime(String(a.published_at))}
                  </div>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={async () => {
                    await fetch(`/api/admin/announcements?id=${String(a.id)}`, {
                      method: "DELETE",
                    });
                    void load();
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5 text-error" />
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>
    </div>
  );
}
