import type { SubjectCode, TestCategory } from "@/lib/types";

export const DEFAULT_CANDIDATE_POPULATION = 1_500_000;

export type PercentilePoint = {
  marks: number;
  percentile: number;
};

export type PercentileConfidence = "high" | "medium" | "low" | "unavailable";

export interface StoredPercentileDataset {
  id: string;
  name: string;
  version_number: number;
  dataset_scope: "overall" | "subject";
  subject_code: SubjectCode | null;
  difficulty_tier: "easy" | "moderate" | "difficult" | "historical_year" | "historical_shift" | "illustrative_default" | null;
  exam_year: number | null;
  exam_shift: string | null;
  is_illustrative: boolean;
  is_default: boolean;
  max_marks: number;
  min_marks: number;
  points: PercentilePoint[];
}

export interface StudentPercentileTarget {
  target_percentile: number | null;
  target_air: number | null;
}

export type StudentTargetsMap = Record<string, StudentPercentileTarget>;

/**
 * Illustrative initial calibration dataset for 300-mark full-syllabus JEE Main mocks.
 * Explicitly NOT verified historical NTA data; administrators can replace/version it.
 */
export const DEFAULT_OVERALL_300_REFERENCE: PercentilePoint[] = [
  { marks: -75, percentile: 0.0 },
  { marks: 0, percentile: 8.0 },
  { marks: 20, percentile: 25.0 },
  { marks: 40, percentile: 50.0 },
  { marks: 60, percentile: 68.0 },
  { marks: 80, percentile: 80.0 },
  { marks: 100, percentile: 88.0 },
  { marks: 120, percentile: 92.5 },
  { marks: 140, percentile: 95.5 },
  { marks: 160, percentile: 97.5 },
  { marks: 180, percentile: 98.7 },
  { marks: 200, percentile: 99.3 },
  { marks: 220, percentile: 99.65 },
  { marks: 240, percentile: 99.85 },
  { marks: 260, percentile: 99.95 },
  { marks: 280, percentile: 99.99 },
  { marks: 300, percentile: 100.0 },
];

/**
 * Format numbers using Indian numbering system (e.g. 52,501; 1,50,001; 15,00,000).
 */
export function formatIndianNumber(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("en-IN");
}

/**
 * Display percentile to exactly 3 decimal places while preserving full internal precision.
 */
export function formatPercentile(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  return value.toFixed(3);
}

/**
 * Required disclosure text wherever national percentile & AIR estimates appear.
 */
export function getPercentileDisclosureText(
  totalCandidates: number = DEFAULT_CANDIDATE_POPULATION
): string {
  return `Estimated using the selected marks-to-percentile reference model and an assumed population of ${formatIndianNumber(totalCandidates)} candidates. Actual NTA percentile and AIR may differ.`;
}

/**
 * Validates and sorts a marks-to-percentile reference distribution.
 * Rejects < 2 points, non-finite values, out-of-bounds percentiles, duplicate marks,
 * and non-monotonic percentiles.
 */
export function validateReferenceDistribution(
  reference: PercentilePoint[]
): PercentilePoint[] {
  if (!Array.isArray(reference) || reference.length < 2) {
    throw new Error("Insufficient reference data");
  }

  const points = [...reference].sort((a, b) => a.marks - b.marks);

  for (let i = 0; i < points.length; i++) {
    const point = points[i];

    if (
      !Number.isFinite(point.marks) ||
      !Number.isFinite(point.percentile) ||
      point.percentile < 0 ||
      point.percentile > 100
    ) {
      throw new Error("Invalid reference point");
    }

    if (
      i > 0 &&
      (point.marks <= points[i - 1].marks ||
        point.percentile < points[i - 1].percentile)
    ) {
      throw new Error("Invalid reference distribution");
    }
  }

  return points;
}

/**
 * Piecewise linear interpolation for estimated percentile.
 * P = P1 + [(S - S1) / (S2 - S1)] * (P2 - P1)
 */
export function estimatePercentile(
  score: number,
  reference: PercentilePoint[]
): number {
  if (!Number.isFinite(score)) {
    throw new Error("Invalid score");
  }

  const points = validateReferenceDistribution(reference);

  if (score < points[0].marks || score > points[points.length - 1].marks) {
    throw new Error("Score outside reference range");
  }

  for (let i = 0; i < points.length - 1; i++) {
    const lower = points[i];
    const upper = points[i + 1];

    if (score >= lower.marks && score <= upper.marks) {
      const ratio = (score - lower.marks) / (upper.marks - lower.marks);
      const percentile =
        lower.percentile + ratio * (upper.percentile - lower.percentile);

      return Math.max(0, Math.min(100, percentile));
    }
  }

  return points[points.length - 1].percentile;
}

/**
 * Approximate All India Rank conversion from estimated overall percentile.
 * Estimated AIR = floor[((100 - P) / 100) * N] + 1, clamped to [1, N].
 */
export function estimateAIR(
  percentile: number,
  totalCandidates: number = DEFAULT_CANDIDATE_POPULATION
): number {
  if (
    !Number.isFinite(percentile) ||
    percentile < 0 ||
    percentile > 100 ||
    !Number.isSafeInteger(totalCandidates) ||
    totalCandidates < 1
  ) {
    throw new Error("Invalid rank calculation inputs");
  }

  const candidatesAbove = ((100 - percentile) / 100) * totalCandidates;
  const rank = Math.floor(candidatesAbove + 1e-8) + 1;

  return Math.max(1, Math.min(totalCandidates, rank));
}

/**
 * Inverse piecewise linear interpolation: computes the raw marks required
 * to reach a target percentile under the selected reference distribution.
 */
export function estimateMarksForTargetPercentile(
  targetPercentile: number,
  reference: PercentilePoint[]
): number | null {
  if (!Number.isFinite(targetPercentile) || targetPercentile < 0 || targetPercentile > 100) {
    return null;
  }

  const points = validateReferenceDistribution(reference);
  if (targetPercentile <= points[0].percentile) return points[0].marks;
  if (targetPercentile >= points[points.length - 1].percentile) {
    return points[points.length - 1].marks;
  }

  for (let i = 0; i < points.length - 1; i++) {
    const lower = points[i];
    const upper = points[i + 1];
    if (
      targetPercentile >= lower.percentile &&
      targetPercentile <= upper.percentile
    ) {
      const span = upper.percentile - lower.percentile;
      if (span <= 0) return lower.marks;
      const ratio = (targetPercentile - lower.percentile) / span;
      return Math.round((lower.marks + ratio * (upper.marks - lower.marks)) * 10) / 10;
    }
  }

  return points[points.length - 1].marks;
}

/**
 * Computes uncertainty range ONLY when >= 2 credible non-illustrative historical
 * datasets are provided. Never invents ranges when supporting datasets are absent.
 */
export function computeHistoricalUncertaintyRange(
  score: number,
  historicalDatasets: StoredPercentileDataset[],
  totalCandidates: number = DEFAULT_CANDIDATE_POPULATION
): {
  lowerPercentile: number;
  upperPercentile: number;
  lowerAir: number;
  upperAir: number;
} | null {
  const credible = historicalDatasets.filter(
    (d) => !d.is_illustrative && d.dataset_scope === "overall" && d.points.length >= 2
  );
  if (credible.length < 2) {
    return null;
  }

  const estimates: number[] = [];
  for (const ds of credible) {
    try {
      estimates.push(estimatePercentile(score, ds.points));
    } catch {
      // Skip datasets whose score range doesn't cover this score
    }
  }

  if (estimates.length < 2) {
    return null;
  }

  const lowerPercentile = Math.min(...estimates);
  const upperPercentile = Math.max(...estimates);
  // Higher percentile => better (numerically smaller) AIR
  const lowerAir = estimateAIR(upperPercentile, totalCandidates);
  const upperAir = estimateAIR(lowerPercentile, totalCandidates);

  return {
    lowerPercentile,
    upperPercentile,
    lowerAir,
    upperAir,
  };
}

export interface EvaluatedAttemptPercentile {
  eligibleForNationalPercentile: boolean;
  estimatedPercentile: number | null;
  estimatedAir: number | null;
  estimatedPercentileLower: number | null;
  estimatedPercentileUpper: number | null;
  estimatedAirLower: number | null;
  estimatedAirUpper: number | null;
  subjectPercentiles: Partial<Record<SubjectCode, number | null>>;
  datasetId: string | null;
  datasetName: string | null;
  datasetVersion: number | null;
  assumedCandidatePopulation: number;
  confidence: PercentileConfidence;
  isPracticeEstimate: boolean;
}

/**
 * Authoritative server-side percentile & AIR evaluator for a finalized attempt.
 *
 * Rules enforced:
 * - Full-syllabus mocks (300 marks): overall percentile + AIR + independent subject percentiles.
 * - Subject-wise tests: NO national overall percentile/AIR; subject percentile only if independent dataset exists.
 * - Chapter-wise tests: NO national percentile/AIR extrapolation.
 * - Reattempts: explicitly marked as practice estimates (`isPracticeEstimate = true`).
 * - Missing subject reference dataset: returns `null` ("Insufficient reference data"), never fabricated.
 */
export function evaluateAttemptPercentileEstimates(params: {
  testCategory: TestCategory;
  maximumMarks: number;
  totalScore: number;
  subjectScores: Partial<Record<SubjectCode, number>>;
  isReattempt: boolean;
  overallDataset: StoredPercentileDataset | null;
  subjectDatasets: Partial<Record<SubjectCode, StoredPercentileDataset | null>>;
  historicalOverallDatasets?: StoredPercentileDataset[];
  totalCandidates?: number;
}): EvaluatedAttemptPercentile {
  const population = params.totalCandidates ?? DEFAULT_CANDIDATE_POPULATION;

  // Chapter-wise tests are never extrapolated to national percentiles or AIR
  if (params.testCategory === "chapter_test") {
    return {
      eligibleForNationalPercentile: false,
      estimatedPercentile: null,
      estimatedAir: null,
      estimatedPercentileLower: null,
      estimatedPercentileUpper: null,
      estimatedAirLower: null,
      estimatedAirUpper: null,
      subjectPercentiles: {},
      datasetId: null,
      datasetName: null,
      datasetVersion: null,
      assumedCandidatePopulation: population,
      confidence: "unavailable",
      isPracticeEstimate: params.isReattempt,
    };
  }

  // Evaluate independent subject percentiles (never multiplying subject marks by 3!)
  const subjectPercentiles: Partial<Record<SubjectCode, number | null>> = {};
  const subjects: SubjectCode[] = ["physics", "chemistry", "mathematics"];
  for (const subj of subjects) {
    const score = params.subjectScores[subj];
    const ds = params.subjectDatasets[subj];
    if (typeof score === "number" && Number.isFinite(score) && ds && ds.points.length >= 2) {
      try {
        subjectPercentiles[subj] = estimatePercentile(score, ds.points);
      } catch {
        subjectPercentiles[subj] = null;
      }
    } else if (typeof score === "number") {
      subjectPercentiles[subj] = null;
    }
  }

  // Subject-wise tests: do not calculate national overall percentile or AIR
  if (params.testCategory === "subject_test") {
    const anySubjectComputed = Object.values(subjectPercentiles).some(
      (v) => typeof v === "number"
    );
    return {
      eligibleForNationalPercentile: false,
      estimatedPercentile: null,
      estimatedAir: null,
      estimatedPercentileLower: null,
      estimatedPercentileUpper: null,
      estimatedAirLower: null,
      estimatedAirUpper: null,
      subjectPercentiles,
      datasetId: null,
      datasetName: null,
      datasetVersion: null,
      assumedCandidatePopulation: population,
      confidence: anySubjectComputed ? "medium" : "unavailable",
      isPracticeEstimate: params.isReattempt,
    };
  }

  // Full-syllabus mock: calculate overall percentile directly from total score
  const ds = params.overallDataset;
  if (!ds || ds.points.length < 2) {
    return {
      eligibleForNationalPercentile: true,
      estimatedPercentile: null,
      estimatedAir: null,
      estimatedPercentileLower: null,
      estimatedPercentileUpper: null,
      estimatedAirLower: null,
      estimatedAirUpper: null,
      subjectPercentiles,
      datasetId: null,
      datasetName: null,
      datasetVersion: null,
      assumedCandidatePopulation: population,
      confidence: "unavailable",
      isPracticeEstimate: params.isReattempt,
    };
  }

  let estimatedPercentile: number | null = null;
  let estimatedAir: number | null = null;
  try {
    estimatedPercentile = estimatePercentile(params.totalScore, ds.points);
    estimatedAir = estimateAIR(estimatedPercentile, population);
  } catch {
    estimatedPercentile = null;
    estimatedAir = null;
  }

  const uncertainty =
    estimatedPercentile !== null && params.historicalOverallDatasets
      ? computeHistoricalUncertaintyRange(
          params.totalScore,
          params.historicalOverallDatasets,
          population
        )
      : null;

  let confidence: PercentileConfidence = "low";
  if (estimatedPercentile === null) {
    confidence = "unavailable";
  } else if (
    !ds.is_illustrative &&
    (ds.difficulty_tier === "historical_shift" ||
      ds.difficulty_tier === "historical_year")
  ) {
    confidence = "high";
  } else if (!ds.is_illustrative) {
    confidence = "medium";
  }

  return {
    eligibleForNationalPercentile: true,
    estimatedPercentile,
    estimatedAir,
    estimatedPercentileLower: uncertainty?.lowerPercentile ?? null,
    estimatedPercentileUpper: uncertainty?.upperPercentile ?? null,
    estimatedAirLower: uncertainty?.lowerAir ?? null,
    estimatedAirUpper: uncertainty?.upperAir ?? null,
    subjectPercentiles,
    datasetId: ds.id,
    datasetName: ds.name,
    datasetVersion: ds.version_number,
    assumedCandidatePopulation: population,
    confidence,
    isPracticeEstimate: params.isReattempt,
  };
}
