import { requireUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { calculateISTStreak } from "@/lib/engine/scoring";
import { AppShell } from "@/components/layout/app-shell";

interface ShellMeta {
  unread: number;
  jeeTargetDate: string | null;
  jeeTargetLabel: string;
  countdownDays: number | null;
  currentStreak: number;
}

const shellMetaCache = new Map<string, { expiresAt: number; data: ShellMeta }>();
const SHELL_META_TTL_MS = 30_000;

export default async function PlatformLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const user = await requireUser();

  const cached = shellMetaCache.get(user.id);
  const shellMeta: ShellMeta =
    cached && cached.expiresAt > Date.now()
      ? cached.data
      : await withRlsTransaction(user.id, async (tx) => {
          const [unreadRes, settingsRes, attemptsRes] = await Promise.all([
            tx.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt
               FROM public.notifications
               WHERE user_id = $1 AND read_at IS NULL`,
              [user.id]
            ),
            tx.query<{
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
            ),
            tx.query<{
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
            ),
          ]);

          const s = settingsRes.rows[0];
          const streak = calculateISTStreak(
            attemptsRes.rows.map((r) => ({
              submitted_at: r.submitted_at,
              total_questions: r.total_q,
              elapsed_seconds: r.elapsed_seconds,
            })),
            {
              minQuestions: s?.qualifying_streak_min_questions ?? 5,
              minDurationSeconds:
                s?.qualifying_streak_min_duration_seconds ?? 60,
            }
          );

          const data: ShellMeta = {
            unread: unreadRes.rows[0]?.cnt ?? 0,
            jeeTargetDate: s?.jee_exam_target_date ?? null,
            jeeTargetLabel: s?.jee_exam_label ?? "JEE Main Target",
            countdownDays: s?.countdown_days ?? null,
            currentStreak: streak.currentStreak,
          };
          shellMetaCache.set(user.id, {
            expiresAt: Date.now() + SHELL_META_TTL_MS,
            data,
          });
          return data;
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
