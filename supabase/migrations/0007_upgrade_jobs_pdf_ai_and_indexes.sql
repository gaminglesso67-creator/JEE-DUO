-- ============================================================================
-- JEE DUO — Migration 0007: Master System Upgrade
-- Non-destructive Performance Indexes, Visual PDF Ingestion, AI Paper Generator
-- Jobs/Drafts/Verification/Exports, Worker Heartbeats & Operational Monitoring
-- ============================================================================

-- 1. Performance Composite Indexes (Section 12)
CREATE INDEX IF NOT EXISTS idx_attempts_user_status_submitted
  ON public.attempts(user_id, status, submitted_at DESC);

CREATE INDEX IF NOT EXISTS idx_attempts_version_type_num
  ON public.attempts(test_version_id, attempt_type, attempt_number);

CREATE INDEX IF NOT EXISTS idx_results_attempt_released
  ON public.results(attempt_id, released_at);

CREATE INDEX IF NOT EXISTS idx_question_results_question_correctness
  ON public.question_results(question_id, correctness);

CREATE INDEX IF NOT EXISTS idx_subject_results_subject_result
  ON public.subject_results(subject_id, result_id);

CREATE INDEX IF NOT EXISTS idx_questions_chapter_verified
  ON public.questions(chapter_id, chapter_tag_verified)
  WHERE chapter_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_responses_attempt_status
  ON public.responses(attempt_id, response_status);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON public.notifications(user_id, created_at DESC);

-- 2. Uploaded Document Metadata & Visual PDF Regions (Part B — Section 19-23)
CREATE TABLE IF NOT EXISTS public.pdf_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_version_id uuid REFERENCES public.test_versions(id) ON DELETE SET NULL,
  original_filename text NOT NULL,
  content_sha256 text NOT NULL,
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes >= 0),
  page_count integer NOT NULL DEFAULT 1 CHECK (page_count >= 1),
  bucket_name text NOT NULL DEFAULT 'exam-papers',
  storage_path text NOT NULL,
  is_scanned boolean NOT NULL DEFAULT false,
  extraction_level text NOT NULL DEFAULT 'level_2_ordinary' CHECK (
    extraction_level IN ('level_1_structured', 'level_2_ordinary', 'level_3_manual', 'level_4_original_pdf')
  ),
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pdf_documents_hash ON public.pdf_documents(content_sha256);

CREATE TABLE IF NOT EXISTS public.pdf_page_regions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pdf_document_id uuid NOT NULL REFERENCES public.pdf_documents(id) ON DELETE CASCADE,
  question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  question_identifier text NOT NULL, -- e.g. Q001 .. Q075
  question_number integer NOT NULL CHECK (question_number >= 1),
  subject_code text NOT NULL DEFAULT 'physics' CHECK (subject_code IN ('physics', 'chemistry', 'mathematics')),
  question_type text NOT NULL DEFAULT 'mcq' CHECK (question_type IN ('mcq', 'numerical')),
  page_number integer NOT NULL CHECK (page_number >= 1),
  region_order integer NOT NULL DEFAULT 1,
  -- Normalized coordinates 0..1: { x, y, width, height }
  bbox jsonb NOT NULL,
  additional_regions jsonb NOT NULL DEFAULT '[]'::jsonb,
  extracted_text text,
  crop_storage_path text,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'uncertain', 'verified')),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pdf_page_regions_doc ON public.pdf_page_regions(pdf_document_id, question_number);

CREATE TABLE IF NOT EXISTS public.question_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid REFERENCES public.questions(id) ON DELETE CASCADE,
  asset_kind text NOT NULL CHECK (asset_kind IN ('crop_preview', 'diagram_svg', 'diagram_png', 'solution_diagram')),
  mime_type text NOT NULL,
  bucket_name text NOT NULL DEFAULT 'question-assets',
  storage_path text NOT NULL,
  width_px integer,
  height_px integer,
  content_sha256 text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_question_assets_question ON public.question_assets(question_id);

-- 3. Persistent Processing & AI Paper Generation Jobs (Part C — Sections 37-39, 43)
CREATE TABLE IF NOT EXISTS public.processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_type text NOT NULL CHECK (
    job_type IN ('pdf_ingestion', 'ai_paper_generation', 'pdf_export', 'package_import')
  ),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'processing', 'awaiting_verification', 'paused', 'completed', 'failed', 'cancelled')
  ),
  current_stage text NOT NULL DEFAULT 'queued',
  generation_mode text CHECK (
    generation_mode IS NULL OR generation_mode IN ('pyq_conversion', 'original', 'hybrid', 'weakness_targeted')
  ),
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  blueprint jsonb,
  completed_batches integer NOT NULL DEFAULT 0,
  total_batches integer NOT NULL DEFAULT 0,
  questions_generated integer NOT NULL DEFAULT 0,
  questions_verified integer NOT NULL DEFAULT 0,
  questions_needing_review integer NOT NULL DEFAULT 0,
  questions_failed integer NOT NULL DEFAULT 0,
  retry_count integer NOT NULL DEFAULT 0,
  error_message text,
  imported_test_id uuid REFERENCES public.tests(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_processing_jobs_owner_status
  ON public.processing_jobs(owner_id, status, created_at DESC);

DROP TRIGGER IF EXISTS trg_processing_jobs_updated_at ON public.processing_jobs;
CREATE TRIGGER trg_processing_jobs_updated_at
BEFORE UPDATE ON public.processing_jobs
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.generated_question_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.processing_jobs(id) ON DELETE CASCADE,
  question_id_code text NOT NULL, -- Q001 .. Q075
  question_number integer NOT NULL CHECK (question_number >= 1),
  subject_code text NOT NULL CHECK (subject_code IN ('physics', 'chemistry', 'mathematics')),
  chapter_name text NOT NULL,
  topic text,
  difficulty text NOT NULL DEFAULT 'moderate' CHECK (difficulty IN ('easy', 'moderate', 'hard')),
  question_type text NOT NULL CHECK (question_type IN ('mcq', 'numerical')),
  section text NOT NULL DEFAULT 'A' CHECK (section IN ('A', 'B')),
  question_text text NOT NULL,
  options_json jsonb, -- { "A": "...", "B": "...", "C": "...", "D": "..." } for MCQ, null for numerical
  correct_answer text NOT NULL,
  accepted_answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  numerical_rule jsonb,
  positive_marks numeric(6,2) NOT NULL DEFAULT 4,
  negative_marks numeric(6,2) NOT NULL DEFAULT -1,
  solution_text text NOT NULL,
  source_type text NOT NULL DEFAULT 'original' CHECK (source_type IN ('pyq', 'original', 'hybrid_adapted')),
  source_metadata jsonb, -- { year, shift, source } preserved strictly for genuine PYQs
  diagram_spec jsonb,
  diagram_svg text,
  diagram_file_path text,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (
    verification_status IN ('pending', 'verified_deterministic', 'needs_admin_review', 'approved', 'failed')
  ),
  admin_approved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, question_id_code)
);

CREATE INDEX IF NOT EXISTS idx_generated_drafts_job ON public.generated_question_drafts(job_id, question_number);

CREATE TABLE IF NOT EXISTS public.verification_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_question_id uuid NOT NULL REFERENCES public.generated_question_drafts(id) ON DELETE CASCADE,
  job_id uuid NOT NULL REFERENCES public.processing_jobs(id) ON DELETE CASCADE,
  verifier_method text NOT NULL CHECK (
    verifier_method IN ('deterministic_math', 'sympy', 'unit_check', 'independent_ai', 'manual_admin')
  ),
  proposed_answer text NOT NULL,
  independent_answer text,
  answers_match boolean NOT NULL DEFAULT false,
  confidence_note text,
  issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.export_packages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.processing_jobs(id) ON DELETE CASCADE,
  package_code text NOT NULL UNIQUE,
  manifest jsonb NOT NULL,
  zip_storage_path text,
  question_paper_pdf_path text,
  answer_key_pdf_path text,
  solutions_pdf_path text,
  validation_passed boolean NOT NULL DEFAULT false,
  validation_report jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.worker_heartbeats (
  worker_id text PRIMARY KEY,
  worker_kind text NOT NULL DEFAULT 'python_local',
  capabilities jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'busy', 'offline')),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.provider_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid REFERENCES public.processing_jobs(id) ON DELETE SET NULL,
  provider text NOT NULL,
  model text NOT NULL,
  prompt_tokens integer NOT NULL DEFAULT 0,
  completion_tokens integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'ok',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Lightweight Operational Monitoring (Section 44)
CREATE TABLE IF NOT EXISTS public.operational_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (
    category IN (
      'save_failure',
      'submission_failure',
      'realtime_disconnect',
      'pdf_processing_failure',
      'ai_generation_failure',
      'invalid_import',
      'db_error',
      'slow_route',
      'worker_status'
    )
  ),
  severity text NOT NULL DEFAULT 'warn' CHECK (severity IN ('info', 'warn', 'error')),
  route text,
  message text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_operational_events_created ON public.operational_events(created_at DESC);

-- 5. Strict Row-Level Security on ALL new tables (Section 42)
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.pdf_documents,
  public.pdf_page_regions,
  public.question_assets,
  public.processing_jobs,
  public.generated_question_drafts,
  public.verification_records,
  public.export_packages,
  public.worker_heartbeats,
  public.provider_usage_logs,
  public.operational_events
TO authenticated;

GRANT ALL PRIVILEGES ON
  public.pdf_documents,
  public.pdf_page_regions,
  public.question_assets,
  public.processing_jobs,
  public.generated_question_drafts,
  public.verification_records,
  public.export_packages,
  public.worker_heartbeats,
  public.provider_usage_logs,
  public.operational_events
TO service_role;

ALTER TABLE public.pdf_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pdf_page_regions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generated_question_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.verification_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.export_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.provider_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_events ENABLE ROW LEVEL SECURITY;

-- Admin-only access to all private drafts, ingestion jobs, verification records, exports, and provider logs
CREATE POLICY pdf_documents_admin_all ON public.pdf_documents
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY pdf_page_regions_admin_all ON public.pdf_page_regions
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY question_assets_admin_all ON public.question_assets
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY question_assets_member_select ON public.question_assets
  FOR SELECT TO authenticated
  USING (
    public.is_authorized_member()
    AND asset_kind IN ('crop_preview', 'diagram_svg', 'diagram_png')
    AND EXISTS (
      SELECT 1 FROM public.questions q
      JOIN public.test_versions tv ON tv.id = q.test_version_id
      WHERE q.id = question_assets.question_id
        AND tv.publication_status IN ('published', 'superseded')
    )
  );

CREATE POLICY processing_jobs_admin_all ON public.processing_jobs
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY generated_question_drafts_admin_all ON public.generated_question_drafts
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY verification_records_admin_all ON public.verification_records
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY export_packages_admin_all ON public.export_packages
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY worker_heartbeats_admin_all ON public.worker_heartbeats
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY provider_usage_logs_admin_all ON public.provider_usage_logs
  FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

CREATE POLICY operational_events_admin_select ON public.operational_events
  FOR SELECT TO authenticated USING (public.is_admin());

CREATE POLICY operational_events_member_insert ON public.operational_events
  FOR INSERT TO authenticated WITH CHECK (public.is_authorized_member());
