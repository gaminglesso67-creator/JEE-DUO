"use client";

import * as React from "react";
import Link from "next/link";
import { Archive, CheckSquare, Edit3, FilePlus2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatDurationHuman, formatISTDate } from "@/lib/utils";
import { DeleteRecordButton } from "@/components/admin/delete-record-button";

export default function AdminTestsListPage() {
  const [tests, setTests] = React.useState<Array<Record<string, unknown>>>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/tests");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load examinations.");
        return;
      }
      setTests(data.tests ?? []);
    } catch {
      setError("Network error loading admin tests.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function toggleArchive(testId: string, currentStatus: string) {
    await fetch(`/api/admin/tests/${testId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: currentStatus === "archived" ? "unarchive" : "archive",
      }),
    });
    void load();
  }

  if (loading) return <PageSkeleton cards={4} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Manage Examinations</h1>
          <p className="text-sm text-secondary mt-1">
            Draft, verify, publish, version, or archive JEE Main examinations.
          </p>
        </div>
        <Button asChild size="sm">
          <Link href="/admin/tests/new">
            <FilePlus2 className="h-4 w-4" />
            Create New Examination
          </Link>
        </Button>
      </div>

      {tests.length === 0 ? (
        <EmptyState
          title="No examinations created yet"
          description="Launch the 8-step examination wizard to upload a JEE Main question paper and answer key."
          action={
            <Button asChild>
              <Link href="/admin/tests/new">Create First Examination</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {tests.map((t) => {
            const id = String(t.id);
            const status = String(t.status ?? "draft");
            const unverifiedQ = Number(t.unverified_questions ?? 0);
            const unverifiedK = Number(t.unverified_keys ?? 0);

            return (
              <Card key={id}>
                <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-foreground">
                        {String(t.title)}
                      </span>
                      <Badge
                        variant={
                          status === "published"
                            ? "success"
                            : status === "draft"
                            ? "warning"
                            : "outline"
                        }
                      >
                        {status}
                      </Badge>
                      <Badge variant="outline">
                        v{Number(t.version_number ?? 1)} • Key rev{" "}
                        {Number(t.scoring_version ?? 1)}
                      </Badge>
                      {Boolean(t.is_dev_fixture) ? (
                        <Badge variant="accent">DEV FIXTURE</Badge>
                      ) : null}
                    </div>
                    <div className="text-xs text-secondary tabular-nums">
                      {String(t.category).replace("_", " ")} •{" "}
                      {Number(t.total_questions ?? 0)} Qs •{" "}
                      {Number(t.maximum_marks ?? 0)} Marks •{" "}
                      {formatDurationHuman(Number(t.duration_seconds ?? 0))} •{" "}
                      {Number(t.attempt_count ?? 0)} attempts • Updated{" "}
                      {formatISTDate(String(t.updated_at))}
                    </div>
                    {unverifiedQ > 0 || unverifiedK > 0 ? (
                      <div className="text-xs text-warning">
                        Pending verification: {unverifiedQ} question(s),{" "}
                        {unverifiedK} answer key(s)
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <Button asChild variant="secondary" size="xs">
                      <Link href={`/admin/tests/${id}/edit`}>
                        <Edit3 className="h-3.5 w-3.5" />
                        Edit
                      </Link>
                    </Button>
                    <Button asChild variant="outline" size="xs">
                      <Link href={`/admin/tests/${id}/verify`}>
                        <CheckSquare className="h-3.5 w-3.5" />
                        Verify Keys
                      </Link>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => void toggleArchive(id, status)}
                    >
                      <Archive className="h-3.5 w-3.5" />
                      {status === "archived" ? "Restore" : "Archive"}
                    </Button>
                    <DeleteRecordButton
                      endpoint={`/api/admin/tests/${id}`}
                      confirmMessage={`Permanently delete "${String(t.title)}" and all associated attempt records? This cannot be undone.`}
                      label="Delete"
                      onDeleted={() => void load()}
                    />
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
