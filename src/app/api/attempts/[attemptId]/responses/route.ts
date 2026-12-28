import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { saveResponsesBatch } from "@/lib/services/exam-service";
import { BatchSyncResponsesSchema, SaveResponseSchema } from "@/lib/types";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  try {
    const { attemptId } = await context.params;
    const body = await request.json();

    // Accept either a single response payload or a batch array
    const batchParsed = BatchSyncResponsesSchema.safeParse(body);
    let responses;
    let currentQuestionId: string | undefined;

    if (batchParsed.success) {
      responses = batchParsed.data.responses;
      currentQuestionId = batchParsed.data.current_question_id;
    } else {
      const singleParsed = SaveResponseSchema.safeParse(body);
      if (!singleParsed.success) {
        return NextResponse.json(
          { error: singleParsed.error.issues[0]?.message ?? "Invalid response payload." },
          { status: 400 }
        );
      }
      responses = [singleParsed.data];
      currentQuestionId = singleParsed.data.current_question_id;
    }

    const result = await saveResponsesBatch({
      userId: user.id,
      attemptId,
      currentQuestionId,
      responses,
    });

    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to save response.";
    const status = msg.startsWith("FORBIDDEN:")
      ? 403
      : msg.startsWith("EXPIRED:") || msg.startsWith("LOCKED:")
      ? 409
      : 400;
    return NextResponse.json(
      { error: msg.replace(/^[A-Z_]+:\s*/, "") },
      { status }
    );
  }
}

const BookmarkSchema = z.object({
  question_id: z.string().uuid(),
  is_bookmarked: z.boolean(),
});

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ attemptId: string }> }
) {
  const user = await getAuthenticatedUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorised" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = BookmarkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid bookmark payload." }, { status: 400 });
  }

  const { attemptId } = await context.params;

  try {
    await withRlsTransaction(user.id, async (tx) => {
      const updated = await tx.query<{ id: string }>(
        `UPDATE public.responses
         SET is_bookmarked = $1
         WHERE attempt_id = $2 AND question_id = $3
         RETURNING id`,
        [parsed.data.is_bookmarked, attemptId, parsed.data.question_id]
      );
      if (updated.rows.length === 0 && parsed.data.is_bookmarked) {
        await tx.query(
          `INSERT INTO public.mistake_notes (
             user_id, question_id, attempt_id, source_outcome, mastery_status
           ) VALUES ($1, $2, $3, 'bookmarked', 'needs_revision')
           ON CONFLICT (user_id, question_id) DO NOTHING`,
          [user.id, parsed.data.question_id, attemptId]
        );
      }
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Bookmark failed." },
      { status: 400 }
    );
  }
}
