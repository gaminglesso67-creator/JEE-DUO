"use client";

import * as React from "react";
import { useTheme } from "@/components/providers/theme-provider";
import { Download, Moon, Save, Sun } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { ErrorState, PageSkeleton } from "@/components/ui/feedback-states";

export default function SettingsAndExportsPage() {
  const { theme, setTheme } = useTheme();
  const [inAppEnabled, setInAppEnabled] = React.useState(true);
  const [browserEnabled, setBrowserEnabled] = React.useState(false);
  const [emailEnabled, setEmailEnabled] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/profile");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load settings.");
        return;
      }
      if (data.preferences) {
        setInAppEnabled(Boolean(data.preferences.in_app_enabled));
        setBrowserEnabled(Boolean(data.preferences.browser_enabled));
        setEmailEnabled(Boolean(data.preferences.email_enabled));
      }
    } catch {
      setError("Network error loading settings.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function savePreferences(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          theme_preference:
            theme === "light" || theme === "dark" ? theme : "system",
          notification_preferences: {
            in_app_enabled: inAppEnabled,
            browser_enabled: browserEnabled,
            email_enabled: emailEnabled,
          },
        }),
      });
      if (res.ok) {
        setNotice("Preferences saved.");
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <PageSkeleton cards={3} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="type-page-title">Settings &amp; Data Ownership</h1>
        <p className="text-sm text-secondary mt-1">
          Configure appearance, notification channels, and export your complete examination data as CSV.
        </p>
      </div>

      {notice ? (
        <div className="p-3 rounded-xl border border-success/40 bg-success/10 text-success text-xs">
          {notice}
        </div>
      ) : null}

      {/* Appearance & Notification Preferences */}
      <Card>
        <CardHeader>
          <CardTitle>Interface Theme &amp; Notification Channels</CardTitle>
          <CardDescription>
            Full Dark Mode (#09090B canvas) and Light Mode (#F8FAFC canvas) supported.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={savePreferences} className="space-y-5">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                variant={theme === "dark" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("dark")}
              >
                <Moon className="h-3.5 w-3.5" />
                Dark Mode
              </Button>
              <Button
                type="button"
                variant={theme === "light" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("light")}
              >
                <Sun className="h-3.5 w-3.5" />
                Light Mode
              </Button>
              <Button
                type="button"
                variant={theme === "system" ? "default" : "outline"}
                size="sm"
                onClick={() => setTheme("system")}
              >
                System Default
              </Button>
            </div>

            <div className="space-y-2.5 text-xs">
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={inAppEnabled}
                  onChange={(e) => setInAppEnabled(e.target.checked)}
                />
                <span>In-app notifications (Recommended)</span>
              </label>
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={browserEnabled}
                  onChange={(e) => setBrowserEnabled(e.target.checked)}
                />
                <span>Browser Web Push notifications</span>
              </label>
              <label className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={emailEnabled}
                  onChange={(e) => setEmailEnabled(e.target.checked)}
                />
                <span>Transactional Email notifications (when Resend is configured)</span>
              </label>
            </div>

            <Button type="submit" size="sm" disabled={saving}>
              <Save className="h-4 w-4" />
              {saving ? "Saving..." : "Save Preferences"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Section 28: Export & Data Ownership */}
      <Card>
        <CardHeader>
          <CardTitle>CSV Data Exports &amp; Ownership</CardTitle>
          <CardDescription>
            Every export respects server-side Row-Level Security and result-release restrictions.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {[
            {
              scope: "all_results",
              label: "All Examination Results",
              desc: "Every released attempt score, accuracy, and timing.",
            },
            {
              scope: "subjects",
              label: "Subject-Wise Performance",
              desc: "Physics, Chemistry & Mathematics breakdowns.",
            },
            {
              scope: "mistakes",
              label: "Personal Mistake Notebook",
              desc: "Private notes, error classifications & revision dates.",
            },
            {
              scope: "scoreboard",
              label: "Global Scoreboard",
              desc: "Released Kunal & Vaishnavi scoreboard records.",
            },
            {
              scope: "chapters",
              label: "Chapter Heatmap Analytics",
              desc: "Verified chapter sample sizes, accuracy & bands.",
            },
          ].map((exp) => (
            <a
              key={exp.scope}
              href={`/api/export?scope=${exp.scope}`}
              download
              className="p-3.5 rounded-xl border border-border bg-elevated/40 hover:border-border-strong flex flex-col justify-between gap-3"
            >
              <div>
                <div className="font-semibold text-sm text-foreground">
                  {exp.label}
                </div>
                <p className="text-xs text-secondary mt-1">{exp.desc}</p>
              </div>
              <div className="text-xs font-medium text-accent inline-flex items-center gap-1.5">
                <Download className="h-3.5 w-3.5" />
                Download CSV
              </div>
            </a>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
