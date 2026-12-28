import { NextResponse, type NextRequest } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { withServiceTransaction } from "@/lib/db/postgres";

/**
 * Handles Supabase Auth PKCE callback links (Google/Gmail OAuth, password recovery, magic links).
 * Enforces the strict private 2-student JEE DUO invitation allowlist before granting access.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const next = searchParams.get("next") ?? "/dashboard";
  const safeNext =
    next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";

  if (!code) {
    return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
  }

  const supabase = await createSupabaseServerClient();
  if (!supabase) {
    return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
  }

  const { error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code);
  if (exchangeErr) {
    return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const email = user?.email?.trim().toLowerCase();
  if (!user || !email) {
    await supabase.auth.signOut();
    return NextResponse.redirect(`${origin}/login?error=auth_callback_failed`);
  }

  // Enforce private 2-student invitation allowlist (Kunal Phogat & Vaishnavi Jawak only)
  const adminEmail = process.env.JEE_DUO_ADMIN_EMAIL?.trim().toLowerCase() ?? "";
  const partnerEmail = process.env.JEE_DUO_PARTNER_EMAIL?.trim().toLowerCase() ?? "";

  try {
    const allowed = await withServiceTransaction(async (tx) => {
      const invRes = await tx.query<{
        email: string;
        display_name: string;
        student_slug: "kunal" | "vaishnavi";
        is_admin_invite: boolean;
      }>(
        `SELECT email, display_name, student_slug, is_admin_invite
         FROM public.allowed_invitations
         WHERE lower(email) = $1
         LIMIT 1`,
        [email]
      );

      let invite = invRes.rows[0] ?? null;

      // Also honour JEE_DUO_ADMIN_EMAIL / JEE_DUO_PARTNER_EMAIL env vars if configured
      if (!invite && (email === adminEmail || email === partnerEmail)) {
        const isAdmin = email === adminEmail;
        const slug = isAdmin ? "kunal" : "vaishnavi";
        const defaultName = isAdmin
          ? "Kunal Phogat"
          : "Vaishnavi Jawak";
        invite = {
          email,
          display_name:
            (user.user_metadata?.full_name as string | undefined) || defaultName,
          student_slug: slug,
          is_admin_invite: isAdmin,
        };
      }

      if (!invite) {
        return false;
      }

      // Ensure profile exists and role is enforced server-side (never from client metadata)
      await tx.query(
        `INSERT INTO public.profiles (
           id, email, display_name, student_slug, avatar_url, role, is_active
         ) VALUES (
           $1, $2, $3, $4, $5, $6, true
         )
         ON CONFLICT (id) DO UPDATE
         SET email = EXCLUDED.email,
             avatar_url = COALESCE(public.profiles.avatar_url, EXCLUDED.avatar_url),
             is_active = true`,
        [
          user.id,
          email,
          invite.display_name,
          invite.student_slug,
          (user.user_metadata?.avatar_url as string | undefined) ?? null,
          invite.is_admin_invite ? "admin" : "student",
        ]
      );

      await tx.query(
        `UPDATE public.allowed_invitations
         SET accepted_at = COALESCE(accepted_at, now())
         WHERE lower(email) = $1`,
        [email]
      );

      return true;
    });

    if (!allowed) {
      await supabase.auth.signOut();
      return NextResponse.redirect(`${origin}/login?error=not_invited`);
    }
  } catch {
    // If DB sync fails temporarily, still block non-env-allowlisted emails
    if (email !== adminEmail && email !== partnerEmail) {
      await supabase.auth.signOut();
      return NextResponse.redirect(`${origin}/login?error=not_invited`);
    }
  }

  return NextResponse.redirect(`${origin}${safeNext}`);
}
