-- JEE DUO — Migration 0008: Estimated JEE Main Percentile & AIR Calculation Engine
-- Non-breaking additive migration preserving all existing attempts, results, and datasets.

-- 1. Create or extend percentile_reference_datasets with versioning, scope, subject, and difficulty metadata
CREATE TABLE IF NOT EXISTS public.percentile_reference_datasets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  source_label text NOT NULL DEFAULT 'Administrator Reference Dataset',
  exam_year int,
  exam_shift text,
  notes text,
  data_points jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  version_number int NOT NULL DEFAULT 1,
  dataset_scope text NOT NULL DEFAULT 'overall'
    CHECK (dataset_scope IN ('overall', 'subject')),
  subject_code text
    CHECK (subject_code IS NULL OR subject_code IN ('physics', 'chemistry', 'mathematics')),
  difficulty_tier text
    CHECK (
      difficulty_tier IS NULL OR difficulty_tier IN (
        'easy',
        'moderate',
        'difficult',
        'historical_year',
        'historical_shift',
        'illustrative_default'
      )
    ),
  is_illustrative boolean NOT NULL DEFAULT false,
  is_default boolean NOT NULL DEFAULT false,
  max_marks numeric(8,2) NOT NULL DEFAULT 300,
  min_marks numeric(8,2) NOT NULL DEFAULT -75,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.percentile_reference_datasets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS percentile_datasets_select_auth ON public.percentile_reference_datasets;
CREATE POLICY percentile_datasets_select_auth
  ON public.percentile_reference_datasets
  FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS percentile_datasets_admin_write ON public.percentile_reference_datasets;
CREATE POLICY percentile_datasets_admin_write
  ON public.percentile_reference_datasets
  FOR ALL
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2. Extend platform_settings with configurable assumed candidate population & individual targets
ALTER TABLE public.platform_settings
  ADD COLUMN IF NOT EXISTS assumed_candidate_population int NOT NULL DEFAULT 1500000
    CHECK (assumed_candidate_population >= 1),
  ADD COLUMN IF NOT EXISTS student_targets jsonb NOT NULL DEFAULT '{}'::jsonb;

-- 3. Associate each examination with an optional calibrated reference dataset
ALTER TABLE public.tests
  ADD COLUMN IF NOT EXISTS percentile_dataset_id uuid
    REFERENCES public.percentile_reference_datasets(id) ON DELETE SET NULL;

-- 4. Store immutable versioned percentile & AIR snapshots directly on results
ALTER TABLE public.results
  ADD COLUMN IF NOT EXISTS estimated_percentile numeric(7,4),
  ADD COLUMN IF NOT EXISTS estimated_air int,
  ADD COLUMN IF NOT EXISTS estimated_percentile_lower numeric(7,4),
  ADD COLUMN IF NOT EXISTS estimated_percentile_upper numeric(7,4),
  ADD COLUMN IF NOT EXISTS estimated_air_lower int,
  ADD COLUMN IF NOT EXISTS estimated_air_upper int,
  ADD COLUMN IF NOT EXISTS subject_percentiles jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS percentile_dataset_id uuid
    REFERENCES public.percentile_reference_datasets(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS percentile_dataset_name text,
  ADD COLUMN IF NOT EXISTS percentile_dataset_version int,
  ADD COLUMN IF NOT EXISTS assumed_candidate_population int NOT NULL DEFAULT 1500000,
  ADD COLUMN IF NOT EXISTS percentile_confidence text NOT NULL DEFAULT 'unavailable'
    CHECK (percentile_confidence IN ('high', 'medium', 'low', 'unavailable')),
  ADD COLUMN IF NOT EXISTS is_practice_estimate boolean NOT NULL DEFAULT false;

-- 5. Auditable recalculation log (historical estimates never change silently)
CREATE TABLE IF NOT EXISTS public.percentile_recalculation_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  triggered_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  dataset_id uuid REFERENCES public.percentile_reference_datasets(id) ON DELETE SET NULL,
  dataset_version int,
  assumed_candidate_population int NOT NULL,
  affected_attempts_count int NOT NULL DEFAULT 0,
  reason text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.percentile_recalculation_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS percentile_recalc_select_auth ON public.percentile_recalculation_logs;
CREATE POLICY percentile_recalc_select_auth
  ON public.percentile_recalculation_logs
  FOR SELECT
  USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS percentile_recalc_insert_admin ON public.percentile_recalculation_logs;
CREATE POLICY percentile_recalc_insert_admin
  ON public.percentile_recalculation_logs
  FOR INSERT
  WITH CHECK (public.is_admin());

-- 6. Performance indexes for percentile queries
CREATE INDEX IF NOT EXISTS idx_percentile_datasets_scope_active
  ON public.percentile_reference_datasets (dataset_scope, subject_code, is_default)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_results_percentile
  ON public.results (estimated_percentile DESC NULLS LAST, estimated_air ASC NULLS LAST);

-- 7. Seed the default illustrative 300-mark calibration dataset (idempotent)
INSERT INTO public.percentile_reference_datasets (
  id,
  name,
  source_label,
  exam_year,
  exam_shift,
  notes,
  data_points,
  is_active,
  version_number,
  dataset_scope,
  subject_code,
  difficulty_tier,
  is_illustrative,
  is_default,
  max_marks,
  min_marks
)
VALUES (
  '00000000-0000-4000-8000-000000000300',
  'Default Illustrative 300-Mark Model (v1)',
  'Illustrative Calibration Model (Not Official NTA Data)',
  NULL,
  NULL,
  'Initial illustrative marks-to-percentile calibration curve for 300-mark JEE Main mocks. Replace with verified historical shift data in Admin > Percentile Engine.',
  '[
    {"marks": -75, "percentile": 0.000},
    {"marks": 0, "percentile": 8.000},
    {"marks": 20, "percentile": 25.000},
    {"marks": 40, "percentile": 50.000},
    {"marks": 60, "percentile": 68.000},
    {"marks": 80, "percentile": 80.000},
    {"marks": 100, "percentile": 88.000},
    {"marks": 120, "percentile": 92.500},
    {"marks": 140, "percentile": 95.500},
    {"marks": 160, "percentile": 97.500},
    {"marks": 180, "percentile": 98.700},
    {"marks": 200, "percentile": 99.300},
    {"marks": 220, "percentile": 99.650},
    {"marks": 240, "percentile": 99.850},
    {"marks": 260, "percentile": 99.950},
    {"marks": 280, "percentile": 99.990},
    {"marks": 300, "percentile": 100.000}
  ]'::jsonb,
  true,
  1,
  'overall',
  NULL,
  'illustrative_default',
  true,
  true,
  300,
  -75
)
ON CONFLICT (id) DO NOTHING;
