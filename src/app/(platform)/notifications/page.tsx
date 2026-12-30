"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bell, CheckCheck, Mail, Smartphone, Trash2 } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatISTDateTime } from "@/lib/utils";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export default function NotificationsPage() {
  const router = useRouter();
  const [notifications, setNotifications] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [unreadCount, setUnreadCount] = React.useState(0);
  const [vapidPublicKey, setVapidPublicKey] = React.useState<string | null>(
    null
  );
  const [emailConfigured, setEmailConfigured] = React.useState(false);
  const [browserPerm, setBrowserPerm] = React.useState<string>("default");
  const [pushStatusMsg, setPushStatusMsg] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const id = setTimeout(() => {
      if (typeof window !== "undefined") {
        if (!("Notification" in window)) {
          setBrowserPerm("unsupported");
        } else {
          setBrowserPerm(Notification.permission);
        }
      }
    }, 0);
    return () => clearTimeout(id);
  }, []);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || "Unable to load notifications.");
        return;
      }
      setNotifications(data.notifications ?? []);
      const nextUnread = data.unread_count ?? 0;
      setUnreadCount(nextUnread);
      if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("jeeduo:unread-notifications", {
            detail: { count: nextUnread },
          })
        );
      }
      setVapidPublicKey(data.vapid_public_key ?? null);
      setEmailConfigured(Boolean(data.email_provider_configured));

      // Auto-mark all notifications read as soon as the user opens /notifications
      if (nextUnread > 0) {
        fetch("/api/notifications", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mark_all: true }),
        })
          .then((r) => {
            if (r.ok) {
              const nowIso = new Date().toISOString();
              setUnreadCount(0);
              setNotifications((prev) =>
                prev.map((n) => (n.read_at ? n : { ...n, read_at: nowIso }))
              );
              if (typeof window !== "undefined") {
                window.dispatchEvent(
                  new CustomEvent("jeeduo:unread-notifications", {
                    detail: { count: 0 },
                  })
                );
              }
              router.refresh();
            }
          })
          .catch(() => {});
      }
    } catch {
      setError("Network error loading notifications.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function markAllRead() {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mark_all: true }),
    });
    await load();
    router.refresh();
  }

  async function markOneRead(id: string) {
    await fetch("/api/notifications", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ notification_id: id }),
    });
    await load();
    router.refresh();
  }

  async function deleteOneNotification(id: string) {
    await fetch(`/api/notifications?id=${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    setNotifications((prev) => prev.filter((n) => String(n.id) !== id));
    router.refresh();
  }

  async function clearAllNotifications() {
    if (!window.confirm("Delete all notifications?")) return;
    await fetch("/api/notifications?all=true", { method: "DELETE" });
    setNotifications([]);
    setUnreadCount(0);
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("jeeduo:unread-notifications", { detail: { count: 0 } })
      );
    }
    router.refresh();
  }

  async function enableBrowserNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) {
      setBrowserPerm("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setPushStatusMsg(
        "Browser notifications were previously denied in browser site settings. Re-enable permission in your browser address bar if desired."
      );
      return;
    }

    const perm = await Notification.requestPermission();
    setBrowserPerm(perm);
    if (perm !== "granted") return;

    if ("serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;

      if (vapidPublicKey && "pushManager" in reg) {
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
        });
        await fetch("/api/notifications", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            endpoint: sub.endpoint,
            subscription_data: sub.toJSON(),
          }),
        });
        setPushStatusMsg(
          "Web Push subscription active with Service Worker & VAPID."
        );
      } else {
        await fetch("/api/profile", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            notification_preferences: { browser_enabled: true },
          }),
        });
        setPushStatusMsg(
          "Service Worker registered & browser permission granted. Configure VAPID keys in .env.local to enable background push delivery."
        );
      }
    }
  }

  if (loading) return <PageSkeleton cards={4} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Notification Centre</h1>
          <p className="text-sm text-secondary mt-1">
            Room invitations, partner readiness, exam publications, released results, and revision reminders.
          </p>
        </div>

        {unreadCount > 0 ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void markAllRead()}
          >
            <CheckCheck className="h-4 w-4" />
            Mark All Read ({unreadCount})
          </Button>
        ) : null}
      </div>

      {/* 3-Channel Status Bar (Section 21) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Bell className="h-4 w-4 text-success" />
              In-App Channel
            </CardTitle>
            <CardDescription>
              Mandatory &amp; active with live Realtime stream
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Badge variant="success">Active</Badge>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-accent" />
              Browser Web Push Channel
            </CardTitle>
            <CardDescription>
              Permission: <strong className="capitalize">{browserPerm}</strong>
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {browserPerm === "unsupported" ? (
              <Badge variant="outline">Unsupported Browser</Badge>
            ) : browserPerm === "denied" ? (
              <Badge variant="warning">
                Blocked in Browser Settings (Not re-prompting)
              </Badge>
            ) : browserPerm === "granted" ? (
              <Badge variant="success">
                {vapidPublicKey
                  ? "Web Push Subscribed"
                  : "Granted (VAPID Optional)"}
              </Badge>
            ) : (
              <Button
                type="button"
                variant="secondary"
                size="xs"
                onClick={() => void enableBrowserNotifications()}
              >
                Enable Browser Notifications
              </Button>
            )}
            {pushStatusMsg ? (
              <p className="text-[11px] text-secondary">{pushStatusMsg}</p>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-2">
              <Mail className="h-4 w-4 text-accent" />
              Transactional Email (Resend)
            </CardTitle>
            <CardDescription>
              Optional free-tier email notifications
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Badge variant={emailConfigured ? "success" : "outline"}>
              {emailConfigured
                ? "Resend Configured"
                : "In-App Fallback (RESEND_API_KEY unset)"}
            </Badge>
          </CardContent>
        </Card>
      </div>

      {/* Notification Feed */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <CardTitle>Activity Feed ({notifications.length})</CardTitle>
          {notifications.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="text-error hover:text-error hover:bg-error/10"
              onClick={() => void clearAllNotifications()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear All
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-2.5">
          {notifications.length === 0 ? (
            <EmptyState
              icon={<Bell className="h-5 w-5" />}
              title="No notifications yet"
              description="Invitations, published exams, and released results appear here automatically."
            />
          ) : (
            notifications.map((n) => {
              const id = String(n.id);
              const unread = !n.read_at;
              return (
                <div
                  key={id}
                  className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                    unread
                      ? "border-accent/40 bg-accent/10"
                      : "border-border bg-elevated/30"
                  }`}
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm">
                        {String(n.title)}
                      </span>
                      {unread ? <Badge variant="accent">Unread</Badge> : null}
                    </div>
                    <p className="text-xs text-secondary">{String(n.message)}</p>
                    <div className="text-[11px] text-muted tabular-nums">
                      {formatISTDateTime(String(n.created_at))}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {n.target_url ? (
                      <Button
                        asChild
                        variant="secondary"
                        size="xs"
                        onClick={() => {
                          if (unread) void markOneRead(id);
                        }}
                      >
                        <Link href={String(n.target_url)}>Open</Link>
                      </Button>
                    ) : null}
                    {unread ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => void markOneRead(id)}
                      >
                        Mark Read
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="text-error hover:text-error hover:bg-error/10"
                      onClick={() => void deleteOneNotification(id)}
                      aria-label="Delete notification"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Delete
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
