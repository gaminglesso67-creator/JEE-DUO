import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import {
  createAndExecuteGenerationJob,
  importGenerationJobToDraftExam,
  type PaperGeneratorConfig,
} from "@/lib/paper-generator/engine";
import { getConfiguredGeminiKeyCount } from "@/lib/paper-generator/ai-keys";

export async function GET(request: NextRequest) {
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

  const jobId = request.nextUrl.searchParams.get("jobId");

  const payload = await withRlsTransaction(user.id, async (tx) => {
    const jobs = await tx.query(
      `SELECT * FROM public.processing_jobs
       WHERE job_type = 'ai_paper_generation'
       ORDER BY created_at DESC
       LIMIT 20`
    );

    const workers = await tx.query(
      `SELECT * FROM public.worker_heartbeats
       WHERE last_seen_at >= now() - interval '2 minutes'`
    );

    let drafts: Array<Record<string, unknown>> = [];
    if (jobId) {
      const dRes = await tx.query(
        `SELECT * FROM public.generated_question_drafts
         WHERE job_id = $1
         ORDER BY question_number ASC`,
        [jobId]
      );
      drafts = dRes.rows;
    }

    return {
      jobs: jobs.rows,
      drafts,
      python_worker_online: workers.rows.length > 0,
      gemini_keys_configured: getConfiguredGeminiKeyCount(),
    };
  });

  return NextResponse.json(payload);
}

export async function POST(request: NextRequest) {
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

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid request payload." }, { status: 400 });
  }

  try {
    const action = String(body.action ?? "generate");

    if (action === "generate") {
      const cfg = body.config as PaperGeneratorConfig;
      if (!cfg || !cfg.title?.trim()) {
        return NextResponse.json(
          { error: "Provide an examination title for generation." },
          { status: 400 }
        );
      }
      const created = await createAndExecuteGenerationJob({
        adminUserId: user.id,
        config: cfg,
      });
      return NextResponse.json(created, { status: 201 });
    }

    if (action === "import_to_jeeduo") {
      const imported = await importGenerationJobToDraftExam({
        adminUserId: user.id,
        jobId: String(body.job_id),
      });
      return NextResponse.json(imported, { status: 201 });
    }

    if (action === "update_draft_question") {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.generated_question_drafts
           SET question_text = COALESCE($1, question_text),
               correct_answer = COALESCE($2, correct_answer),
               solution_text = COALESCE($3, solution_text),
               admin_approved = COALESCE($4, admin_approved),
               verification_status = CASE WHEN $4 = true THEN 'approved' ELSE verification_status END
           WHERE id = $5`,
          [
            body.question_text ?? null,
            body.correct_answer ?? null,
            body.solution_text ?? null,
            body.admin_approved ?? null,
            String(body.draft_id),
          ]
        );
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "delete_draft_question") {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `DELETE FROM public.generated_question_drafts WHERE id = $1`,
          [String(body.draft_id)]
        );
      });
      return NextResponse.json({ ok: true });
    }

    if (action === "cancel_job") {
      await withRlsTransaction(user.id, async (tx) => {
        await tx.query(
          `UPDATE public.processing_jobs SET status = 'cancelled' WHERE id = $1`,
          [String(body.job_id)]
        );
      });
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: "Unsupported action." }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Paper generation failed." },
      { status: 400 }
    );
  }
}
