"use client";

import * as React from "react";
import { Award, Save, Shield, Upload } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Textarea,
} from "@/components/ui/primitives";
import { ErrorState, PageSkeleton } from "@/components/ui/feedback-states";

export default function ProfilePage() {
  const [user, setUser] = React.useState<Record<string, unknown> | null>(null);
  const [displayName, setDisplayName] = React.useState("");
  const [bio, setBio] = React.useState("");
  const [avatarUrl, setAvatarUrl] = React.useState<string | null>(null);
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
        setError(data.error || "Unable to load profile.");
        return;
      }
      setUser(data.user);
      setDisplayName(data.user.display_name ?? "");
      setBio(data.user.bio ?? "");
      setAvatarUrl(data.user.avatar_url ?? null);
    } catch {
      setError("Network error loading profile.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setNotice(null);
    setError(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: displayName.trim(),
          bio: bio.trim() || null,
          avatar_url: avatarUrl,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to update profile.");
        return;
      }
      setUser(data.user);
      setNotice("Profile updated.");
    } finally {
      setSaving(false);
    }
  }

  async function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("file", file);
    fd.append("bucket", "avatars");
    const res = await fetch("/api/storage/upload", {
      method: "POST",
      body: fd,
    });
    const data = await res.json();
    if (res.ok && data.signedUrl) {
      setAvatarUrl(data.signedUrl);
      setNotice("Avatar uploaded. Click Save Profile to persist.");
    } else {
      setError(data.error || "Avatar upload failed.");
    }
  }

  if (loading) return <PageSkeleton cards={2} />;
  if (error && !user) return <ErrorState message={error} onRetry={load} />;

  const isKunal = user?.student_slug === "kunal";

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="type-page-title">Student Profile</h1>
        <p className="text-sm text-secondary mt-1">
          Manage your display name, profile photograph, and academic notes. Roles are strictly enforced server-side.
        </p>
      </div>

      {notice ? (
        <div className="p-3 rounded-xl border border-success/40 bg-success/10 text-success text-xs">
          {notice}
        </div>
      ) : null}

      {error ? (
        <div className="p-3 rounded-xl border border-error/40 bg-error/10 text-error text-xs">
          {error}
        </div>
      ) : null}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            {avatarUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={avatarUrl}
                alt={displayName}
                className="h-14 w-14 rounded-full object-cover border border-border"
              />
            ) : (
              <div
                className={`h-14 w-14 rounded-full text-lg font-bold text-white flex items-center justify-center ${
                  isKunal ? "bg-kunal" : "bg-vaishnavi"
                }`}
              >
                {displayName.slice(0, 1).toUpperCase()}
              </div>
            )}
            <div>
              <CardTitle>{displayName}</CardTitle>
              <CardDescription>{String(user?.email ?? "")}</CardDescription>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {Boolean(user?.isAdmin) ? (
              <Badge variant="kunal">
                <Shield className="h-3 w-3" />
                Administrator &amp; Student
              </Badge>
            ) : (
              <Badge variant="vaishnavi">
                <Award className="h-3 w-3" />
                Student
              </Badge>
            )}
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSave} className="space-y-4">
            <div>
              <Label>Profile Photograph</Label>
              <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-border bg-elevated text-xs font-medium cursor-pointer hover:border-border-strong">
                <Upload className="h-3.5 w-3.5" />
                Upload Photograph (PNG / JPEG / WebP)
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleAvatarUpload}
                  className="hidden"
                />
              </label>
            </div>

            <div>
              <Label htmlFor="prof-name">Display Name</Label>
              <Input
                id="prof-name"
                required
                minLength={2}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>

            <div>
              <Label htmlFor="prof-bio">Preparation Focus / Target Note</Label>
              <Textarea
                id="prof-bio"
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                placeholder="e.g., Target 99.5+ %ile — prioritising Calculus & Electrochemistry accuracy."
              />
            </div>

            <div>
              <Label>Calendar Timezone</Label>
              <Input disabled value="Asia/Kolkata (IST, UTC+05:30)" />
            </div>

            <Button type="submit" disabled={saving}>
              <Save className="h-4 w-4" />
              {saving ? "Saving..." : "Save Profile"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
