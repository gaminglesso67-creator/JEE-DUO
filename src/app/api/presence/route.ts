import { NextResponse } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withServiceTransaction } from "@/lib/db/postgres";

export async function GET() {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const data = await withServiceTransaction(async (tx) => {
      // Record current user's heartbeat
      await tx.query(
        `UPDATE public.profiles SET updated_at = now() WHERE id = $1`,
        [user.id]
      );

      // Fetch partner's presence (online if active within the last 2 minutes)
      const partnerRes = await tx.query<{
        id: string;
        display_name: string;
        student_slug: string | null;
        updated_at: string;
        is_online: boolean;
      }>(
        `SELECT id,
                display_name,
                student_slug,
                updated_at,
                (updated_at >= now() - interval '2 minutes') AS is_online
         FROM public.profiles
         WHERE id <> $1 AND is_active = true
         LIMIT 1`,
        [user.id]
      );

      return partnerRes.rows[0] ?? null;
    });

    return NextResponse.json(
      { partner: data },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json({ partner: null });
  }
}
