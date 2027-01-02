"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "@/components/providers/theme-provider";
import {
  Award,
  BarChart3,
  Bell,
  BookOpen,
  BookX,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clock,
  FilePlus2,
  Flame,
  GitCompare,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Moon,
  RefreshCcw,
  Settings,
  Shield,
  Sun,
  Trophy,
  User,
  Users,
  X,
} from "lucide-react";
import { Badge, Button } from "@/components/ui/primitives";
import { useRealtimeChannel } from "@/lib/realtime/use-realtime";
import { cn } from "@/lib/utils";
import type { AuthenticatedUser } from "@/lib/types";

interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_NAV: NavItem[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/tests", label: "Exam Library", icon: BookOpen },
  { href: "/rooms", label: "Shared Rooms", icon: Users },
  { href: "/results", label: "Results", icon: Award },
  { href: "/scoreboard", label: "Scoreboard", icon: Trophy },
  { href: "/compare", label: "Head-to-Head", icon: GitCompare },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  { href: "/mistakes", label: "Mistake Notebook", icon: BookX },
  { href: "/revision", label: "Revision Queue", icon: RefreshCcw },
  { href: "/calendar", label: "Calendar", icon: Calendar },
];

const ACCOUNT_NAV: NavItem[] = [
  { href: "/notifications", label: "Notifications", icon: Bell },
  { href: "/profile", label: "Profile", icon: User },
  { href: "/settings", label: "Settings & Export", icon: Settings },
];

const ADMIN_NAV: NavItem[] = [
  { href: "/admin", label: "Admin Overview", icon: Shield },
  { href: "/admin/tests", label: "Manage Exams", icon: BookOpen },
  { href: "/admin/tests/new", label: "Create Exam", icon: FilePlus2 },
  { href: "/admin/paper-generator", label: "AI Paper Generator", icon: Shield },
  { href: "/admin/percentile", label: "Percentile & AIR", icon: BarChart3 },
  { href: "/admin/announcements", label: "Announcements", icon: Megaphone },
];

export function AppShell({
  user,
  unreadNotificationsInitial,
  currentStreak,
  jeeTargetDate,
  jeeTargetLabel,
  countdownDays,
  children,
}: {
  user: AuthenticatedUser;
  unreadNotificationsInitial: number;
  currentStreak: number;
  jeeTargetDate: string | null;
  jeeTargetLabel: string;
  countdownDays: number | null;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const [collapsed, setCollapsed] = React.useState(false);
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [partnerPresence, setPartnerPresence] = React.useState<{
    display_name: string;
    student_slug: string | null;
    is_online: boolean;
    updated_at?: string | null;
  } | null>(null);

  const formatLastSeen = (iso?: string | null): string => {
    if (!iso) return "Offline";
    const diffSec = Math.max(
      0,
      Math.floor((Date.now() - new Date(iso).getTime()) / 1000)
    );
    if (diffSec < 60) return "Just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay < 7) return `${diffDay}d ago`;
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
    }).format(new Date(iso));
  };

  React.useEffect(() => {
    let active = true;
    const ping = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/presence", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (active && data.partner) {
          setPartnerPresence(data.partner);
        }
      } catch {
        // Ignore transient network errors
      }
    };
    void ping();
    const interval = setInterval(() => void ping(), 45_000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);
  const [unreadDelta, setUnreadDelta] = React.useState(0);
  const [unreadOverride, setUnreadOverride] = React.useState<number | null>(
    null
  );
  const [baselineUnread, setBaselineUnread] = React.useState(
    unreadNotificationsInitial
  );
  // Reset live delta when the server-provided count changes (adjust-state-during-render pattern)
  if (baselineUnread !== unreadNotificationsInitial) {
    setBaselineUnread(unreadNotificationsInitial);
    setUnreadDelta(0);
    setUnreadOverride(null);
  }
  const unreadCount = Math.max(
    0,
    (unreadOverride ?? unreadNotificationsInitial) + unreadDelta
  );

  React.useEffect(() => {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, left: 0, behavior: "instant" });
      document.documentElement.scrollTop = 0;
    }
  }, [pathname]);

  React.useEffect(() => {
    const onUnreadUpdate = (event: Event) => {
      const detail = (event as CustomEvent<{ count?: number }>).detail;
      if (typeof detail?.count === "number") {
        setUnreadOverride(detail.count);
        setUnreadDelta(0);
      }
    };
    window.addEventListener("jeeduo:unread-notifications", onUnreadUpdate);
    return () => {
      window.removeEventListener("jeeduo:unread-notifications", onUnreadUpdate);
    };
  }, []);

  useRealtimeChannel(`user:${user.id}`, (evt) => {
    if (evt.event === "notification") {
      setUnreadDelta((c) => c + 1);
    }
  });

  const istToday = React.useMemo(() => {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date());
  }, []);

  async function handleSignOut() {
    await fetch("/api/auth/login", { method: "DELETE" });
    router.push("/login");
    router.refresh();
  }

  const renderNavList = (items: NavItem[], onNavigate?: () => void) => (
    <ul className="space-y-1">
      {items.map((item) => {
        const Icon = item.icon;
        const active =
          pathname === item.href ||
          (item.href !== "/admin" &&
            item.href !== "/dashboard" &&
            pathname.startsWith(`${item.href}/`));
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              onClick={onNavigate}
              title={collapsed ? item.label : undefined}
              className={cn(
                "flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-accent/15 text-accent border border-accent/25"
                  : "text-secondary hover:text-foreground hover:bg-elevated"
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              {!collapsed ? (
                <span className="truncate flex-1">{item.label}</span>
              ) : null}
              {!collapsed && item.href === "/notifications" && unreadCount > 0 ? (
                <Badge variant="accent" className="px-1.5 py-0 text-[11px]">
                  {unreadCount}
                </Badge>
              ) : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="min-h-screen flex bg-background text-foreground">
      {/* Desktop / Tablet Collapsible Left Sidebar */}
      <aside
        className={cn(
          "hidden md:flex flex-col border-r border-border bg-surface shrink-0 transition-all duration-150 no-print",
          collapsed ? "w-16" : "w-60"
        )}
      >
        <div className="h-14 px-3.5 border-b border-border flex items-center justify-between">
          <Link href="/dashboard" className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-lg bg-accent text-accent-foreground font-bold text-xs flex items-center justify-center shrink-0">
              JD
            </div>
            {!collapsed ? (
              <div className="truncate">
                <div className="font-semibold text-sm leading-tight text-foreground">
                  JEE DUO
                </div>
                <div className="text-[11px] text-muted truncate">
                  Two minds. One mission.
                </div>
              </div>
            ) : null}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="p-1.5 rounded-md text-secondary hover:text-foreground hover:bg-elevated cursor-pointer"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronLeft className="h-4 w-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-5" aria-label="Main navigation">
          <div>{renderNavList(PRIMARY_NAV)}</div>

          <div className="pt-3 border-t border-border">
            {!collapsed ? (
              <div className="px-3 pb-1.5 text-[11px] font-medium text-muted">
                Account
              </div>
            ) : null}
            {renderNavList(ACCOUNT_NAV)}
          </div>

          {user.isAdmin ? (
            <div className="pt-3 border-t border-border">
              {!collapsed ? (
                <div className="px-3 pb-1.5 text-[11px] font-medium text-muted">
                  Administration
                </div>
              ) : null}
              {renderNavList(ADMIN_NAV)}
            </div>
          ) : null}
        </nav>

        <div className="p-3 border-t border-border">
          <button
            type="button"
            onClick={handleSignOut}
            data-testid="sidebar-signout"
            className="w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm text-secondary hover:text-error hover:bg-error/10 transition-colors cursor-pointer"
          >
            <LogOut className="h-4 w-4 shrink-0" />
            {!collapsed ? <span>Sign Out</span> : null}
          </button>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-50 md:hidden flex"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-black/60"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 w-72 max-w-[85vw] bg-surface border-r border-border flex flex-col h-full">
            <div className="h-14 px-4 border-b border-border flex items-center justify-between">
              <span className="font-semibold text-sm">JEE DUO</span>
              <button
                type="button"
                aria-label="Close menu"
                onClick={() => setMobileOpen(false)}
                className="p-1.5 rounded-md text-secondary hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-4">
              {renderNavList(PRIMARY_NAV, () => setMobileOpen(false))}
              <div className="pt-3 border-t border-border">
                {renderNavList(ACCOUNT_NAV, () => setMobileOpen(false))}
              </div>
              {user.isAdmin ? (
                <div className="pt-3 border-t border-border">
                  {renderNavList(ADMIN_NAV, () => setMobileOpen(false))}
                </div>
              ) : null}
            </div>
            <div className="p-3 border-t border-border">
              <Button
                variant="outline"
                size="sm"
                onClick={handleSignOut}
                className="w-full"
              >
                <LogOut className="h-4 w-4" />
                Sign Out
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar (Header requirements Section 6) */}
        <header className="h-14 border-b border-border bg-surface/95 px-4 lg:px-6 flex items-center justify-between gap-3 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              aria-label="Open navigation menu"
              onClick={() => setMobileOpen(true)}
              className="md:hidden p-1.5 rounded-lg border border-border text-secondary hover:text-foreground"
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="truncate">
              <span className="text-sm font-medium text-foreground">
                Hello, {user.display_name.split(" ")[0]}
              </span>
              <span className="hidden sm:inline text-xs text-secondary ml-2.5">
                {istToday} (IST)
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5">
            {/* Live Partner Online & Last Seen Status */}
            {partnerPresence ? (
              <Badge
                variant="outline"
                title={
                  partnerPresence.is_online
                    ? `${partnerPresence.display_name} is currently online`
                    : partnerPresence.updated_at
                    ? `${partnerPresence.display_name} was last seen ${new Intl.DateTimeFormat(
                        "en-IN",
                        {
                          timeZone: "Asia/Kolkata",
                          day: "2-digit",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: true,
                        }
                      ).format(new Date(partnerPresence.updated_at))} IST`
                    : `${partnerPresence.display_name} is currently offline`
                }
                className="inline-flex items-center gap-1.5"
              >
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    partnerPresence.is_online ? "bg-success" : "bg-zinc-500"
                  )}
                />
                <span>
                  {partnerPresence.display_name.split(" ")[0]}:{" "}
                  <strong
                    className={
                      partnerPresence.is_online
                        ? "text-success"
                        : "text-secondary"
                    }
                  >
                    {partnerPresence.is_online
                      ? "Online"
                      : `Last seen ${formatLastSeen(partnerPresence.updated_at)}`}
                  </strong>
                </span>
              </Badge>
            ) : null}

            {/* Configurable JEE Countdown Indicator */}
            <Badge
              variant="outline"
              title={
                jeeTargetDate
                  ? `${jeeTargetLabel}: ${new Date(jeeTargetDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" })}`
                  : "Exam date configurable by administrator"
              }
              className="hidden sm:inline-flex"
            >
              <Clock className="h-3 w-3 text-accent" />
              {countdownDays !== null ? (
                countdownDays >= 0 ? (
                  <span>
                    {jeeTargetLabel}: <strong>{countdownDays}d</strong>
                  </span>
                ) : (
                  <span>{jeeTargetLabel}: Completed</span>
                )
              ) : user.isAdmin ? (
                <Link href="/admin/announcements" className="hover:underline">
                  Set JEE Date
                </Link>
              ) : (
                <span>JEE Date: Unset</span>
              )}
            </Badge>

            {/* Daily Testing Streak */}
            <Badge
              variant={currentStreak > 0 ? "warning" : "default"}
              title="Qualifying IST daily testing streak"
            >
              <Flame className="h-3 w-3" />
              <span>{currentStreak}d streak</span>
            </Badge>

            {/* Theme Toggle (Complete Dark & Light Mode) */}
            {(
              <button
                type="button"
                aria-label="Toggle color theme"
                onClick={() =>
                  setTheme(resolvedTheme === "dark" ? "light" : "dark")
                }
                className="h-8 w-8 rounded-lg border border-border bg-elevated flex items-center justify-center text-secondary hover:text-foreground cursor-pointer"
              >
                {resolvedTheme === "dark" ? (
                  <Sun className="h-3.5 w-3.5" />
                ) : (
                  <Moon className="h-3.5 w-3.5" />
                )}
              </button>
            )}

            {/* Notification Indicator */}
            <Link
              href="/notifications"
              aria-label={`Notifications (${unreadCount} unread)`}
              className="relative h-8 w-8 rounded-lg border border-border bg-elevated flex items-center justify-center text-secondary hover:text-foreground"
            >
              <Bell className="h-3.5 w-3.5" />
              {unreadCount > 0 ? (
                <span className="absolute -top-1 -right-1 h-4 min-w-4 px-1 rounded-full bg-accent text-accent-foreground text-[10px] font-semibold flex items-center justify-center tabular-nums">
                  {unreadCount > 9 ? "9+" : unreadCount}
                </span>
              ) : null}
            </Link>

            {/* Profile Chip */}
            <Link
              href="/profile"
              className="flex items-center gap-2 pl-1 pr-2.5 py-1 rounded-full border border-border bg-elevated hover:border-border-strong transition-colors"
            >
              <div
                className={cn(
                  "h-6 w-6 rounded-full text-[11px] font-bold flex items-center justify-center text-white",
                  user.student_slug === "vaishnavi" ? "bg-vaishnavi" : "bg-kunal"
                )}
              >
                {user.display_name.slice(0, 1).toUpperCase()}
              </div>
              <span className="hidden lg:inline text-xs font-medium text-foreground max-w-28 truncate">
                {user.display_name}
              </span>
            </Link>
          </div>
        </header>

        <main className="flex-1 px-4 pt-5 pb-8 md:p-6 lg:p-8 max-w-[1440px] w-full mx-auto overflow-x-hidden">
          {children}
        </main>
      </div>
    </div>
  );
}
