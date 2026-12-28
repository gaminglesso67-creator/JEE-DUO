import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";
import { getAttemptResultReport } from "@/lib/services/exam-service";
import { formatISTDateTime, toCsvString } from "@/lib/utils";

export async function GET(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const scope = request.nextUrl.searchParams.get("scope") || "all_results";
  const attemptId = request.nextUrl.searchParams.get("attemptId");

  try {
    let csv = "";
    let filename = `jee-duo-${scope}.csv`;

    if (scope === "attempt" && attemptId) {
      const report = await getAttemptResultReport({
        viewerUserId: user.id,
        attemptId,
      });
      if (report.locked) {
        return NextResponse.json(
          { error: "Attempt result has not been released yet." },
          { status: 403 }
        );
      }
      filename = `jee-duo-attempt-${attemptId.slice(0, 8)}.csv`;
      csv = toCsvString(
        [
          "Question #",
          "Subject",
          "Verified Chapter",
          "Section",
          "Type",
          "Student Answer",
          "Accepted Answer",
          "Outcome",
          "Marks Awarded",
          "Time Spent (s)",
        ],
        report.questions.map((q) => [
          q.question_number,
          q.subject_name,
          q.chapter_display,
          q.section,
          q.question_type,
          q.selected_answer ?? "",
          q.accepted_answers.join(" | "),
          q.correctness,
          q.marks_awarded,
          q.time_spent_seconds,
        ])
      );
    } else if (scope === "mistakes") {
      const rows = await withRlsTransaction(user.id, async (tx) => {
        const res = await tx.query<{
          test_title: string;
          question_number: number;
          subject_name: string;
          chapter_name: string | null;
          source_outcome: string;
          mistake_type: string | null;
          mastery_status: string;
          occurrence_count: number;
          personal_note: string;
          next_revision_at: string | null;
        }>(
          `SELECT t.title AS test_title,
                  q.question_number,
                  s.name AS subject_name,
                  c.name AS chapter_name,
                  mn.source_outcome,
                  mn.mistake_type,
                  mn.mastery_status,
                  mn.occurrence_count,
                  mn.personal_note,
                  mn.next_revision_at
           FROM public.mistake_notes mn
           JOIN public.questions q ON q.id = mn.question_id
           JOIN public.subjects s ON s.id = q.subject_id
           LEFT JOIN public.chapters c ON c.id = q.chapter_id
           JOIN public.test_versions tv ON tv.id = q.test_version_id
           JOIN public.tests t ON t.id = tv.test_id
           WHERE mn.user_id = $1
           ORDER BY mn.updated_at DESC`,
          [user.id]
        );
        return res.rows;
      });
      csv = toCsvString(
        [
          "Examination",
          "Question #",
          "Subject",
          "Chapter",
          "Outcome",
          "Classification",
          "Mastery Status",
          "Occurrences",
          "Personal Note",
          "Next Revision (IST)",
        ],
        rows.map((r) => [
          r.test_title,
          r.question_number,
          r.subject_name,
          r.chapter_name ?? "Unclassified",
          r.source_outcome,
          r.mistake_type ?? "",
          r.mastery_status,
          r.occurrence_count,
          r.personal_note,
          formatISTDateTime(r.next_revision_at),
        ])
      );
    } else {
      const analytics = await getDashboardAndAnalyticsData(user.id);

      if (scope === "subjects") {
        const rows: unknown[][] = [];
        for (const att of analytics.attempts) {
          for (const sr of att.subjects) {
            rows.push([
              att.display_name,
              att.test_title,
              att.attempt_number,
              formatISTDateTime(att.submitted_at),
              sr.subject_name,
              sr.score,
              sr.maximum_marks,
              sr.accuracy,
              sr.negative_marks_lost,
              sr.time_spent,
            ]);
          }
        }
        csv = toCsvString(
          [
            "Student",
            "Examination",
            "Attempt #",
            "Submitted (IST)",
            "Subject",
            "Score",
            "Max Marks",
            "Accuracy (%)",
            "Negative Marks Lost",
            "Active Time (s)",
          ],
          rows
        );
      } else if (scope === "chapters") {
        const rows: unknown[][] = [];
        for (const prof of analytics.profiles) {
          for (const ch of analytics.chapter_heatmap_by_user[prof.id] ?? []) {
            rows.push([
              prof.display_name,
              ch.subject_name,
              ch.chapter_name,
              ch.sampleSize,
              ch.correct,
              ch.incorrect,
              ch.unattempted,
              ch.accuracy,
              ch.band,
            ]);
          }
        }
        csv = toCsvString(
          [
            "Student",
            "Subject",
            "Chapter",
            "Sample Size",
            "Correct",
            "Incorrect",
            "Unattempted",
            "Accuracy (%)",
            "Classification",
          ],
          rows
        );
      } else {
        // all_results & scoreboard
        csv = toCsvString(
          [
            "Student",
            "Examination",
            "Category",
            "Version",
            "Attempt #",
            "Type",
            "Mode",
            "Score",
            "Max Marks",
            "Score (%)",
            "Accuracy (%)",
            "Attempt Rate (%)",
            "Negative Marks",
            "Duration (s)",
            "Submitted (IST)",
          ],
          analytics.attempts.map((a) => [
            a.display_name,
            a.test_title,
            a.test_category,
            `v${a.version_number}`,
            a.attempt_number,
            a.attempt_type,
            a.exam_mode,
            a.total_score,
            a.maximum_marks,
            a.score_percentage,
            a.accuracy,
            a.attempt_rate,
            a.negative_marks_lost,
            a.elapsed_seconds,
            formatISTDateTime(a.submitted_at),
          ])
        );
      }
    }

    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Export failed." },
      { status: 400 }
    );
  }
}
