export function isSupabaseCloudConfigured(): boolean {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() ?? "";
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ?? "";
  return (
    url.length > 0 &&
    anon.length > 0 &&
    !url.includes("your-project-ref.supabase.co") &&
    !anon.includes("your-supabase-publishable")
  );
}

export function isLocalEngineAllowed(): boolean {
  if (process.env.JEE_DUO_LOCAL_ENGINE === "true") return true;
  if (isSupabaseCloudConfigured()) return false;
  return process.env.NODE_ENV !== "production";
}

export function shouldSeedDevFixtures(): boolean {
  if (process.env.JEE_DUO_SEED_DEV_FIXTURES === "false") return false;
  if (process.env.JEE_DUO_SEED_DEV_FIXTURES === "true") return true;
  return isLocalEngineAllowed() && process.env.NODE_ENV !== "production";
}

export function getDataDir(): string {
  return process.env.JEE_DUO_DATA_DIR?.trim() || ".local-data";
}

export function getSessionSecretBytes(): Uint8Array {
  const raw =
    process.env.JEE_DUO_SESSION_SECRET?.trim() ||
    (process.env.NODE_ENV !== "production"
      ? "jee-duo-local-dev-only-secret-key-minimum-32-chars-987654"
      : "");
  if (!raw || raw.length < 32) {
    throw new Error(
      "JEE_DUO_SESSION_SECRET must be configured with at least 32 characters in production."
    );
  }
  return new TextEncoder().encode(raw);
}

export function getAuthorizedEmails(): {
  kunalEmail: string;
  vaishnaviEmail: string;
} {
  return {
    kunalEmail: (
      process.env.JEE_DUO_ADMIN_EMAIL?.trim() || "kunal@jeeduo.local"
    ).toLowerCase(),
    vaishnaviEmail: (
      process.env.JEE_DUO_PARTNER_EMAIL?.trim() || "vaishnavi@jeeduo.local"
    ).toLowerCase(),
  };
}
