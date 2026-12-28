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
  const user = await getAuthenticatedUser();
  const params = await searchParams;
  if (user) {
    redirect(params.next || "/dashboard");
  }

  const roster = await getInvitationRosterStatus();

  return (
    <LoginClient
      roster={roster}
      nextPath={params.next || "/dashboard"}
      runtimeMode={
        isSupabaseCloudConfigured()
          ? "supabase_cloud"
          : isLocalEngineAllowed()
          ? "local_postgres"
          : "unconfigured"
      }
    />
  );
}
