import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { getActiveExamSession } from "@/lib/services/exam-service";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const { attemptId } = await context.params;
    const session = await getActiveExamSession({
      userId: user.id,
      attemptId,
    });
    return NextResponse.json(session);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to load attempt.";
    const status = msg.startsWith("NOT_FOUND:") ? 404 : 403;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}
