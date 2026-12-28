import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import {
  createPercentileDataset,
  loadActivePercentileContext,
  recalculateStoredPercentiles,
  updatePercentilePlatformConfig,
} from "@/lib/services/percentile-service";
import {
  estimateAIR,
  estimatePercentile,
  type PercentilePoint,
} from "@/lib/engine/percentile";
import type { SubjectCode } from "@/lib/types";

export async function GET() {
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

  const [ctx, logs] = await Promise.all([
    loadActivePercentileContext(),
    withRlsTransaction(user.id, async (tx) => {
      const res = await tx.query(
        `SELECT l.*, p.display_name AS triggered_by_name
         FROM public.percentile_recalculation_logs l
         LEFT JOIN public.profiles p ON p.id = l.triggered_by
         ORDER BY l.created_at DESC
         LIMIT 20`
      );
      return res.rows;
    }),
  ]);

  return NextResponse.json({
    datasets: ctx.datasets,
    assumed_candidate_population: ctx.population,
    student_targets: ctx.studentTargets,
    recalculation_logs: logs,
  });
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
    const action = String(body.action ?? "");

    if (action === "create_dataset") {
      const points = Array.isArray(body.points)
        ? (body.points as PercentilePoint[])
        : [];
      const created = await createPercentileDataset({
        adminUserId: user.id,
        name: String(body.name ?? ""),
        sourceLabel: String(body.source_label ?? "Administrator Reference Dataset"),
        datasetScope: body.dataset_scope === "subject" ? "subject" : "overall",
        subjectCode:
          body.dataset_scope === "subject"
            ? (body.subject_code as SubjectCode)
            : null,
        difficultyTier: body.difficulty_tier ?? null,
        examYear: body.exam_year ? Number(body.exam_year) : null,
        examShift: body.exam_shift ? String(body.exam_shift) : null,
        isIllustrative: Boolean(body.is_illustrative),
        isDefault: Boolean(body.is_default),
        notes: body.notes ? String(body.notes) : null,
        points,
      });
      return NextResponse.json({ dataset: created }, { status: 201 });
    }

    if (action === "update_config") {
      await updatePercentilePlatformConfig({
        adminUserId: user.id,
        assumedCandidatePopulation:
          body.assumed_candidate_population !== undefined
            ? Number(body.assumed_candidate_population)
            : undefined,
        studentTargets: body.student_targets ?? undefined,
      });
      return NextResponse.json({ updated: true });
    }

    if (action === "recalculate") {
      const res = await recalculateStoredPercentiles({
        adminUserId: user.id,
        datasetId: body.dataset_id ? String(body.dataset_id) : null,
        testId: body.test_id ? String(body.test_id) : null,
        reason: String(body.reason ?? "Administrator manual recalculation"),
      });
      return NextResponse.json(res, { status: 200 });
    }

    if (action === "preview") {
      const score = Number(body.score);
      const population = Number(body.assumed_candidate_population ?? 1500000);
      const points = Array.isArray(body.points)
        ? (body.points as PercentilePoint[])
        : [];
      const percentile = estimatePercentile(score, points);
      const air = estimateAIR(percentile, population);
      return NextResponse.json({
        score,
        estimated_percentile: percentile,
        estimated_air: air,
      });
    }

    return NextResponse.json(
      { error: "Unsupported percentile action." },
      { status: 400 }
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Operation failed." },
      { status: 400 }
    );
  }
}
