import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction, withServiceTransaction } from "@/lib/db/postgres";
import { dispatchNotification } from "@/lib/services/notifications";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const data = await withRlsTransaction(user.id, async (tx) => {
    const ann = await tx.query(
      `SELECT an.*, p.display_name AS author_name, t.title AS related_test_title
       FROM public.announcements an
       JOIN public.profiles p ON p.id = an.created_by
       LEFT JOIN public.tests t ON t.id = an.related_test_id
       ORDER BY an.published_at DESC`
    );
    const settings = await tx.query(
      `SELECT * FROM public.platform_settings WHERE id = 1`
    );
    return {
      announcements: ann.rows,
      settings: settings.rows[0] ?? null,
    };
  });

  return NextResponse.json(data);
}

const AnnouncementOrSettingsSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("create_announcement"),
    title: z.string().trim().min(2).max(160),
    content: z.string().trim().min(2).max(4000),
    priority: z.enum(["normal", "important", "urgent"]).optional(),
    related_test_id: z.string().uuid().nullable().optional(),
  }),
  z.object({
    action: z.literal("update_settings"),
    jee_exam_target_date: z.string().nullable().optional(),
    jee_exam_label: z.string().trim().min(2).max(120).optional(),
    qualifying_streak_min_questions: z.number().int().min(1).max(75).optional(),
    qualifying_streak_min_duration_seconds: z
      .number()
      .int()
      .min(0)
      .max(10800)
      .optional(),
    heatmap_thresholds: z
      .object({
        critical_below: z.number().min(1).max(95),
        weak_below: z.number().min(1).max(96),
        developing_below: z.number().min(1).max(97),
        strong_below: z.number().min(1).max(99),
        min_sample_size: z.number().int().min(1).max(50),
      })
      .optional(),
    revision_intervals_days: z.array(z.number().int().min(1).max(90)).optional(),
  }),
]);

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user || !user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => null);
  const parsed = AnnouncementOrSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid request." },
      { status: 400 }
    );
  }

  const d = parsed.data;

  if (d.action === "create_announcement") {
    const created = await withServiceTransaction(async (tx) => {
      const ins = await tx.query(
        `INSERT INTO public.announcements (title, content, priority, related_test_id, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING *`,
        [
          d.title,
          d.content,
          d.priority ?? "normal",
          d.related_test_id ?? null,
          user.id,
        ]
      );

      const members = await tx.query<{ id: string }>(
        `SELECT id FROM public.profiles WHERE is_active = true`
      );
      for (const m of members.rows) {
        await dispatchNotification(
          {
            userId: m.id,
            type: "announcement",
            title: `Announcement: ${d.title}`,
            message: d.content.slice(0, 160),
            targetUrl: d.related_test_id
              ? `/tests/${d.related_test_id}`
              : "/dashboard",
          },
          tx
        );
      }
      return ins.rows[0];
    });
    return NextResponse.json({ announcement: created }, { status: 201 });
  }

  await withRlsTransaction(user.id, async (tx) => {
    await tx.query(
      `UPDATE public.platform_settings
       SET jee_exam_target_date = CASE WHEN $1::boolean THEN $2::timestamptz ELSE jee_exam_target_date END,
           jee_exam_label = COALESCE($3, jee_exam_label),
           qualifying_streak_min_questions = COALESCE($4, qualifying_streak_min_questions),
           qualifying_streak_min_duration_seconds = COALESCE($5, qualifying_streak_min_duration_seconds),
           heatmap_thresholds = COALESCE($6::jsonb, heatmap_thresholds),
           revision_intervals_days = COALESCE($7::jsonb, revision_intervals_days),
           updated_by = $8,
           updated_at = now()
       WHERE id = 1`,
      [
        d.jee_exam_target_date !== undefined,
        d.jee_exam_target_date ?? null,
        d.jee_exam_label ?? null,
        d.qualifying_streak_min_questions ?? null,
        d.qualifying_streak_min_duration_seconds ?? null,
        d.heatmap_thresholds ? JSON.stringify(d.heatmap_thresholds) : null,
        d.revision_intervals_days
          ? JSON.stringify(d.revision_intervals_days)
          : null,
        user.id,
      ]
    );
  });

  return NextResponse.json({ ok: true });
}

export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user || !user.isAdmin) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const id = request.nextUrl.searchParams.get("id");
  if (!id) {
    return NextResponse.json({ error: "Missing announcement id." }, { status: 400 });
  }
  await withRlsTransaction(user.id, async (tx) => {
    await tx.query(`DELETE FROM public.announcements WHERE id = $1`, [id]);
  });
  return NextResponse.json({ ok: true });
}
