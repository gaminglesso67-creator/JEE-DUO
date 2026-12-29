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
  if (!user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  const { attemptId } = await context.params;

  const deleted = await withServiceTransaction(async (tx) => {
    const res = await tx.query<{ id: string }>(
      `DELETE FROM public.attempts WHERE id = $1 RETURNING id`,
      [attemptId]
    );
    return res.rows[0] ?? null;
  });

  if (!deleted) {
    return NextResponse.json({ error: "Attempt record not found." }, { status: 404 });
  }

  invalidateAnalyticsCache();
  return NextResponse.json({ deleted: true, attemptId: deleted.id });
}
