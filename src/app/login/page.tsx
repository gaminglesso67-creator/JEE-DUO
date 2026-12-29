import { redirect } from "next/navigation";
import {
  getAuthenticatedUser,
  getInvitationRosterStatus,
} from "@/lib/auth/session";
import { isLocalEngineAllowed, isSupabaseCloudConfigured } from "@/lib/env";
import { LoginClient } from "@/components/auth/login-client";

export const metadata = {
  title: "Sign In",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const supabaseConfigured = isSupabaseCloudConfigured();
  const localAllowed = isLocalEngineAllowed();
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());

  let user = null;
  let roster: Awaited<ReturnType<typeof getInvitationRosterStatus>> = [];
  let runtimeMode: "supabase_cloud" | "local_postgres" | "unconfigured" =
    supabaseConfigured
      ? "supabase_cloud"
      : localAllowed || hasDatabaseUrl
      ? "local_postgres"
      : "unconfigured";

  if (runtimeMode !== "unconfigured") {
    try {
      user = await getAuthenticatedUser();
    } catch {
      runtimeMode = "unconfigured";
    }
  }

  if (user) {
    redirect(params.next || "/dashboard");
  }

  if (runtimeMode !== "unconfigured") {
    try {
      roster = await getInvitationRosterStatus();
    } catch {
      runtimeMode = "unconfigured";
      roster = [];
    }
  }

  return (
    <LoginClient
      roster={roster}
      nextPath={params.next || "/dashboard"}
      runtimeMode={runtimeMode}
    />
  );
}
