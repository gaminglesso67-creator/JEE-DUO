import { describe, expect, it } from "vitest";
import {
  DEFAULT_CANDIDATE_POPULATION,
  DEFAULT_OVERALL_300_REFERENCE,
  estimateAIR,
  estimateMarksForTargetPercentile,
  estimatePercentile,
  evaluateAttemptPercentileEstimates,
  formatIndianNumber,
  formatPercentile,
  type StoredPercentileDataset,
} from "@/lib/engine/percentile";

describe("JEE DUO — Estimated JEE Main Percentile & AIR Calculation Engine", () => {
  it("interpolates 150/300 to exactly 96.500 percentile using the default illustrative dataset", () => {
    const p = estimatePercentile(150, DEFAULT_OVERALL_300_REFERENCE);
    expect(p).toBeCloseTo(96.5, 6);
    expect(formatPercentile(p)).toBe("96.500");
  });

  it("converts reference percentiles to exact AIR values for N = 15,00,000", () => {
    expect(estimateAIR(96.5, DEFAULT_CANDIDATE_POPULATION)).toBe(52501);
    expect(estimateAIR(99.0, DEFAULT_CANDIDATE_POPULATION)).toBe(15001);
    expect(estimateAIR(90.0, DEFAULT_CANDIDATE_POPULATION)).toBe(150001);
    expect(estimateAIR(100.0, DEFAULT_CANDIDATE_POPULATION)).toBe(1);
    expect(estimateAIR(0.0, DEFAULT_CANDIDATE_POPULATION)).toBe(1500000);
  });

  it("formats AIR and candidate population in Indian number format", () => {
    expect(formatIndianNumber(52501)).toBe("52,501");
    expect(formatIndianNumber(150001)).toBe("1,50,001");
    expect(formatIndianNumber(1500000)).toBe("15,00,000");
  });

  it("handles negative examination scores accurately without clamping prematurely", () => {
    expect(estimatePercentile(-75, DEFAULT_OVERALL_300_REFERENCE)).toBe(0);
    // Midpoint between (-75, 0.0) and (0, 8.0) is (-37.5, 4.0)
    expect(estimatePercentile(-37.5, DEFAULT_OVERALL_300_REFERENCE)).toBeCloseTo(4.0, 6);
  });

  it("rejects duplicate reference marks, non-monotonic distributions, and invalid inputs", () => {
    expect(() =>
      estimatePercentile(100, [
        { marks: 100, percentile: 80 },
        { marks: 100, percentile: 90 },
      ])
    ).toThrow(/Invalid reference distribution/);

    expect(() =>
      estimatePercentile(100, [
        { marks: 0, percentile: 50 },
        { marks: 100, percentile: 40 },
      ])
    ).toThrow(/Invalid reference distribution/);

    expect(() =>
      estimatePercentile(Number.NaN, DEFAULT_OVERALL_300_REFERENCE)
    ).toThrow(/Invalid score/);

    expect(() =>
      estimatePercentile(350, DEFAULT_OVERALL_300_REFERENCE)
    ).toThrow(/Score outside reference range/);

    expect(() =>
      estimatePercentile(-100, DEFAULT_OVERALL_300_REFERENCE)
    ).toThrow(/Score outside reference range/);
  });

  it("never fabricates subject percentiles when subject-specific datasets are missing and never extrapolates chapter tests", () => {
    const overallDs: StoredPercentileDataset = {
      id: "ds-1",
      name: "Default Illustrative 300-Mark Model",
      version_number: 1,
      dataset_scope: "overall",
      subject_code: null,
      difficulty_tier: "illustrative_default",
      exam_year: null,
      exam_shift: null,
      is_illustrative: true,
      is_default: true,
      max_marks: 300,
      min_marks: -75,
      points: DEFAULT_OVERALL_300_REFERENCE,
    };

    const fullMockEval = evaluateAttemptPercentileEstimates({
      testCategory: "full_mock",
      maximumMarks: 300,
      totalScore: 150,
      subjectScores: { physics: 50, chemistry: 50, mathematics: 50 },
      isReattempt: true,
      overallDataset: overallDs,
      subjectDatasets: {},
      totalCandidates: DEFAULT_CANDIDATE_POPULATION,
    });

    expect(fullMockEval.estimatedPercentile).toBeCloseTo(96.5, 6);
    expect(fullMockEval.estimatedAir).toBe(52501);
    expect(fullMockEval.isPracticeEstimate).toBe(true);
    expect(fullMockEval.confidence).toBe("low");
    expect(fullMockEval.subjectPercentiles.physics).toBeNull();
    expect(fullMockEval.subjectPercentiles.chemistry).toBeNull();
    expect(fullMockEval.subjectPercentiles.mathematics).toBeNull();

    const chapterEval = evaluateAttemptPercentileEstimates({
      testCategory: "chapter_test",
      maximumMarks: 40,
      totalScore: 32,
      subjectScores: { physics: 32 },
      isReattempt: false,
      overallDataset: overallDs,
      subjectDatasets: {},
    });

    expect(chapterEval.eligibleForNationalPercentile).toBe(false);
    expect(chapterEval.estimatedPercentile).toBeNull();
    expect(chapterEval.estimatedAir).toBeNull();
  });

  it("inverts the reference curve to compute marks required for a target percentile", () => {
    const marksFor965 = estimateMarksForTargetPercentile(
      96.5,
      DEFAULT_OVERALL_300_REFERENCE
    );
    expect(marksFor965).toBe(150);
  });
});
