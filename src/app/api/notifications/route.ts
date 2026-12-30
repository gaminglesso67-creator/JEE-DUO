import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const data = await withRlsTransaction(user.id, async (tx) => {
      const listRes = await tx.query(
        `SELECT id, notification_type, title, message, target_url, read_at, created_at
         FROM public.notifications
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT 60`,
        [user.id]
      );
      const unreadRes = await tx.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM public.notifications
         WHERE user_id = $1 AND read_at IS NULL`,
        [user.id]
      );
      const prefsRes = await tx.query(
        `SELECT * FROM public.notification_preferences WHERE user_id = $1`,
        [user.id]
      );

      return {
        notifications: listRes.rows,
        unread_count: unreadRes.rows[0]?.cnt ?? 0,
        preferences: prefsRes.rows[0] ?? null,
        vapid_public_key: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null,
        email_provider_configured: Boolean(
          process.env.RESEND_API_KEY?.trim() &&
            process.env.EMAIL_FROM_ADDRESS?.trim()
        ),
      };
    });

    return NextResponse.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Unable to load notifications.",
      },
      { status: 500 }
    );
  }
}

const MarkReadSchema = z.object({
  notification_id: z.string().uuid().optional(),
  mark_all: z.boolean().optional(),
});

export async function PATCH(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = MarkReadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  await withRlsTransaction(user.id, async (tx) => {
    if (parsed.data.mark_all) {
      await tx.query(
        `UPDATE public.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`,
        [user.id]
      );
    } else if (parsed.data.notification_id) {
      await tx.query(
        `UPDATE public.notifications SET read_at = now() WHERE id = $1 AND user_id = $2`,
        [parsed.data.notification_id, user.id]
      );
    }
  });

  return NextResponse.json({ ok: true });
}

const PushSubSchema = z.object({
  endpoint: z.string().url(),
  subscription_data: z.record(z.string(), z.unknown()),
});

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = PushSubSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid push subscription payload." },
      { status: 400 }
    );
  }

  await withRlsTransaction(user.id, async (tx) => {
    await tx.query(
      `INSERT INTO public.push_subscriptions (user_id, endpoint, subscription_data, is_active)
       VALUES ($1, $2, $3::jsonb, true)
       ON CONFLICT (user_id, endpoint) DO UPDATE
       SET subscription_data = EXCLUDED.subscription_data,
           is_active = true`,
      [
        user.id,
        parsed.data.endpoint,
        JSON.stringify(parsed.data.subscription_data),
      ]
    );
    await tx.query(
      `UPDATE public.notification_preferences SET browser_enabled = true WHERE user_id = $1`,
      [user.id]
    );
  });

  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const id = request.nextUrl.searchParams.get("id");
  const deleteAll = request.nextUrl.searchParams.get("all") === "true";
  if (!id && !deleteAll) {
    return NextResponse.json(
      { error: "Provide id or all=true to delete notifications." },
      { status: 400 }
    );
  }

  await withRlsTransaction(user.id, async (tx) => {
    if (deleteAll) {
      await tx.query(
        `DELETE FROM public.notifications WHERE user_id = $1`,
        [user.id]
      );
    } else {
      await tx.query(
        `DELETE FROM public.notifications WHERE id = $1 AND user_id = $2`,
        [id, user.id]
      );
    }
  });

  return NextResponse.json({ deleted: true });
}
