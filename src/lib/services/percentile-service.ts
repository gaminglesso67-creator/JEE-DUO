import {
  withRlsTransaction,
  withServiceTransaction,
  type SqlClient,
} from "@/lib/db/postgres";
import {
  DEFAULT_CANDIDATE_POPULATION,
  evaluateAttemptPercentileEstimates,
  validateReferenceDistribution,
  type EvaluatedAttemptPercentile,
  type PercentilePoint,
  type StoredPercentileDataset,
  type StudentTargetsMap,
} from "@/lib/engine/percentile";
import type { SubjectCode, TestCategory } from "@/lib/types";

interface DatasetRow {
  id: string;
  name: string;
  source_label: string;
  version_number: number;
  dataset_scope: "overall" | "subject";
  subject_code: SubjectCode | null;
  difficulty_tier:
    | "easy"
    | "moderate"
    | "difficult"
    | "historical_year"
    | "historical_shift"
    | "illustrative_default"
    | null;
  exam_year: number | null;
  exam_shift: string | null;
  is_illustrative: boolean;
  is_default: boolean;
  is_active: boolean;
  max_marks: string | number;
  min_marks: string | number;
  data_points: unknown;
  notes: string | null;
  created_at: string;
}

// Lightweight in-memory cache for versioned reference datasets (invalidated on admin writes)
let datasetCache: {
  loadedAt: number;
  datasets: StoredPercentileDataset[];
  population: number;
  studentTargets: StudentTargetsMap;
} | null = null;

const CACHE_TTL_MS = 30_000;

export function invalidatePercentileDatasetCache(): void {
  datasetCache = null;
}

function normalizePoints(raw: unknown): PercentilePoint[] {
  if (!Array.isArray(raw)) return [];
  const parsed: PercentilePoint[] = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const m = Number((item as Record<string, unknown>).marks);
      const p = Number((item as Record<string, unknown>).percentile);
      if (Number.isFinite(m) && Number.isFinite(p)) {
        parsed.push({ marks: m, percentile: p });
      }
    }
  }
  return parsed.sort((a, b) => a.marks - b.marks);
}

function mapRowToDataset(row: DatasetRow): StoredPercentileDataset {
  return {
    id: row.id,
    name: row.name,
    version_number: Number(row.version_number ?? 1),
    dataset_scope: row.dataset_scope ?? "overall",
    subject_code: row.subject_code ?? null,
    difficulty_tier: row.difficulty_tier ?? null,
    exam_year: row.exam_year ?? null,
    exam_shift: row.exam_shift ?? null,
    is_illustrative: Boolean(row.is_illustrative),
    is_default: Boolean(row.is_default),
    max_marks: Number(row.max_marks ?? 300),
    min_marks: Number(row.min_marks ?? -75),
    points: normalizePoints(row.data_points),
  };
}

export async function loadActivePercentileContext(tx?: SqlClient): Promise<{
  datasets: StoredPercentileDataset[];
  population: number;
  studentTargets: StudentTargetsMap;
}> {
  if (!tx && datasetCache && Date.now() - datasetCache.loadedAt < CACHE_TTL_MS) {
    return {
      datasets: datasetCache.datasets,
      population: datasetCache.population,
      studentTargets: datasetCache.studentTargets,
    };
  }

  const run = async (client: SqlClient) => {
    const [dsRes, setRes] = await Promise.all([
      client.query<DatasetRow>(
        `SELECT * FROM public.percentile_reference_datasets
         WHERE is_active = true
         ORDER BY is_default DESC, version_number DESC, created_at DESC`
      ),
      client.query<{
        assumed_candidate_population: number | null;
        student_targets: StudentTargetsMap | null;
      }>(
        `SELECT assumed_candidate_population, student_targets
         FROM public.platform_settings
         WHERE id = 1`
      ),
    ]);

    const datasets = dsRes.rows.map(mapRowToDataset);
    const population =
      Number(setRes.rows[0]?.assumed_candidate_population) ||
      DEFAULT_CANDIDATE_POPULATION;
    const studentTargets = (setRes.rows[0]?.student_targets ?? {}) as StudentTargetsMap;

    return { datasets, population, studentTargets };
  };

  const result = tx ? await run(tx) : await withServiceTransaction(run);
  if (!tx) {
    datasetCache = {
      loadedAt: Date.now(),
      ...result,
    };
  }
  return result;
}

/**
 * Computes authoritative percentile & AIR snapshot for an attempt inside a DB transaction.
 */
export async function computeAttemptPercentileSnapshot(
  tx: SqlClient,
  params: {
    testId: string;
    testCategory: TestCategory;
    maximumMarks: number;
    totalScore: number;
    subjectScores: Partial<Record<SubjectCode, number>>;
    isReattempt: boolean;
    overrideDatasetId?: string | null;
  }
): Promise<EvaluatedAttemptPercentile> {
  const { datasets, population } = await loadActivePercentileContext(tx);

  let assignedDatasetId = params.overrideDatasetId ?? null;
  if (!assignedDatasetId) {
    const tRes = await tx.query<{ percentile_dataset_id: string | null }>(
      `SELECT percentile_dataset_id FROM public.tests WHERE id = $1`,
      [params.testId]
    );
    assignedDatasetId = tRes.rows[0]?.percentile_dataset_id ?? null;
  }

  const overallDatasets = datasets.filter((d) => d.dataset_scope === "overall");
  const selectedOverall =
    (assignedDatasetId
      ? overallDatasets.find((d) => d.id === assignedDatasetId)
      : null) ??
    overallDatasets.find((d) => d.is_default) ??
    overallDatasets[0] ??
    null;

  const subjectDatasets: Partial<Record<SubjectCode, StoredPercentileDataset | null>> = {
    physics:
      datasets.find(
        (d) => d.dataset_scope === "subject" && d.subject_code === "physics"
      ) ?? null,
    chemistry:
      datasets.find(
        (d) => d.dataset_scope === "subject" && d.subject_code === "chemistry"
      ) ?? null,
    mathematics:
      datasets.find(
        (d) => d.dataset_scope === "subject" && d.subject_code === "mathematics"
      ) ?? null,
  };

  const historicalOverall = overallDatasets.filter((d) => !d.is_illustrative);

  return evaluateAttemptPercentileEstimates({
    testCategory: params.testCategory,
    maximumMarks: params.maximumMarks,
    totalScore: params.totalScore,
    subjectScores: params.subjectScores,
    isReattempt: params.isReattempt,
    overallDataset: selectedOverall,
    subjectDatasets,
    historicalOverallDatasets: historicalOverall,
    totalCandidates: population,
  });
}

/**
 * Admin: create a new versioned percentile reference dataset.
 * Never mutates historical attempt results silently.
 */
export async function createPercentileDataset(params: {
  adminUserId: string;
  name: string;
  sourceLabel: string;
  datasetScope: "overall" | "subject";
  subjectCode?: SubjectCode | null;
  difficultyTier?:
    | "easy"
    | "moderate"
    | "difficult"
    | "historical_year"
    | "historical_shift"
    | "illustrative_default"
    | null;
  examYear?: number | null;
  examShift?: string | null;
  isIllustrative?: boolean;
  isDefault?: boolean;
  notes?: string | null;
  points: PercentilePoint[];
}) {
  const validated = validateReferenceDistribution(params.points);
  const minMarks = validated[0].marks;
  const maxMarks = validated[validated.length - 1].marks;

  const created = await withRlsTransaction(params.adminUserId, async (tx) => {
    // Compute next version number for datasets sharing the same name/scope
    const verRes = await tx.query<{ max_ver: number }>(
      `SELECT COALESCE(MAX(version_number), 0)::int AS max_ver
       FROM public.percentile_reference_datasets
       WHERE name = $1`,
      [params.name.trim()]
    );
    const nextVersion = (verRes.rows[0]?.max_ver ?? 0) + 1;

    if (params.isDefault && params.datasetScope === "overall") {
      await tx.query(
        `UPDATE public.percentile_reference_datasets
         SET is_default = false
         WHERE dataset_scope = 'overall' AND is_default = true`
      );
    }

    const ins = await tx.query<DatasetRow>(
      `INSERT INTO public.percentile_reference_datasets (
         name, source_label, exam_year, exam_shift, notes,
         data_points, is_active, version_number, dataset_scope,
         subject_code, difficulty_tier, is_illustrative, is_default,
         max_marks, min_marks, created_by
       ) VALUES (
         $1, $2, $3, $4, $5,
         $6::jsonb, true, $7, $8,
         $9, $10, $11, $12,
         $13, $14, $15
       )
       RETURNING *`,
      [
        params.name.trim(),
        params.sourceLabel.trim() || "Administrator Reference Dataset",
        params.examYear ?? null,
        params.examShift?.trim() || null,
        params.notes?.trim() || null,
        JSON.stringify(validated),
        nextVersion,
        params.datasetScope,
        params.datasetScope === "subject" ? params.subjectCode ?? null : null,
        params.difficultyTier ?? null,
        Boolean(params.isIllustrative),
        Boolean(params.isDefault && params.datasetScope === "overall"),
        maxMarks,
        minMarks,
        params.adminUserId,
      ]
    );

    return mapRowToDataset(ins.rows[0]);
  });

  invalidatePercentileDatasetCache();
  return created;
}

/**
 * Admin: update assumed candidate population and/or individual student targets.
 */
export async function updatePercentilePlatformConfig(params: {
  adminUserId: string;
  assumedCandidatePopulation?: number;
  studentTargets?: StudentTargetsMap;
}) {
  await withRlsTransaction(params.adminUserId, async (tx) => {
    if (params.assumedCandidatePopulation !== undefined) {
      if (
        !Number.isSafeInteger(params.assumedCandidatePopulation) ||
        params.assumedCandidatePopulation < 1
      ) {
        throw new Error("Assumed candidate population must be a positive integer.");
      }
      await tx.query(
        `UPDATE public.platform_settings
         SET assumed_candidate_population = $1,
             updated_at = now(),
             updated_by = $2
         WHERE id = 1`,
        [params.assumedCandidatePopulation, params.adminUserId]
      );
    }

    if (params.studentTargets !== undefined) {
      await tx.query(
        `UPDATE public.platform_settings
         SET student_targets = $1::jsonb,
             updated_at = now(),
             updated_by = $2
         WHERE id = 1`,
        [JSON.stringify(params.studentTargets), params.adminUserId]
      );
    }
  });

  invalidatePercentileDatasetCache();
}

/**
 * Admin: explicit, auditable recalculation of stored percentile & AIR estimates.
 */
export async function recalculateStoredPercentiles(params: {
  adminUserId: string;
  datasetId?: string | null;
  testId?: string | null;
  reason: string;
}): Promise<{ affectedCount: number; logId: string }> {
  const result = await withServiceTransaction(async (tx) => {
    const { datasets, population } = await loadActivePercentileContext(tx);
    const selectedDs = params.datasetId
      ? datasets.find((d) => d.id === params.datasetId) ?? null
      : null;

    const filterSql = params.testId ? `AND t.id = $1` : "";
    const filterArgs = params.testId ? [params.testId] : [];

    const rowsRes = await tx.query<{
      result_id: string;
      attempt_id: string;
      test_id: string;
      category: TestCategory;
      maximum_marks: string | number;
      total_score: string | number;
      attempt_type: string;
      attempt_number: number;
    }>(
      `SELECT r.id AS result_id,
              a.id AS attempt_id,
              t.id AS test_id,
              t.category,
              r.maximum_marks,
              r.total_score,
              a.attempt_type,
              a.attempt_number
       FROM public.results r
       JOIN public.attempts a ON a.id = r.attempt_id
       JOIN public.test_versions tv ON tv.id = a.test_version_id
       JOIN public.tests t ON t.id = tv.test_id
       WHERE 1=1 ${filterSql}`,
      filterArgs
    );

    let affectedCount = 0;

    for (const row of rowsRes.rows) {
      const subjRes = await tx.query<{ code: SubjectCode; score: string | number }>(
        `SELECT s.code, COALESCE(SUM(qr.marks_awarded), 0) AS score
         FROM public.question_results qr
         JOIN public.questions q ON q.id = qr.question_id
         JOIN public.subjects s ON s.id = q.subject_id
         WHERE qr.result_id = $1
         GROUP BY s.code`,
        [row.result_id]
      );
      const subjectScores: Partial<Record<SubjectCode, number>> = {};
      for (const sr of subjRes.rows) {
        subjectScores[sr.code] = Number(sr.score);
      }

      const snap = await computeAttemptPercentileSnapshot(tx, {
        testId: row.test_id,
        testCategory: row.category,
        maximumMarks: Number(row.maximum_marks),
        totalScore: Number(row.total_score),
        subjectScores,
        isReattempt: row.attempt_type !== "initial" || Number(row.attempt_number) > 1,
        overrideDatasetId: params.datasetId ?? undefined,
      });

      await tx.query(
        `UPDATE public.results
         SET estimated_percentile = $1,
             estimated_air = $2,
             estimated_percentile_lower = $3,
             estimated_percentile_upper = $4,
             estimated_air_lower = $5,
             estimated_air_upper = $6,
             subject_percentiles = $7::jsonb,
             percentile_dataset_id = $8,
             percentile_dataset_name = $9,
             percentile_dataset_version = $10,
             assumed_candidate_population = $11,
             percentile_confidence = $12,
             is_practice_estimate = $13
         WHERE id = $14`,
        [
          snap.estimatedPercentile,
          snap.estimatedAir,
          snap.estimatedPercentileLower,
          snap.estimatedPercentileUpper,
          snap.estimatedAirLower,
          snap.estimatedAirUpper,
          JSON.stringify(snap.subjectPercentiles),
          snap.datasetId,
          snap.datasetName,
          snap.datasetVersion,
          snap.assumedCandidatePopulation,
          snap.confidence,
          snap.isPracticeEstimate,
          row.result_id,
        ]
      );
      affectedCount += 1;
    }

    const logIns = await tx.query<{ id: string }>(
      `INSERT INTO public.percentile_recalculation_logs (
         triggered_by, dataset_id, dataset_version,
         assumed_candidate_population, affected_attempts_count, reason
       ) VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [
        params.adminUserId,
        selectedDs?.id ?? null,
        selectedDs?.version_number ?? null,
        population,
        affectedCount,
        params.reason.trim() || "Administrator percentile recalculation",
      ]
    );

    return {
      affectedCount,
      logId: logIns.rows[0].id,
    };
  });

  invalidatePercentileDatasetCache();
  return result;
}
