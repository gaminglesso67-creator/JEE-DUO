"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  UserCheck,
} from "lucide-react";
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
} from "@/components/ui/primitives";
import type { StudentSlug } from "@/lib/types";

interface RosterMember {
  email: string;
  displayName: string;
  studentSlug: StudentSlug;
  isAdminInvite: boolean;
  isActivated: boolean;
}

export function LoginClient({
  roster,
  nextPath,
  runtimeMode,
}: {
  roster: RosterMember[];
  nextPath: string;
  runtimeMode: "supabase_cloud" | "local_postgres" | "unconfigured";
}) {
  const router = useRouter();
  const hasPendingInvites = roster.some((m) => !m.isActivated);
  const [tab, setTab] = React.useState<"signin" | "activate" | "recover">(
    roster.every((m) => !m.isActivated) ? "activate" : "signin"
  );

  const [email, setEmail] = React.useState(roster[0]?.email ?? "");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [displayName, setDisplayName] = React.useState("");
  const [recoveryToken, setRecoveryToken] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [issuedDevToken, setIssuedDevToken] = React.useState<string | null>(
    null
  );

  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Sign in failed.");
        return;
      }
      router.push(nextPath);
      router.refresh();
    } catch {
      setError("Network error while signing in.");
    } finally {
      setLoading(false);
    }
  }

  async function handleActivate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/activate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          password,
          display_name: displayName.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Account activation failed.");
        return;
      }
      router.push(nextPath);
      router.refresh();
    } catch {
      setError("Network error while activating invited account.");
    } finally {
      setLoading(false);
    }
  }

  async function handleRequestRecovery(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Recovery request failed.");
        return;
      }
      if (data.localDevToken) {
        setIssuedDevToken(data.localDevToken);
        setRecoveryToken(data.localDevToken);
        setNotice(
          "Local development recovery token generated. Set your new password below."
        );
      } else {
        setNotice(
          "If this invited email is registered, password recovery instructions have been dispatched."
        );
      }
    } catch {
      setError("Network error during recovery request.");
    } finally {
      setLoading(false);
    }
  }

  async function handleCompleteRecovery(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/recover", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          token: recoveryToken,
          new_password: newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Password reset failed.");
        return;
      }
      setNotice("Password updated. Sign in with your new password.");
      setIssuedDevToken(null);
      setPassword("");
      setTab("signin");
    } catch {
      setError("Network error completing password reset.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-background flex flex-col justify-between px-4 py-8">
      <header className="max-w-5xl w-full mx-auto flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-accent text-accent-foreground font-bold flex items-center justify-center tracking-tight">
            JD
          </div>
          <div>
            <div className="font-semibold text-base tracking-tight text-foreground">
              JEE DUO
            </div>
            <div className="text-xs text-secondary">
              Two minds. One mission.
            </div>
          </div>
        </div>
        <Badge variant="outline">
          <Lock className="h-3 w-3" />
          Invitation-Only Platform
        </Badge>
      </header>

      <main className="max-w-5xl w-full mx-auto my-8 grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <section className="lg:col-span-6 space-y-5">
          <h1 className="type-display text-foreground">
            Collaborative JEE Main CBT & Performance Precision.
          </h1>
          <p className="text-secondary type-body max-w-xl">
            Private examination, synchronized shared rooms, deterministic NTA
            marking, and structured mistake correction built exclusively for{" "}
            <strong className="text-foreground">Kunal Phogat</strong> and{" "}
            <strong className="text-foreground">Vaishnavi Jawak</strong>.
          </p>

          <div className="space-y-2.5 pt-2">
            <div className="text-xs font-medium text-secondary">
              Authorised Member Roster (Max 2 Seats)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {roster.map((member) => (
                <button
                  key={member.email}
                  type="button"
                  onClick={() => {
                    setEmail(member.email);
                    setDisplayName(member.displayName);
                    setTab(member.isActivated ? "signin" : "activate");
                    setError(null);
                  }}
                  className="text-left p-3.5 rounded-xl border border-border bg-surface hover:border-border-strong transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-sm text-foreground">
                      {member.displayName}
                    </span>
                    <Badge
                      variant={
                        member.studentSlug === "kunal" ? "kunal" : "vaishnavi"
                      }
                    >
                      {member.isAdminInvite ? "Admin + Student" : "Student"}
                    </Badge>
                  </div>
                  <div className="text-xs text-secondary mt-1 truncate">
                    {member.email}
                  </div>
                  <div className="flex items-center gap-1.5 text-xs mt-2">
                    {member.isActivated ? (
                      <span className="text-success inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Activated — click to sign in
                      </span>
                    ) : (
                      <span className="text-warning inline-flex items-center gap-1">
                        <KeyRound className="h-3.5 w-3.5" />
                        Invitation ready — click to set password
                      </span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {runtimeMode === "local_postgres" ? (
            <div className="p-3 rounded-lg border border-border bg-elevated/60 text-xs text-secondary">
              <strong className="text-foreground">
                Local PostgreSQL Parity Engine Active:
              </strong>{" "}
              Running embedded PostgreSQL 16 (PGlite) with full SQL migrations
              and Row-Level Security. Configure Supabase credentials in{" "}
              <code>.env.local</code> for cloud deployment.
            </div>
          ) : null}
        </section>

        <section className="lg:col-span-6">
          <Card className="max-w-md mx-auto">
            <CardHeader>
              <div className="flex items-center gap-1.5 p-1 rounded-lg bg-elevated border border-border mb-2">
                <button
                  type="button"
                  data-testid="tab-signin"
                  onClick={() => {
                    setTab("signin");
                    setError(null);
                  }}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    tab === "signin"
                      ? "bg-surface text-foreground border border-border"
                      : "text-secondary hover:text-foreground"
                  }`}
                >
                  Sign In
                </button>
                <button
                  type="button"
                  data-testid="tab-activate"
                  onClick={() => {
                    setTab("activate");
                    setError(null);
                  }}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    tab === "activate"
                      ? "bg-surface text-foreground border border-border"
                      : "text-secondary hover:text-foreground"
                  }`}
                >
                  Activate Invite
                  {hasPendingInvites ? " •" : ""}
                </button>
                <button
                  type="button"
                  data-testid="tab-recover"
                  onClick={() => {
                    setTab("recover");
                    setError(null);
                  }}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                    tab === "recover"
                      ? "bg-surface text-foreground border border-border"
                      : "text-secondary hover:text-foreground"
                  }`}
                >
                  Recovery
                </button>
              </div>

              <CardTitle>
                {tab === "signin"
                  ? "Sign in to JEE DUO"
                  : tab === "activate"
                  ? "Activate Invited Account"
                  : "Password Recovery"}
              </CardTitle>
              <CardDescription>
                {tab === "signin"
                  ? "Enter your invited email and password to resume preparation."
                  : tab === "activate"
                  ? "Unrestricted public registration is disabled. Only the two pre-authorised emails can activate."
                  : "Request a password reset for your authorised account."}
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              {error ? (
                <div
                  role="alert"
                  data-testid="auth-error"
                  className="p-3 rounded-lg border border-error/40 bg-error/10 text-error text-xs"
                >
                  {error}
                </div>
              ) : null}

              {notice ? (
                <div className="p-3 rounded-lg border border-success/40 bg-success/10 text-success text-xs">
                  {notice}
                </div>
              ) : null}

              {tab === "signin" ? (
                <form onSubmit={handleSignIn} className="space-y-4">
                  <div>
                    <Label htmlFor="signin-email">Email Address</Label>
                    <Input
                      id="signin-email"
                      data-testid="signin-email"
                      type="email"
                      autoComplete="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="kunal@jeeduo.local"
                    />
                  </div>
                  <div>
                    <Label htmlFor="signin-password">Password</Label>
                    <div className="relative">
                      <Input
                        id="signin-password"
                        data-testid="signin-password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Minimum 8 characters"
                        className="pr-10"
                      />
                      <button
                        type="button"
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        onClick={() => setShowPassword((v) => !v)}
                        className="absolute inset-y-0 right-0 px-3 flex items-center text-secondary hover:text-foreground cursor-pointer"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>
                  <Button
                    type="submit"
                    data-testid="signin-submit"
                    disabled={loading}
                    className="w-full"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    {loading ? "Authenticating..." : "Sign In"}
                  </Button>
                </form>
              ) : null}

              {tab === "activate" ? (
                <form onSubmit={handleActivate} className="space-y-4">
                  <div>
                    <Label htmlFor="activate-email">Invited Email Address</Label>
                    <Input
                      id="activate-email"
                      data-testid="activate-email"
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="Invited member email"
                    />
                  </div>
                  <div>
                    <Label htmlFor="activate-name">Display Name</Label>
                    <Input
                      id="activate-name"
                      data-testid="activate-name"
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Kunal Phogat or Vaishnavi Jawak"
                    />
                  </div>
                  <div>
                    <Label htmlFor="activate-password">Choose Password</Label>
                    <Input
                      id="activate-password"
                      data-testid="activate-password"
                      type="password"
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="At least 8 characters"
                    />
                  </div>
                  <Button
                    type="submit"
                    data-testid="activate-submit"
                    disabled={loading}
                    className="w-full"
                  >
                    <UserCheck className="h-4 w-4" />
                    {loading ? "Activating Account..." : "Activate & Enter Platform"}
                  </Button>
                </form>
              ) : null}

              {tab === "recover" ? (
                <div className="space-y-4">
                  <form onSubmit={handleRequestRecovery} className="space-y-3">
                    <div>
                      <Label htmlFor="recover-email">Invited Email</Label>
                      <Input
                        id="recover-email"
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </div>
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={loading}
                      className="w-full"
                    >
                      {loading ? "Sending..." : "Initiate Password Reset"}
                    </Button>
                  </form>

                  {issuedDevToken || recoveryToken ? (
                    <form
                      onSubmit={handleCompleteRecovery}
                      className="space-y-3 pt-3 border-t border-border"
                    >
                      <div>
                        <Label htmlFor="recover-token">Recovery Token</Label>
                        <Input
                          id="recover-token"
                          value={recoveryToken}
                          onChange={(e) => setRecoveryToken(e.target.value)}
                          required
                        />
                      </div>
                      <div>
                        <Label htmlFor="recover-new-pw">New Password</Label>
                        <Input
                          id="recover-new-pw"
                          type="password"
                          minLength={8}
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          required
                        />
                      </div>
                      <Button type="submit" disabled={loading} className="w-full">
                        Complete Password Reset
                      </Button>
                    </form>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>
        </section>
      </main>

      <footer className="max-w-5xl w-full mx-auto text-xs text-muted flex flex-wrap items-center justify-between gap-2">
        <span>JEE DUO • Private Academic Assessment Environment</span>
        <span>Protected by PostgreSQL Row-Level Security</span>
      </footer>
    </div>
  );
}
