import Link from "next/link";
import {
  BookOpen,
  FilePlus2,
  Megaphone,
  ShieldCheck,
} from "lucide-react";
import { requireAdmin } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { formatISTDateTime } from "@/lib/utils";

export const metadata = { title: "Administration" };

export default async function AdminOverviewPage() {
  const admin = await requireAdmin();

  const stats = await withRlsTransaction(admin.id, async (tx) => {
    const counts = await tx.query<{
      total_tests: number;
      published_tests: number;
      draft_tests: number;
      total_attempts: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM public.tests) AS total_tests,
         (SELECT COUNT(*)::int FROM public.tests WHERE status = 'published') AS published_tests,
         (SELECT COUNT(*)::int FROM public.tests WHERE status = 'draft') AS draft_tests,
         (SELECT COUNT(*)::int FROM public.attempts) AS total_attempts`
    );

    const logs = await tx.query<{
      id: string;
      action: string;
      entity_type: string;
      entity_id: string;
      created_at: string;
    }>(
      `SELECT id, action, entity_type, entity_id, created_at
       FROM public.audit_logs
       ORDER BY created_at DESC
       LIMIT 10`
    );

    return {
      summary: counts.rows[0] ?? {
        total_tests: 0,
        published_tests: 0,
        draft_tests: 0,
        total_attempts: 0,
      },
      logs: logs.rows,
    };
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Administration Console</h1>
          <p className="text-sm text-secondary mt-1">
            Examination authoring, answer-key verification, scheduling, and audit governance.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/admin/announcements">
              <Megaphone className="h-4 w-4" />
              Announcements & Settings
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/admin/tests/new">
              <FilePlus2 className="h-4 w-4" />
              Create Examination
            </Link>
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Total Examinations</div>
            <div className="text-2xl font-semibold tabular-nums mt-1">
              {stats.summary.total_tests}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Published</div>
            <div className="text-2xl font-semibold text-success tabular-nums mt-1">
              {stats.summary.published_tests}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Drafts</div>
            <div className="text-2xl font-semibold text-warning tabular-nums mt-1">
              {stats.summary.draft_tests}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="text-xs text-secondary">Recorded Attempts</div>
            <div className="text-2xl font-semibold tabular-nums mt-1">
              {stats.summary.total_attempts}
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader>
            <CardTitle>Administrative Modules</CardTitle>
            <CardDescription>
              Manage examinations, verify answer keys, and configure countdown milestones.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Link
              href="/admin/tests"
              className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-elevated/40 hover:border-border-strong"
            >
              <div className="flex items-center gap-3">
                <BookOpen className="h-4 w-4 text-accent" />
                <div>
                  <div className="text-sm font-medium">Manage Examinations</div>
                  <div className="text-xs text-secondary">
                    Edit drafts, verify answer keys, publish revisions, or archive tests.
                  </div>
                </div>
              </div>
              <Badge variant="outline">Open</Badge>
            </Link>

            <Link
              href="/admin/tests/new"
              className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-elevated/40 hover:border-border-strong"
            >
              <div className="flex items-center gap-3">
                <FilePlus2 className="h-4 w-4 text-accent" />
                <div>
                  <div className="text-sm font-medium">
                    8-Step Examination Wizard
                  </div>
                  <div className="text-xs text-secondary">
                    Upload PDFs, run PDF.js/OCR extraction, verify keys, and preview.
                  </div>
                </div>
              </div>
              <Badge variant="accent">Create</Badge>
            </Link>

            <Link
              href="/admin/announcements"
              className="flex items-center justify-between p-3.5 rounded-xl border border-border bg-elevated/40 hover:border-border-strong"
            >
              <div className="flex items-center gap-3">
                <Megaphone className="h-4 w-4 text-accent" />
                <div>
                  <div className="text-sm font-medium">
                    Announcements & Platform Parameters
                  </div>
                  <div className="text-xs text-secondary">
                    Configure JEE Main countdown date, streak rules, and heatmap thresholds.
                  </div>
                </div>
              </div>
              <Badge variant="outline">Configure</Badge>
            </Link>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Recent Security & Governance Audit Log</CardTitle>
            <CardDescription>
              Server-recorded administrative actions and key revisions.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {stats.logs.length === 0 ? (
              <p className="text-xs text-secondary py-6 text-center">
                No audit events recorded yet.
              </p>
            ) : (
              stats.logs.map((log) => (
                <div
                  key={log.id}
                  className="flex items-center justify-between text-xs p-2.5 rounded-lg bg-elevated/50 border border-border"
                >
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="h-3.5 w-3.5 text-success" />
                    <span className="font-medium">{log.action}</span>
                    <span className="text-muted">({log.entity_type})</span>
                  </div>
                  <span className="text-secondary tabular-nums">
                    {formatISTDateTime(log.created_at)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
