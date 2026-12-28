import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { createIndependentOrPracticeAttempt } from "@/lib/services/exam-service";

const CreateAttemptSchema = z.object({
  test_id: z.string().uuid().optional(),
  test_version_id: z.string().uuid().optional(),
  presentation_mode: z.enum(["structured", "original_pdf"]).optional(),
  attempt_type: z
    .enum([
      "initial",
      "reattempt_full",
      "reattempt_incorrect",
      "reattempt_unattempted",
      "reattempt_combined",
      "revision_practice",
    ])
    .optional(),
  parent_attempt_id: z.string().uuid().optional(),
  custom_question_ids: z.array(z.string().uuid()).max(200).optional(),
  custom_duration_seconds: z.number().int().min(10).max(21600).optional(),
  acknowledged_instructions: z.boolean().refine((v) => v === true, {
    message: "You must acknowledge examination instructions before starting.",
  }),
});

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const parsed = CreateAttemptSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid attempt request." },
        { status: 400 }
      );
    }

    const created = await createIndependentOrPracticeAttempt({
      userId: user.id,
      testId: parsed.data.test_id,
      testVersionId: parsed.data.test_version_id,
      presentationMode: parsed.data.presentation_mode,
      attemptType: parsed.data.attempt_type,
      parentAttemptId: parsed.data.parent_attempt_id,
      customQuestionIds: parsed.data.custom_question_ids,
      customDurationSeconds: parsed.data.custom_duration_seconds,
    });

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Could not start examination." },
      { status: 400 }
    );
  }
}
