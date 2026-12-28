import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { parseAnswerKeyInput } from "@/lib/services/admin-service";
import type { QuestionType } from "@/lib/types";

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user || !user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  const body = (await request.json().catch(() => null)) as {
    format?: "csv" | "json" | "text";
    rawContent?: string;
    expectedQuestions?: Array<{
      question_number: number;
      question_type: QuestionType;
    }>;
  } | null;

  if (!body || typeof body.rawContent !== "string") {
    return NextResponse.json(
      { error: "Provide rawContent to parse." },
      { status: 400 }
    );
  }

  const parsed = parseAnswerKeyInput({
    format: body.format ?? "text",
    rawContent: body.rawContent,
    expectedQuestions: body.expectedQuestions,
  });

  return NextResponse.json(parsed);
}
