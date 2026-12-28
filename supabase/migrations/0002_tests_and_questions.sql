-- ============================================================================
-- JEE DUO — Migration 0002: Examinations, Versions, Questions, Answer Keys & Solutions
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) >= 2),
  description text,
  category text NOT NULL CHECK (category IN ('full_mock', 'subject_test', 'chapter_test')),
  primary_subject_id uuid REFERENCES public.subjects(id) ON DELETE SET NULL,
  primary_chapter_id uuid REFERENCES public.chapters(id) ON DELETE SET NULL,
  topic text,
  source text,
  exam_year integer CHECK (exam_year IS NULL OR (exam_year >= 2000 AND exam_year <= 2100)),
  exam_shift text,
  difficulty text NOT NULL DEFAULT 'moderate' CHECK (difficulty IN ('easy', 'moderate', 'hard', 'mixed')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'scheduled', 'archived')),
  active_version_id uuid,
  is_dev_fixture boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);

DROP TRIGGER IF EXISTS trg_tests_updated_at ON public.tests;
CREATE TRIGGER trg_tests_updated_at
BEFORE UPDATE ON public.tests
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.test_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id uuid NOT NULL REFERENCES public.tests(id) ON DELETE CASCADE,
  version_number integer NOT NULL CHECK (version_number >= 1),
  presentation_mode text NOT NULL DEFAULT 'structured' CHECK (presentation_mode IN ('structured', 'original_pdf', 'hybrid')),
  duration_seconds integer NOT NULL CHECK (duration_seconds > 0),
  maximum_marks numeric(8,2) NOT NULL CHECK (maximum_marks > 0),
  total_questions integer NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  marking_policy jsonb NOT NULL DEFAULT '{
    "mcq": {"correct": 4, "incorrect": -1, "unattempted": 0},
    "numerical": {"correct": 4, "incorrect": -1, "unattempted": 0},
    "dropped_policy": "full_marks_to_all",
    "section_b_attempt_limit": null
  }'::jsonb,
  instructions text,
  available_from timestamptz,
  available_until timestamptz,
  publication_status text NOT NULL DEFAULT 'draft' CHECK (publication_status IN ('draft', 'published', 'superseded', 'archived')),
  scoring_version integer NOT NULL DEFAULT 1 CHECK (scoring_version >= 1),
  revision_notes text,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (test_id, version_number)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_tests_active_version'
  ) THEN
    ALTER TABLE public.tests
      ADD CONSTRAINT fk_tests_active_version
      FOREIGN KEY (active_version_id) REFERENCES public.test_versions(id) ON DELETE SET NULL;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.test_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_version_id uuid NOT NULL REFERENCES public.test_versions(id) ON DELETE CASCADE,
  file_type text NOT NULL CHECK (file_type IN ('question_paper', 'answer_key', 'solution_pdf', 'diagram_asset')),
  original_filename text NOT NULL,
  mime_type text NOT NULL,
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes >= 0),
  bucket_name text NOT NULL DEFAULT 'exam-papers',
  storage_path text NOT NULL,
  page_count integer,
  uploaded_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_version_id uuid NOT NULL REFERENCES public.test_versions(id) ON DELETE CASCADE,
  question_number integer NOT NULL CHECK (question_number >= 1),
  external_question_id text,
  subject_id uuid NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  chapter_id uuid REFERENCES public.chapters(id) ON DELETE SET NULL,
  chapter_tag_verified boolean NOT NULL DEFAULT false,
  section text NOT NULL DEFAULT 'A' CHECK (section IN ('A', 'B')),
  subtopic text,
  concept text,
  source_year integer,
  source_shift text,
  question_type text NOT NULL CHECK (question_type IN ('mcq', 'numerical')),
  question_text text NOT NULL DEFAULT '',
  difficulty text NOT NULL DEFAULT 'moderate' CHECK (difficulty IN ('easy', 'moderate', 'hard')),
  positive_marks numeric(6,2),
  negative_marks numeric(6,2),
  image_path text,
  pdf_page integer CHECK (pdf_page IS NULL OR pdf_page >= 1),
  pdf_bounding_box jsonb,
  extraction_confidence numeric(4,3),
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'uncertain', 'verified')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (test_version_id, question_number)
);

CREATE TABLE IF NOT EXISTS public.question_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  option_label text NOT NULL CHECK (option_label IN ('A', 'B', 'C', 'D')),
  option_text text NOT NULL DEFAULT '',
  image_path text,
  display_order integer NOT NULL DEFAULT 1,
  UNIQUE (question_id, option_label)
);

-- Protected Answer Keys Table (Isolated from questions & client exam payloads)
CREATE TABLE IF NOT EXISTS public.answer_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL UNIQUE REFERENCES public.questions(id) ON DELETE CASCADE,
  accepted_answers jsonb NOT NULL DEFAULT '[]'::jsonb,
  evaluation_type text NOT NULL DEFAULT 'single_option' CHECK (
    evaluation_type IN (
      'single_option',
      'multi_accepted_option',
      'exact_numeric',
      'rounded_numeric',
      'tolerance_numeric',
      'dropped'
    )
  ),
  tolerance numeric(12,6) NOT NULL DEFAULT 0 CHECK (tolerance >= 0),
  rounding_rule text NOT NULL DEFAULT 'none' CHECK (
    rounding_rule IN ('none', 'nearest_integer', '1_decimal', '2_decimals', '3_decimals')
  ),
  allow_negative boolean NOT NULL DEFAULT true,
  allow_decimal boolean NOT NULL DEFAULT true,
  dropped_status text NOT NULL DEFAULT 'active' CHECK (
    dropped_status IN ('active', 'dropped_bonus_all', 'dropped_bonus_attempted', 'dropped_exclude')
  ),
  extracted_raw_answer text,
  verification_status text NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending', 'warning', 'verified')),
  warning_notes text,
  key_version integer NOT NULL DEFAULT 1,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Protected Detailed Solutions Table (Isolated until authorised result release)
CREATE TABLE IF NOT EXISTS public.solutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL UNIQUE REFERENCES public.questions(id) ON DELETE CASCADE,
  solution_text text,
  solution_image_path text,
  solution_pdf_reference jsonb,
  source_reference text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tests_status_category ON public.tests(status, category);
CREATE INDEX IF NOT EXISTS idx_test_versions_test_id ON public.test_versions(test_id, publication_status);
CREATE INDEX IF NOT EXISTS idx_test_files_version ON public.test_files(test_version_id, file_type);
CREATE INDEX IF NOT EXISTS idx_questions_version_num ON public.questions(test_version_id, question_number);
CREATE INDEX IF NOT EXISTS idx_questions_subject_chapter ON public.questions(subject_id, chapter_id);
CREATE INDEX IF NOT EXISTS idx_question_options_question ON public.question_options(question_id);
