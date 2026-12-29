import Link from "next/link";
import { Award, Download, Eye, Lock } from "lucide-react";
import { requireUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { reconcileExpiredAttemptsAndRooms } from "@/lib/services/exam-service";
import {
  Badge,
  Button,
  Card,
  CardContent,
} from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/feedback-states";
import { formatDurationHuman, formatISTDateTime } from "@/lib/utils";
import { DeleteRecordButton } from "@/components/admin/delete-record-button";
import {
  DEFAULT_CANDIDATE_POPULATION,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
} from "@/lib/engine/percentile";

export const metadata = { title: "Examination Results" };

export default async function ResultsIndexPage() {
  const user = await requireUser();
  await reconcileExpiredAttemptsAndRooms();

  const rows = await withRlsTransaction(user.id, async (tx) => {
    const res = await tx.query<{
      attempt_id: string;
      attempt_number: number;
      attempt_type: string;
      exam_mode: string;
      status: string;
      submitted_at: string | null;
      test_id: string;
      test_title: string;
      test_category: string;
      version_number: number;
      total_score: string | number | null;
      maximum_marks: string | number;
      accuracy: string | number | null;
      elapsed_seconds: number | null;
      released_at: string | null;
      estimated_percentile: string | number | null;
      estimated_air: number | null;
      is_practice_estimate: boolean | null;
    }>(
      `SELECT a.id AS attempt_id,
              a.attempt_number,
              a.attempt_type,
              a.exam_mode,
              a.status,
              a.submitted_at,
              t.id AS test_id,
              t.title AS test_title,
              t.category AS test_category,
              tv.version_number,
              r.total_score,
              COALESCE(r.maximum_marks, a.maximum_marks) AS maximum_marks,
              r.accuracy,
              r.elapsed_seconds,
              r.released_at,
              r.estimated_percentile,
              r.estimated_air,
              r.is_practice_estimate
       FROM public.attempts a
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       LEFT JOIN public.results r ON r.attempt_id = a.id
       WHERE a.user_id = $1 AND a.status <> 'in_progress'
       ORDER BY COALESCE(a.submitted_at, a.created_at) DESC`,
      [user.id]
    );
    return res.rows;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">My Examination Results</h1>
          <p className="text-sm text-secondary mt-1">
            Detailed scorecards, subject breakdowns, question solutions, and mistake analysis.
          </p>
        </div>
        <Button asChild variant="secondary" size="sm">
          <a href="/api/export?scope=all_results" download>
            <Download className="h-4 w-4" />
            Export Results CSV
          </a>
        </Button>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          icon={<Award className="h-5 w-5" />}
          title="No completed attempts yet"
          description="Complete an examination from the Library to generate your first scorecard and chapter breakdown."
          action={
            <Button asChild>
              <Link href="/tests">Browse Examination Library</Link>
            </Button>
          }
        />
      ) : (
        <div className="space-y-3">
          {rows.map((r) => {
            const released = Boolean(r.released_at);
            return (
              <Card key={r.attempt_id}>
                <CardContent className="p-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm">
                        {r.test_title}
                      </span>
                      <Badge variant="outline">
                        Attempt #{r.attempt_number} • v{r.version_number}
                      </Badge>
                      <Badge
                        variant={
                          r.exam_mode === "shared_room" ? "accent" : "default"
                        }
                      >
                        {r.exam_mode === "shared_room"
                          ? "Shared Room"
                          : "Independent"}
                      </Badge>
                    </div>
                    <div className="text-xs text-secondary tabular-nums">
                      Submitted {formatISTDateTime(r.submitted_at)}
                      {r.elapsed_seconds
                        ? ` • Duration ${formatDurationHuman(r.elapsed_seconds)}`
                        : ""}
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    {released && r.total_score !== null ? (
                      <div className="text-right tabular-nums">
                        <div className="text-base font-semibold">
                          {Number(r.total_score)} / {Number(r.maximum_marks)}
                        </div>
                        <div className="text-xs text-secondary">
                          {Number(r.accuracy ?? 0)}% Accuracy
                        </div>
                        {r.estimated_percentile !== null &&
                        r.estimated_percentile !== undefined ? (
                          <div className="text-[11px] text-accent mt-0.5">
                            Est. {formatPercentile(Number(r.estimated_percentile))}%ile
                            {r.estimated_air !== null
                              ? ` • AIR ${formatIndianNumber(Number(r.estimated_air))}`
                              : ""}
                            {r.is_practice_estimate ? " (Practice)" : ""}
                          </div>
                        ) : null}
                      </div>
                    ) : (
                      <Badge variant="warning">
                        <Lock className="h-3 w-3" />
                        Awaiting Partner Submission
                      </Badge>
                    )}

                    <Button asChild variant="secondary" size="sm">
                      <Link href={`/results/${r.attempt_id}`}>
                        <Eye className="h-3.5 w-3.5" />
                        {released ? "Full Report" : "Check Status"}
                      </Link>
                    </Button>
                    {user.isAdmin ? (
                      <DeleteRecordButton
                        endpoint={`/api/admin/attempts/${r.attempt_id}`}
                        confirmMessage={`Remove Attempt #${r.attempt_number} of "${r.test_title}" from results history? This cannot be undone.`}
                        label="Remove"
                      />
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
          <p className="text-[11px] text-secondary pt-1">
            {getPercentileDisclosureText(DEFAULT_CANDIDATE_POPULATION)}
          </p>
        </div>
      )}
    </div>
  );
}
