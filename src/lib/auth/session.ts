import crypto from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SignJWT, jwtVerify } from "jose";
import {
  createSupabaseServerClient,
  createSupabaseServiceClient,
} from "@/lib/supabase/server";
import { getSessionSecretBytes, isSupabaseCloudConfigured } from "@/lib/env";
import { withServiceTransaction, type SqlClient } from "@/lib/db/postgres";
import {
  hashPasswordScrypt,
  hashTokenSha256,
  verifyPasswordScrypt,
} from "@/lib/auth/password";
import { ensureDevFixturesForAdmin } from "@/lib/db/dev-fixtures";
import type { AuthenticatedUser, StudentSlug, UserRole } from "@/lib/types";

export const SESSION_COOKIE_NAME = "jee_duo_session";
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 14; // 14 days persistent session

export async function issueLocalSessionCookie(params: {
  userId: string;
  email: string;
  isAdmin: boolean;
}): Promise<string> {
  const token = await new SignJWT({
    email: params.email,
    adm: params.isAdmin,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(params.userId)
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(getSessionSecretBytes());

  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });

  return token;
}

export async function clearSessionCookies(): Promise<void> {
  if (isSupabaseCloudConfigured()) {
    const sb = await createSupabaseServerClient();
    if (sb) {
      await sb.auth.signOut().catch(() => {});
    }
  }
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

const authUserCache = new Map<
  string,
  { expiresAt: number; user: AuthenticatedUser | null }
>();
const AUTH_CACHE_TTL_MS = 30_000;

export function invalidateAuthUserCache(userId?: string): void {
  if (userId) authUserCache.delete(userId);
  else authUserCache.clear();
}

async function loadProfileWithRoles(
  tx: SqlClient,
  userId: string
): Promise<AuthenticatedUser | null> {
  const cached = authUserCache.get(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.user;
  }
  const profRes = await tx.query<{
    id: string;
    email: string;
    student_slug: StudentSlug | null;
    display_name: string;
    avatar_url: string | null;
    bio: string | null;
    timezone: string;
    theme_preference: "dark" | "light" | "system";
    is_active: boolean;
  }>(
    `SELECT id, email, student_slug, display_name, avatar_url, bio, timezone, theme_preference, is_active
     FROM public.profiles
     WHERE id = $1
     LIMIT 1`,
    [userId]
  );

  const profile = profRes.rows[0];
  if (!profile || !profile.is_active) return null;

  const roleRes = await tx.query<{ role: UserRole }>(
    `SELECT role FROM public.user_roles WHERE user_id = $1`,
    [userId]
  );
  const roles = roleRes.rows.map((r) => r.role);
  if (roles.length === 0) return null;

  const resolved: AuthenticatedUser = {
    id: profile.id,
    email: profile.email,
    student_slug: profile.student_slug,
    display_name: profile.display_name,
    avatar_url: profile.avatar_url,
    bio: profile.bio,
    timezone: profile.timezone,
    theme_preference: profile.theme_preference,
    roles,
    isAdmin: roles.includes("admin"),
  };
  authUserCache.set(userId, {
    expiresAt: Date.now() + AUTH_CACHE_TTL_MS,
    user: resolved,
  });
  return resolved;
}

export async function getAuthenticatedUser(): Promise<AuthenticatedUser | null> {
  let resolvedUserId: string | null = null;

  if (isSupabaseCloudConfigured()) {
    const sb = await createSupabaseServerClient();
    if (sb) {
      const { data } = await sb.auth.getUser();
      if (data?.user?.id) {
        resolvedUserId = data.user.id;
      }
    }
  }

  if (!resolvedUserId) {
    try {
      const cookieStore = await cookies();
      const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
      if (!rawToken) return null;
      const { payload } = await jwtVerify(rawToken, getSessionSecretBytes());
      if (typeof payload.sub === "string" && payload.sub.length > 0) {
        resolvedUserId = payload.sub;
      }
    } catch {
      return null;
    }
  }

  if (!resolvedUserId) return null;

  return withServiceTransaction((tx) =>
    loadProfileWithRoles(tx, resolvedUserId!)
  );
}

export async function requireUser(): Promise<AuthenticatedUser> {
  const user = await getAuthenticatedUser();
  if (!user) {
    redirect("/login");
  }
  return user;
}

export async function requireAdmin(): Promise<AuthenticatedUser> {
  const user = await requireUser();
  if (!user.isAdmin) {
    redirect("/dashboard?denied=admin");
  }
  return user;
}

async function seedInitialTargetsAndPreferences(
  tx: SqlClient,
  userId: string
): Promise<void> {
  await tx.query(
    `INSERT INTO public.notification_preferences (user_id, in_app_enabled, browser_enabled, email_enabled)
     VALUES ($1, true, false, false)
     ON CONFLICT (user_id) DO NOTHING`,
    [userId]
  );

  // Suggested initial preparation targets (Section 18):
  // Physics: 60/100, Chemistry: 60/100, Mathematics: 30/100, Overall: 150/300
  await tx.query(
    `INSERT INTO public.study_targets (user_id, subject_id, target_type, target_score, maximum_marks)
     VALUES ($1, NULL, 'overall', 150, 300)
     ON CONFLICT DO NOTHING`,
    [userId]
  );

  const subjects = await tx.query<{ id: string; code: string }>(
    `SELECT id, code FROM public.subjects`
  );
  for (const subj of subjects.rows) {
    const score = subj.code === "mathematics" ? 30 : 60;
    await tx.query(
      `INSERT INTO public.study_targets (user_id, subject_id, target_type, target_score, maximum_marks)
       VALUES ($1, $2, 'subject', $3, 100)
       ON CONFLICT DO NOTHING`,
      [userId, subj.id, score]
    );
  }
}

export async function getInvitationRosterStatus() {
  return withServiceTransaction(async (tx) => {
    const rows = await tx.query<{
      email: string;
      intended_display_name: string;
      student_slug: StudentSlug;
      grant_admin: boolean;
      redeemed_at: string | null;
    }>(
      `SELECT email, intended_display_name, student_slug, grant_admin, redeemed_at
       FROM public.allowed_invitations
       ORDER BY grant_admin DESC, intended_display_name ASC`
    );
    return rows.rows.map((r) => ({
      email: r.email,
      displayName: r.intended_display_name,
      studentSlug: r.student_slug,
      isAdminInvite: r.grant_admin,
      isActivated: Boolean(r.redeemed_at),
    }));
  });
}

export async function redeemInvitationAndRegister(params: {
  email: string;
  password: string;
  displayName?: string;
}): Promise<AuthenticatedUser> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const createdUser = await withServiceTransaction(async (tx) => {
    const adminEnvEmail = process.env.JEE_DUO_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
    const partnerEnvEmail = process.env.JEE_DUO_PARTNER_EMAIL?.trim().toLowerCase() ?? "";

    // Keep allowed_invitations synced with configured Vercel env emails before lookup
    if (adminEnvEmail && normalizedEmail === adminEnvEmail) {
      await tx.query(
        `INSERT INTO public.allowed_invitations (email, intended_display_name, student_slug, grant_admin)
         VALUES ($1, 'Kunal Phogat', 'kunal', true)
         ON CONFLICT (student_slug) DO UPDATE
         SET email = EXCLUDED.email
         WHERE public.allowed_invitations.redeemed_by IS NULL`,
        [adminEnvEmail]
      );
    } else if (partnerEnvEmail && normalizedEmail === partnerEnvEmail) {
      await tx.query(
        `INSERT INTO public.allowed_invitations (email, intended_display_name, student_slug, grant_admin)
         VALUES ($1, 'Vaishnavi Jawak', 'vaishnavi', false)
         ON CONFLICT (student_slug) DO UPDATE
         SET email = EXCLUDED.email
         WHERE public.allowed_invitations.redeemed_by IS NULL`,
        [partnerEnvEmail]
      );
    }

    const invRes = await tx.query<{
      id: string;
      email: string;
      intended_display_name: string;
      student_slug: StudentSlug;
      grant_admin: boolean;
      redeemed_by: string | null;
    }>(
      `SELECT id, email, intended_display_name, student_slug, grant_admin, redeemed_by
       FROM public.allowed_invitations
       WHERE lower(email) = $1
       FOR UPDATE`,
      [normalizedEmail]
    );

    const invite = invRes.rows[0];
    if (!invite) {
      throw new Error(
        "FORBIDDEN: Registration is strictly invitation-only for authorised JEE DUO members."
      );
    }

    if (invite.redeemed_by) {
      throw new Error(
        "CONFLICT: This invitation has already been activated. Please sign in with your password."
      );
    }

    const displayName =
      params.displayName?.trim() || invite.intended_display_name;

    let userId: string;

    if (isSupabaseCloudConfigured()) {
      const sbAdmin = createSupabaseServiceClient();
      if (!sbAdmin) {
        throw new Error(
          "SUPABASE_SERVICE_ROLE_KEY is required to provision invited accounts."
        );
      }
      const { data, error } = await sbAdmin.auth.admin.createUser({
        email: normalizedEmail,
        password: params.password,
        email_confirm: true,
        user_metadata: { display_name: displayName },
      });
      if (error || !data.user) {
        throw new Error(error?.message ?? "Supabase user creation failed.");
      }
      userId = data.user.id;
    } else {
      const pwHash = hashPasswordScrypt(params.password);
      const generatedId = crypto.randomUUID();
      const userInsert = await tx.query<{ id: string }>(
        `INSERT INTO auth.users (id, email, encrypted_password, raw_user_meta_data, email_confirmed_at, last_sign_in_at)
         VALUES ($1, $2, $3, $4::jsonb, now(), now())
         RETURNING id`,
        [
          generatedId,
          normalizedEmail,
          pwHash,
          JSON.stringify({ display_name: displayName }),
        ]
      );
      userId = userInsert.rows[0].id;
    }

    await tx.query(
      `INSERT INTO public.profiles (id, email, student_slug, display_name, timezone)
       VALUES ($1, $2, $3, $4, 'Asia/Kolkata')`,
      [userId, normalizedEmail, invite.student_slug, displayName]
    );

    await tx.query(
      `INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'student')`,
      [userId]
    );
    if (invite.grant_admin) {
      await tx.query(
        `INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`,
        [userId]
      );
    }

    await tx.query(
      `UPDATE public.allowed_invitations
       SET redeemed_by = $1, redeemed_at = now()
       WHERE id = $2`,
      [userId, invite.id]
    );

    await seedInitialTargetsAndPreferences(tx, userId);

    await tx.query(
      `INSERT INTO public.audit_logs (actor_id, action, entity_type, entity_id, metadata)
       VALUES ($1, 'account_activated', 'profile', $3, $2::jsonb)`,
      [
        userId,
        JSON.stringify({
          email: normalizedEmail,
          roles: invite.grant_admin ? ["admin", "student"] : ["student"],
        }),
        String(userId),
      ]
    );

    const fullUser = await loadProfileWithRoles(tx, userId);
    if (!fullUser) {
      throw new Error("Account activation failed.");
    }
    return fullUser;
  });

  if (createdUser.isAdmin) {
    await ensureDevFixturesForAdmin(createdUser.id);
  }

  if (isSupabaseCloudConfigured()) {
    const sb = await createSupabaseServerClient();
    if (sb) {
      await sb.auth.signInWithPassword({
        email: normalizedEmail,
        password: params.password,
      });
    }
  } else {
    await issueLocalSessionCookie({
      userId: createdUser.id,
      email: createdUser.email,
      isAdmin: createdUser.isAdmin,
    });
  }

  return createdUser;
}

export async function signInWithEmailPassword(params: {
  email: string;
  password: string;
}): Promise<AuthenticatedUser> {
  const normalizedEmail = params.email.trim().toLowerCase();

  if (isSupabaseCloudConfigured()) {
    const sb = await createSupabaseServerClient();
    if (sb) {
      const { data, error } = await sb.auth.signInWithPassword({
        email: normalizedEmail,
        password: params.password,
      });
      if (!error && data.user) {
        const user = await withServiceTransaction((tx) =>
          loadProfileWithRoles(tx, data.user.id)
        );
        if (!user) {
          await sb.auth.signOut();
          throw new Error(
            "FORBIDDEN: Account is not authorised on this private JEE DUO platform."
          );
        }
        await issueLocalSessionCookie({
          userId: user.id,
          email: user.email,
          isAdmin: user.isAdmin,
        });
        return user;
      }
    }
    // Fall through to scrypt verification for accounts activated prior to Supabase Auth key setup
  }

  const user = await withServiceTransaction(async (tx) => {
    const authRes = await tx.query<{
      id: string;
      email: string;
      encrypted_password: string | null;
    }>(
      `SELECT id, email, encrypted_password
       FROM auth.users
       WHERE lower(email) = $1
       LIMIT 1`,
      [normalizedEmail]
    );
    const authRow = authRes.rows[0];
    if (
      !authRow ||
      !verifyPasswordScrypt(params.password, authRow.encrypted_password)
    ) {
      throw new Error("INVALID_CREDENTIALS: Invalid email or password.");
    }

    await tx.query(
      `UPDATE auth.users SET last_sign_in_at = now() WHERE id = $1`,
      [authRow.id]
    );

    const profile = await loadProfileWithRoles(tx, authRow.id);
    if (!profile) {
      throw new Error(
        "FORBIDDEN: Account does not hold an active JEE DUO role."
      );
    }
    return profile;
  });

  if (user.isAdmin) {
    await ensureDevFixturesForAdmin(user.id);
  }

  await issueLocalSessionCookie({
    userId: user.id,
    email: user.email,
    isAdmin: user.isAdmin,
  });

  return user;
}

export async function initiatePasswordRecovery(email: string): Promise<{
  deliveredVia: "supabase_auth" | "local_token";
  localDevToken?: string;
}> {
  const normalizedEmail = email.trim().toLowerCase();

  if (isSupabaseCloudConfigured()) {
    const sb = await createSupabaseServerClient();
    if (sb) {
      const appUrl =
        process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000";
      await sb.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: `${appUrl}/login?mode=reset`,
      });
    }
    return { deliveredVia: "supabase_auth" };
  }

  const rawToken = crypto.randomBytes(20).toString("hex");
  const tokenHash = hashTokenSha256(rawToken);

  const updated = await withServiceTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `UPDATE auth.users
       SET reset_token_hash = $1,
           reset_token_expires_at = now() + interval '30 minutes'
       WHERE lower(email) = $2
       RETURNING id`,
      [tokenHash, normalizedEmail]
    );
    return res.rows.length > 0;
  });

  return {
    deliveredVia: "local_token",
    localDevToken:
      updated && process.env.NODE_ENV !== "production" ? rawToken : undefined,
  };
}

export async function completeLocalPasswordRecovery(params: {
  email: string;
  token: string;
  newPassword: string;
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase();
  const tokenHash = hashTokenSha256(params.token.trim());
  const newPwHash = hashPasswordScrypt(params.newPassword);

  await withServiceTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `UPDATE auth.users
       SET encrypted_password = $1,
           reset_token_hash = NULL,
           reset_token_expires_at = NULL,
           updated_at = now()
       WHERE lower(email) = $2
         AND reset_token_hash = $3
         AND reset_token_expires_at > now()
       RETURNING id`,
      [newPwHash, normalizedEmail, tokenHash]
    );
    if (res.rows.length === 0) {
      throw new Error("Invalid or expired password recovery token.");
    }
  });
}
