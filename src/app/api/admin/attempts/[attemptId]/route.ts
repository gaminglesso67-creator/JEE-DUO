import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withServiceTransaction } from "@/lib/db/postgres";
import { invalidateAnalyticsCache } from "@/lib/services/analytics-service";

export async function DELETE(
  _request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const { attemptId } = await context.params;

  const deleted = await withServiceTransaction(async (tx) => {
    // Admins can delete any attempt; students can delete ONLY their own attempt records
    const res = user.isAdmin
      ? await tx.query<{ id: string }>(
          `DELETE FROM public.attempts WHERE id = $1 RETURNING id`,
          [attemptId]
        )
      : await tx.query<{ id: string }>(
          `DELETE FROM public.attempts WHERE id = $1 AND user_id = $2 RETURNING id`,
          [attemptId, user.id]
        );
    return res.rows[0] ?? null;
  });

  if (!deleted) {
    return NextResponse.json({ error: "Attempt record not found." }, { status: 404 });
  }

  invalidateAnalyticsCache();
  return NextResponse.json({ deleted: true, attemptId: deleted.id });
}
