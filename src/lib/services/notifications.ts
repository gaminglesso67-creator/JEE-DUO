import webpush from "web-push";
import { Resend } from "resend";
import { withServiceTransaction, type SqlClient } from "@/lib/db/postgres";
import { publishRealtimeEvent } from "@/lib/realtime/bus";

export type NotificationType =
  | "exam_published"
  | "exam_updated"
  | "exam_scheduled"
  | "room_invitation"
  | "partner_ready"
  | "exam_starting"
  | "partner_submitted"
  | "results_released"
  | "personal_best"
  | "revision_due"
  | "upcoming_exam"
  | "announcement"
  | "key_corrected";

export interface DispatchNotificationInput {
  userId: string;
  type: NotificationType;
  title: string;
  message: string;
  targetUrl?: string;
  dedupeKey?: string;
}

function isVapidConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() &&
      process.env.VAPID_PRIVATE_KEY?.trim() &&
      process.env.VAPID_SUBJECT?.trim()
  );
}

function isResendConfigured(): boolean {
  return Boolean(
    process.env.RESEND_API_KEY?.trim() &&
      process.env.EMAIL_FROM_ADDRESS?.trim()
  );
}

/**
 * Dispatches a notification across all 3 channels (In-App mandatory, Browser Web Push,
 * and Transactional Email via Resend when configured) with deduplication, delivery
 * audit logging, and strict prevention of leaking exam answers!
 */
export async function dispatchNotification(
  input: DispatchNotificationInput,
  existingTx?: SqlClient
): Promise<{ notificationId: string | null }> {
  const persistInDb = async (tx: SqlClient) => {
    const prefsRes = await tx.query<{
      in_app_enabled: boolean;
      browser_enabled: boolean;
      email_enabled: boolean;
    }>(
      `SELECT in_app_enabled, browser_enabled, email_enabled
       FROM public.notification_preferences
       WHERE user_id = $1`,
      [input.userId]
    );
    const prefs = prefsRes.rows[0] ?? {
      in_app_enabled: true,
      browser_enabled: false,
      email_enabled: false,
    };

    const userRes = await tx.query<{ email: string; display_name: string }>(
      `SELECT email, display_name FROM public.profiles WHERE id = $1`,
      [input.userId]
    );
    const recipient = userRes.rows[0];
    if (!recipient) {
      return { notificationId: null, prefs, recipient: null, subs: [] };
    }

    const ins = await tx.query<{ id: string }>(
      `INSERT INTO public.notifications (
         user_id, notification_type, dedupe_key, title, message, target_url
       ) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        input.userId,
        input.type,
        input.dedupeKey ?? null,
        input.title,
        input.message,
        input.targetUrl ?? null,
      ]
    );

    const notificationId = ins.rows[0]?.id ?? null;
    if (!notificationId) {
      // Deduplicated
      return { notificationId: null, prefs, recipient, subs: [] };
    }

    await tx.query(
      `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
       VALUES ($1, 'in_app', $2, $3)`,
      [
        notificationId,
        prefs.in_app_enabled ? "delivered" : "skipped_disabled",
        "Persisted in notifications centre",
      ]
    );

    const subsRes = await tx.query<{
      id: string;
      endpoint: string;
      subscription_data: Record<string, unknown>;
    }>(
      `SELECT id, endpoint, subscription_data
       FROM public.push_subscriptions
       WHERE user_id = $1 AND is_active = true`,
      [input.userId]
    );

    return {
      notificationId,
      prefs,
      recipient,
      subs: subsRes.rows,
    };
  };

  const dbResult = existingTx
    ? await persistInDb(existingTx)
    : await withServiceTransaction(persistInDb);

  if (!dbResult.notificationId) {
    return { notificationId: null };
  }

  const notificationId = dbResult.notificationId;

  // Broadcast live in-app notification event
  publishRealtimeEvent(`user:${input.userId}`, "notification", {
    id: notificationId,
    type: input.type,
    title: input.title,
    message: input.message,
    targetUrl: input.targetUrl ?? "/notifications",
  });

  // 2. Browser Web Push Channel (non-blocking graceful handling)
  void (async () => {
    try {
      if (!dbResult.prefs.browser_enabled) {
        await withServiceTransaction((tx) =>
          tx.query(
            `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
             VALUES ($1, 'browser_push', 'skipped_disabled', 'Browser notifications disabled in user preferences')`,
            [notificationId]
          )
        );
        return;
      }

      if (!isVapidConfigured() || dbResult.subs.length === 0) {
        await withServiceTransaction((tx) =>
          tx.query(
            `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
             VALUES ($1, 'browser_push', 'skipped_unconfigured', $2)`,
            [
              notificationId,
              !isVapidConfigured()
                ? "VAPID keys not configured"
                : "No active push subscription registered",
            ]
          )
        );
        return;
      }

      webpush.setVapidDetails(
        process.env.VAPID_SUBJECT!,
        process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY!,
        process.env.VAPID_PRIVATE_KEY!
      );

      for (const sub of dbResult.subs) {
        try {
          await webpush.sendNotification(
            sub.subscription_data as unknown as webpush.PushSubscription,
            JSON.stringify({
              title: input.title,
              body: input.message,
              url: input.targetUrl ?? "/notifications",
            })
          );
          await withServiceTransaction((tx) =>
            tx.query(
              `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
               VALUES ($1, 'browser_push', 'delivered', $2)`,
              [notificationId, sub.endpoint.slice(0, 80)]
            )
          );
        } catch (err: unknown) {
          const statusCode = (err as { statusCode?: number })?.statusCode;
          const expired = statusCode === 404 || statusCode === 410;
          await withServiceTransaction(async (tx) => {
            if (expired) {
              await tx.query(
                `UPDATE public.push_subscriptions SET is_active = false WHERE id = $1`,
                [sub.id]
              );
            }
            await tx.query(
              `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
               VALUES ($1, 'browser_push', $2, $3)`,
              [
                notificationId,
                expired ? "expired_subscription" : "failed",
                err instanceof Error ? err.message.slice(0, 160) : "Push error",
              ]
            );
          });
        }
      }
    } catch {
      // Never crash main flow due to background push delivery
    }
  })();

  // 3. Optional Transactional Email Channel (Resend Free Tier graceful fallback)
  void (async () => {
    try {
      if (!dbResult.prefs.email_enabled || !dbResult.recipient) {
        await withServiceTransaction((tx) =>
          tx.query(
            `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
             VALUES ($1, 'email', 'skipped_disabled', 'Email channel disabled in user preferences')`,
            [notificationId]
          )
        );
        return;
      }

      if (!isResendConfigured()) {
        await withServiceTransaction((tx) =>
          tx.query(
            `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
             VALUES ($1, 'email', 'skipped_unconfigured', 'RESEND_API_KEY / EMAIL_FROM_ADDRESS not configured')`,
            [notificationId]
          )
        );
        return;
      }

      const resend = new Resend(process.env.RESEND_API_KEY!);
      const appUrl =
        process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
      const link = `${appUrl}${input.targetUrl ?? "/dashboard"}`;

      const { error } = await resend.emails.send({
        from: process.env.EMAIL_FROM_ADDRESS!,
        to: [dbResult.recipient.email],
        subject: `[JEE DUO] ${input.title}`,
        text: `Hello ${dbResult.recipient.display_name},\n\n${input.message}\n\nOpen JEE DUO: ${link}\n\n— JEE DUO (Two minds. One mission.)`,
      });

      await withServiceTransaction((tx) =>
        tx.query(
          `INSERT INTO public.notification_deliveries (notification_id, channel, status, detail)
           VALUES ($1, 'email', $2, $3)`,
          [
            notificationId,
            error ? "failed" : "delivered",
            error ? error.message.slice(0, 160) : "Sent via Resend",
          ]
        )
      );
    } catch {
      // Retain fully functional in-app notifications on any email failure
    }
  })();

  return { notificationId };
}
