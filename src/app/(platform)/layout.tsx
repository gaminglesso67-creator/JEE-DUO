import { requireUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { calculateISTStreak } from "@/lib/engine/scoring";
import { AppShell } from "@/components/layout/app-shell";

export default async function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();

  const shellMeta = await withRlsTransaction(user.id, async (tx) => {
    const unreadRes = await tx.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.notifications
       WHERE user_id = $1 AND read_at IS NULL`,
      [user.id]
    );
    const settingsRes = await tx.query<{
      jee_exam_target_date: string | null;
      jee_exam_label: string;
      countdown_days: number | null;
      qualifying_streak_min_questions: number;
      qualifying_streak_min_duration_seconds: number;
    }>(
      `SELECT jee_exam_target_date,
              jee_exam_label,
              CASE WHEN jee_exam_target_date IS NOT NULL
                   THEN CEIL(EXTRACT(EPOCH FROM (jee_exam_target_date - now())) / 86400)::int
                   ELSE NULL END AS countdown_days,
              qualifying_streak_min_questions,
              qualifying_streak_min_duration_seconds
       FROM public.platform_settings WHERE id = 1`
    );

    const attemptsRes = await tx.query<{
      submitted_at: string;
      total_q: number;
      elapsed_seconds: number;
    }>(
      `SELECT COALESCE(a.submitted_at, r.calculated_at) AS submitted_at,
              (r.correct_count + r.incorrect_count + r.unattempted_count)::int AS total_q,
              r.elapsed_seconds
       FROM public.results r
       JOIN public.attempts a ON a.id = r.attempt_id
       WHERE a.user_id = $1 AND r.released_at IS NOT NULL`,
      [user.id]
    );

    const s = settingsRes.rows[0];
    const streak = calculateISTStreak(
      attemptsRes.rows.map((r) => ({
        submitted_at: r.submitted_at,
        total_questions: r.total_q,
        elapsed_seconds: r.elapsed_seconds,
      })),
      {
        minQuestions: s?.qualifying_streak_min_questions ?? 5,
        minDurationSeconds: s?.qualifying_streak_min_duration_seconds ?? 60,
      }
    );

    const targetDate = s?.jee_exam_target_date ?? null;
    const countdownDays = s?.countdown_days ?? null;

    return {
      unread: unreadRes.rows[0]?.cnt ?? 0,
      jeeTargetDate: targetDate,
      jeeTargetLabel: s?.jee_exam_label ?? "JEE Main Target",
      countdownDays,
      currentStreak: streak.currentStreak,
    };
  });

  return (
    <AppShell
      user={user}
      unreadNotificationsInitial={shellMeta.unread}
      currentStreak={shellMeta.currentStreak}
      jeeTargetDate={shellMeta.jeeTargetDate}
      jeeTargetLabel={shellMeta.jeeTargetLabel}
      countdownDays={shellMeta.countdownDays}
    >
      {children}
    </AppShell>
  );
}
