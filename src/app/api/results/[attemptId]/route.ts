import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { getAttemptResultReport } from "@/lib/services/exam-service";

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
    const report = await getAttemptResultReport({
      viewerUserId: user.id,
      attemptId,
    });
    if (report.locked) {
      return NextResponse.json(report, { status: 202 });
    }
    return NextResponse.json(report);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Result inaccessible.";
    const status = msg.startsWith("NOT_FOUND:") ? 404 : 403;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}
