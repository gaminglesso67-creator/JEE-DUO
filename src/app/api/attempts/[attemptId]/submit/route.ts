import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { finalizeAndScoreAttempt } from "@/lib/services/exam-service";

export async function POST(
  _request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const { attemptId } = await context.params;
    const outcome = await finalizeAndScoreAttempt({
      attemptId,
      actorUserId: user.id,
      trigger: "manual_submit",
    });
    return NextResponse.json(outcome);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Submission failed.";
    const status = msg.startsWith("FORBIDDEN:")
      ? 403
      : msg.startsWith("NOT_FOUND:")
      ? 404
      : 400;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}
