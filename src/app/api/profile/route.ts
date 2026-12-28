import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";

const UpdateProfileSchema = z.object({
  display_name: z.string().trim().min(2).max(80).optional(),
  bio: z.string().max(400).nullable().optional(),
  avatar_url: z.string().max(500).nullable().optional(),
  timezone: z.string().trim().min(2).max(60).optional(),
  theme_preference: z.enum(["dark", "light", "system"]).optional(),
  notification_preferences: z
    .object({
      in_app_enabled: z.boolean().optional(),
      browser_enabled: z.boolean().optional(),
      email_enabled: z.boolean().optional(),
      notify_room_events: z.boolean().optional(),
      notify_results: z.boolean().optional(),
      notify_revision_due: z.boolean().optional(),
      notify_scheduled_exams: z.boolean().optional(),
    })
    .optional(),
  study_targets: z
    .array(
      z.object({
        subject_id: z.string().uuid().nullable(),
        target_type: z.enum(["subject", "overall"]),
        target_score: z.number().min(0).max(360),
        maximum_marks: z.number().min(1).max(360),
      })
    )
    .optional(),
  // Explicitly reject any attempt to inject `role` or `isAdmin`
  role: z.never().optional(),
  roles: z.never().optional(),
  isAdmin: z.never().optional(),
});

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const details = await withRlsTransaction(user.id, async (tx) => {
    const prefs = await tx.query(
      `SELECT * FROM public.notification_preferences WHERE user_id = $1`,
      [user.id]
    );
    const targets = await tx.query(
      `SELECT st.*, s.code AS subject_code, s.name AS subject_name
       FROM public.study_targets st
       LEFT JOIN public.subjects s ON s.id = st.subject_id
       WHERE st.user_id = $1
       ORDER BY st.target_type ASC, s.display_order ASC`,
      [user.id]
    );
    const subjects = await tx.query(
      `SELECT id, code, name FROM public.subjects ORDER BY display_order ASC`
    );
    return {
      preferences: prefs.rows[0] ?? null,
      targets: targets.rows,
      subjects: subjects.rows,
    };
  });

  return NextResponse.json({ user, ...details });
}

export async function PATCH(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const rawBody = await request.json().catch(() => null);
  if (
    rawBody &&
    typeof rawBody === "object" &&
    ("role" in rawBody || "roles" in rawBody || "isAdmin" in rawBody)
  ) {
    return NextResponse.json(
      { error: "FORBIDDEN: User roles cannot be modified through profile endpoints." },
      { status: 403 }
    );
  }

  const parsed = UpdateProfileSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid profile update." },
      { status: 400 }
    );
  }

  const data = parsed.data;

  await withRlsTransaction(user.id, async (tx) => {
    await tx.query(
      `UPDATE public.profiles
       SET display_name = COALESCE($1, display_name),
           bio = CASE WHEN $2::boolean THEN $3 ELSE bio END,
           avatar_url = CASE WHEN $4::boolean THEN $5 ELSE avatar_url END,
           timezone = COALESCE($6, timezone),
           theme_preference = COALESCE($7, theme_preference)
       WHERE id = $8`,
      [
        data.display_name ?? null,
        data.bio !== undefined,
        data.bio ?? null,
        data.avatar_url !== undefined,
        data.avatar_url ?? null,
        data.timezone ?? null,
        data.theme_preference ?? null,
        user.id,
      ]
    );

    if (data.notification_preferences) {
      const np = data.notification_preferences;
      await tx.query(
        `INSERT INTO public.notification_preferences (
           user_id, in_app_enabled, browser_enabled, email_enabled,
           notify_room_events, notify_results, notify_revision_due, notify_scheduled_exams, updated_at
         ) VALUES (
           $1,
           COALESCE($2, true),
           COALESCE($3, false),
           COALESCE($4, false),
           COALESCE($5, true),
           COALESCE($6, true),
           COALESCE($7, true),
           COALESCE($8, true),
           now()
         )
         ON CONFLICT (user_id) DO UPDATE
         SET in_app_enabled = COALESCE($2, public.notification_preferences.in_app_enabled),
             browser_enabled = COALESCE($3, public.notification_preferences.browser_enabled),
             email_enabled = COALESCE($4, public.notification_preferences.email_enabled),
             notify_room_events = COALESCE($5, public.notification_preferences.notify_room_events),
             notify_results = COALESCE($6, public.notification_preferences.notify_results),
             notify_revision_due = COALESCE($7, public.notification_preferences.notify_revision_due),
             notify_scheduled_exams = COALESCE($8, public.notification_preferences.notify_scheduled_exams),
             updated_at = now()`,
        [
          user.id,
          np.in_app_enabled ?? null,
          np.browser_enabled ?? null,
          np.email_enabled ?? null,
          np.notify_room_events ?? null,
          np.notify_results ?? null,
          np.notify_revision_due ?? null,
          np.notify_scheduled_exams ?? null,
        ]
      );
    }

    if (data.study_targets) {
      for (const st of data.study_targets) {
        const existing = await tx.query<{ id: string }>(
          `SELECT id FROM public.study_targets
           WHERE user_id = $1
             AND target_type = $2
             AND (($3::uuid IS NULL AND subject_id IS NULL) OR subject_id = $3)`,
          [user.id, st.target_type, st.subject_id]
        );
        if (existing.rows[0]) {
          await tx.query(
            `UPDATE public.study_targets
             SET target_score = $1, maximum_marks = $2, updated_at = now()
             WHERE id = $3`,
            [st.target_score, st.maximum_marks, existing.rows[0].id]
          );
        } else {
          await tx.query(
            `INSERT INTO public.study_targets (user_id, subject_id, target_type, target_score, maximum_marks)
             VALUES ($1, $2, $3, $4, $5)`,
            [user.id, st.subject_id, st.target_type, st.target_score, st.maximum_marks]
          );
        }
      }
    }
  });

  const refreshed = await getAuthenticatedUser();
  return NextResponse.json({ user: refreshed });
}
