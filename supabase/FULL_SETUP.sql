-- JEE DUO — Combined Supabase SQL Setup (Migrations 0001 through 0008)
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> New Query -> Run.

-- ============================================================================
-- FILE: 0001_extensions_and_core.sql
-- ============================================================================
-- ============================================================================
-- JEE DUO — Migration 0001: Extensions, Auth Mirror Helpers & Core Profiles
-- Compatible with Supabase PostgreSQL & PGlite Local PostgreSQL 16+
-- ============================================================================

-- gen_random_uuid() is built into PostgreSQL 13+. pgcrypto is optional and is
-- skipped gracefully on engines where it is unavailable (e.g. embedded PGlite).
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pgcrypto;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pgcrypto unavailable; relying on built-in gen_random_uuid()';
END
$$;

-- Ensure auth schema and auth.users exist when running in standalone PostgreSQL / PGlite
-- On Supabase Cloud, schema auth and auth.users already exist and are owned by supabase_auth_admin.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
    EXECUTE 'CREATE SCHEMA auth';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_tables WHERE schemaname = 'auth' AND tablename = 'users'
  ) THEN
    EXECUTE $tbl$
      CREATE TABLE auth.users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        email text UNIQUE NOT NULL,
        encrypted_password text,
        raw_user_meta_data jsonb NOT NULL DEFAULT '{}'::jsonb,
        reset_token_hash text,
        reset_token_expires_at timestamptz,
        email_confirmed_at timestamptz DEFAULT now(),
        last_sign_in_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    $tbl$;
  END IF;
END
$$;

-- Create Supabase-compatible roles if missing in standalone PostgreSQL
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN BYPASSRLS;
  END IF;
END
$$;

-- Create auth.uid() and auth.role() if not already provided by Supabase
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  ) THEN
    EXECUTE $fn$
      CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE
      AS $body$
        SELECT COALESCE(
          NULLIF(current_setting('request.jwt.claim.sub', true), ''),
          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
        )::uuid;
      $body$;
    $fn$;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'role'
  ) THEN
    EXECUTE $fn$
      CREATE FUNCTION auth.role() RETURNS text
      LANGUAGE sql STABLE
      AS $body$
        SELECT COALESCE(
          NULLIF(current_setting('request.jwt.claim.role', true), ''),
          (NULLIF(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'),
          current_user
        )::text;
      $body$;
    $fn$;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.role() TO anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Private Invitation-Only Gate (Strictly max 2 authorized JEE DUO members)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.allowed_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  intended_display_name text NOT NULL,
  student_slug text NOT NULL UNIQUE CHECK (student_slug IN ('kunal', 'vaishnavi')),
  grant_admin boolean NOT NULL DEFAULT false,
  invite_code_hash text,
  redeemed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  redeemed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ----------------------------------------------------------------------------
-- Profiles
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL UNIQUE,
  student_slug text UNIQUE CHECK (student_slug IN ('kunal', 'vaishnavi')),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) >= 2),
  avatar_url text,
  bio text,
  timezone text NOT NULL DEFAULT 'Asia/Kolkata',
  theme_preference text NOT NULL DEFAULT 'dark' CHECK (theme_preference IN ('dark', 'light', 'system')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Enforce maximum 2 authorized student profiles on the platform
CREATE OR REPLACE FUNCTION public.enforce_max_two_profiles()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  existing_count integer;
BEGIN
  SELECT COUNT(*) INTO existing_count FROM public.profiles WHERE id <> NEW.id;
  IF existing_count >= 2 THEN
    RAISE EXCEPTION 'JEE DUO is strictly restricted to 2 authorized member profiles.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_max_two_profiles ON public.profiles;
CREATE TRIGGER trg_enforce_max_two_profiles
BEFORE INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.enforce_max_two_profiles();

-- ----------------------------------------------------------------------------
-- User Roles (Never stored as an editable profile column)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_roles (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('admin', 'student')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role)
);

-- ----------------------------------------------------------------------------
-- Platform Settings (Singleton configurable by Administrator)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.platform_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  jee_exam_target_date timestamptz,
  jee_exam_label text NOT NULL DEFAULT 'JEE Main Target Examination',
  qualifying_streak_min_questions integer NOT NULL DEFAULT 5 CHECK (qualifying_streak_min_questions >= 1),
  qualifying_streak_min_duration_seconds integer NOT NULL DEFAULT 60 CHECK (qualifying_streak_min_duration_seconds >= 0),
  heatmap_thresholds jsonb NOT NULL DEFAULT '{"critical_below":40,"weak_below":60,"developing_below":75,"strong_below":90,"min_sample_size":5}'::jsonb,
  revision_intervals_days jsonb NOT NULL DEFAULT '[1, 3, 7, 14]'::jsonb,
  percentile_reference_dataset jsonb,
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------------
-- Subjects & Chapters
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.subjects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code IN ('physics', 'chemistry', 'mathematics')),
  name text NOT NULL UNIQUE,
  display_order integer NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS public.chapters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_id uuid NOT NULL REFERENCES public.subjects(id) ON DELETE CASCADE,
  name text NOT NULL,
  syllabus_unit text,
  display_order integer NOT NULL DEFAULT 1,
  UNIQUE (subject_id, name)
);

CREATE INDEX IF NOT EXISTS idx_chapters_subject_id ON public.chapters(subject_id);

-- Updated_at trigger helper
CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
BEFORE UPDATE ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();


-- ============================================================================
-- FILE: 0002_tests_and_questions.sql
-- ============================================================================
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


-- ============================================================================
-- FILE: 0003_rooms_attempts_and_scoring.sql
-- ============================================================================
-- ============================================================================
-- JEE DUO — Migration 0003: Shared Rooms, Attempts, Responses, Timing & Results
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.exam_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text NOT NULL UNIQUE,
  test_version_id uuid NOT NULL REFERENCES public.test_versions(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'waiting' CHECK (
    status IN (
      'waiting',
      'ready',
      'countdown',
      'in_progress',
      'awaiting_partner_submission',
      'completed',
      'cancelled',
      'expired'
    )
  ),
  countdown_started_at timestamptz,
  start_at timestamptz,
  expires_at timestamptz,
  result_released_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.room_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.exam_rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_online boolean NOT NULL DEFAULT true,
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  ready_at timestamptz,
  joined_at timestamptz NOT NULL DEFAULT now(),
  attempted_count integer NOT NULL DEFAULT 0 CHECK (attempted_count >= 0),
  total_questions integer NOT NULL DEFAULT 0 CHECK (total_questions >= 0),
  submission_status text NOT NULL DEFAULT 'not_started' CHECK (
    submission_status IN ('not_started', 'in_progress', 'submitted', 'auto_submitted')
  ),
  attempt_id uuid,
  UNIQUE (room_id, user_id)
);

-- Enforce max 2 participants per shared room
CREATE OR REPLACE FUNCTION public.enforce_room_participant_limit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  participant_count integer;
  room_current_status text;
BEGIN
  SELECT status INTO room_current_status FROM public.exam_rooms WHERE id = NEW.room_id;
  IF room_current_status NOT IN ('waiting', 'ready') THEN
    RAISE EXCEPTION 'Cannot join a shared examination room that has already started or closed.';
  END IF;

  SELECT COUNT(*) INTO participant_count
  FROM public.room_participants
  WHERE room_id = NEW.room_id AND user_id <> NEW.user_id;

  IF participant_count >= 2 THEN
    RAISE EXCEPTION 'Shared examination rooms allow a maximum of 2 participants.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_room_participant_limit ON public.room_participants;
CREATE TRIGGER trg_enforce_room_participant_limit
BEFORE INSERT ON public.room_participants
FOR EACH ROW EXECUTE FUNCTION public.enforce_room_participant_limit();

-- ----------------------------------------------------------------------------
-- Attempts
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  test_version_id uuid NOT NULL REFERENCES public.test_versions(id) ON DELETE RESTRICT,
  room_id uuid REFERENCES public.exam_rooms(id) ON DELETE SET NULL,
  parent_attempt_id uuid REFERENCES public.attempts(id) ON DELETE SET NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  attempt_type text NOT NULL DEFAULT 'initial' CHECK (
    attempt_type IN (
      'initial',
      'reattempt_full',
      'reattempt_incorrect',
      'reattempt_unattempted',
      'reattempt_combined',
      'revision_practice'
    )
  ),
  exam_mode text NOT NULL DEFAULT 'independent' CHECK (exam_mode IN ('independent', 'shared_room')),
  presentation_mode text NOT NULL DEFAULT 'structured' CHECK (presentation_mode IN ('structured', 'original_pdf')),
  status text NOT NULL DEFAULT 'in_progress' CHECK (
    status IN ('in_progress', 'submitted', 'expired_finalised', 'abandoned_finalised')
  ),
  current_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  allowed_duration_seconds integer NOT NULL CHECK (allowed_duration_seconds > 0),
  start_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  submitted_at timestamptz,
  maximum_marks numeric(8,2) NOT NULL CHECK (maximum_marks >= 0),
  scoring_policy_snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Prevent duplicate active attempts within the same room for a user
CREATE UNIQUE INDEX IF NOT EXISTS uq_attempts_room_user
  ON public.attempts(room_id, user_id)
  WHERE room_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_room_participants_attempt'
  ) THEN
    ALTER TABLE public.room_participants
      ADD CONSTRAINT fk_room_participants_attempt
      FOREIGN KEY (attempt_id) REFERENCES public.attempts(id) ON DELETE SET NULL;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.attempt_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  display_order integer NOT NULL CHECK (display_order >= 1),
  UNIQUE (attempt_id, question_id),
  UNIQUE (attempt_id, display_order)
);

-- ----------------------------------------------------------------------------
-- Responses (Monotonic revision numbers + Server deadline enforcement)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  selected_answer text,
  response_status text NOT NULL DEFAULT 'not_visited' CHECK (
    response_status IN (
      'not_visited',
      'not_answered',
      'answered',
      'marked_for_review',
      'answered_and_marked_for_review'
    )
  ),
  is_bookmarked boolean NOT NULL DEFAULT false,
  last_saved_at timestamptz NOT NULL DEFAULT now(),
  client_updated_at timestamptz,
  revision_number integer NOT NULL DEFAULT 1 CHECK (revision_number >= 0),
  UNIQUE (attempt_id, question_id)
);

-- Trigger to block response modifications after attempt submission or server deadline,
-- and prevent stale revision numbers from overwriting newer responses
CREATE OR REPLACE FUNCTION public.guard_response_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_status text;
  v_expires_at timestamptz;
BEGIN
  -- Allow bookmark-only updates post-submission if no answer/status field changed
  IF TG_OP = 'UPDATE'
     AND NEW.selected_answer IS NOT DISTINCT FROM OLD.selected_answer
     AND NEW.response_status = OLD.response_status
     AND NEW.revision_number = OLD.revision_number
     AND NEW.is_bookmarked IS DISTINCT FROM OLD.is_bookmarked
  THEN
    RETURN NEW;
  END IF;

  SELECT status, expires_at INTO v_status, v_expires_at
  FROM public.attempts
  WHERE id = NEW.attempt_id;

  IF v_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'Attempt has already been submitted or finalised.';
  END IF;

  IF now() > v_expires_at THEN
    RAISE EXCEPTION 'Examination time has expired; server rejected response change.';
  END IF;

  IF TG_OP = 'UPDATE' AND NEW.revision_number < OLD.revision_number THEN
    RAISE EXCEPTION 'Stale response revision (%) rejected; current revision is %.', NEW.revision_number, OLD.revision_number;
  END IF;

  NEW.last_saved_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_response_mutation ON public.responses;
CREATE TRIGGER trg_guard_response_mutation
BEFORE INSERT OR UPDATE ON public.responses
FOR EACH ROW EXECUTE FUNCTION public.guard_response_mutation();

-- ----------------------------------------------------------------------------
-- Question Time Events & Integrity Events
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.question_time_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.attempts(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  session_id text NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz NOT NULL,
  CHECK (ended_at >= started_at)
);

CREATE TABLE IF NOT EXISTS public.integrity_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL REFERENCES public.attempts(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('tab_hidden', 'window_blur', 'tab_visible', 'window_focus', 'fullscreen_exit', 'offline', 'online')),
  event_timestamp timestamptz NOT NULL DEFAULT now(),
  duration_seconds numeric(10,2) CHECK (duration_seconds IS NULL OR duration_seconds >= 0)
);

-- ----------------------------------------------------------------------------
-- Results, Auditable Scoring Revisions, Question Results & Subject Results
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  attempt_id uuid NOT NULL UNIQUE REFERENCES public.attempts(id) ON DELETE CASCADE,
  total_score numeric(8,2) NOT NULL,
  maximum_marks numeric(8,2) NOT NULL,
  score_percentage numeric(6,2) NOT NULL,
  correct_count integer NOT NULL CHECK (correct_count >= 0),
  incorrect_count integer NOT NULL CHECK (incorrect_count >= 0),
  unattempted_count integer NOT NULL CHECK (unattempted_count >= 0),
  negative_marks_lost numeric(8,2) NOT NULL DEFAULT 0,
  attempt_rate numeric(6,2) NOT NULL DEFAULT 0,
  accuracy numeric(6,2) NOT NULL DEFAULT 0,
  elapsed_seconds integer NOT NULL DEFAULT 0,
  active_question_seconds integer NOT NULL DEFAULT 0,
  scoring_version integer NOT NULL DEFAULT 1,
  scoring_policy_snapshot jsonb NOT NULL,
  original_result_snapshot jsonb,
  calculated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.scoring_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id uuid NOT NULL REFERENCES public.results(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL REFERENCES public.attempts(id) ON DELETE CASCADE,
  previous_scoring_version integer NOT NULL,
  new_scoring_version integer NOT NULL,
  previous_total_score numeric(8,2) NOT NULL,
  new_total_score numeric(8,2) NOT NULL,
  previous_snapshot jsonb NOT NULL,
  reason text NOT NULL,
  recalculated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.question_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id uuid NOT NULL REFERENCES public.results(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE RESTRICT,
  selected_answer text,
  correctness text NOT NULL CHECK (correctness IN ('correct', 'incorrect', 'unattempted', 'dropped_bonus', 'dropped_excluded')),
  marks_awarded numeric(6,2) NOT NULL,
  negative_marks numeric(6,2) NOT NULL DEFAULT 0,
  time_spent_seconds integer NOT NULL DEFAULT 0,
  UNIQUE (result_id, question_id)
);

CREATE TABLE IF NOT EXISTS public.subject_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  result_id uuid NOT NULL REFERENCES public.results(id) ON DELETE CASCADE,
  subject_id uuid NOT NULL REFERENCES public.subjects(id) ON DELETE RESTRICT,
  score numeric(8,2) NOT NULL,
  maximum_marks numeric(8,2) NOT NULL,
  correct_count integer NOT NULL DEFAULT 0,
  incorrect_count integer NOT NULL DEFAULT 0,
  unattempted_count integer NOT NULL DEFAULT 0,
  negative_marks_lost numeric(8,2) NOT NULL DEFAULT 0,
  accuracy numeric(6,2) NOT NULL DEFAULT 0,
  time_spent integer NOT NULL DEFAULT 0,
  UNIQUE (result_id, subject_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_rooms_status ON public.exam_rooms(status, test_version_id);
CREATE INDEX IF NOT EXISTS idx_room_participants_room ON public.room_participants(room_id);
CREATE INDEX IF NOT EXISTS idx_attempts_user_version ON public.attempts(user_id, test_version_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attempts_room ON public.attempts(room_id);
CREATE INDEX IF NOT EXISTS idx_attempts_status_expires ON public.attempts(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_responses_attempt ON public.responses(attempt_id);
CREATE INDEX IF NOT EXISTS idx_question_time_attempt ON public.question_time_events(attempt_id, question_id);
CREATE INDEX IF NOT EXISTS idx_integrity_attempt ON public.integrity_events(attempt_id);
CREATE INDEX IF NOT EXISTS idx_results_released ON public.results(released_at);
CREATE INDEX IF NOT EXISTS idx_question_results_result ON public.question_results(result_id);
CREATE INDEX IF NOT EXISTS idx_subject_results_result ON public.subject_results(result_id);


-- ============================================================================
-- FILE: 0004_analytics_mistakes_notifications.sql
-- ============================================================================
-- ============================================================================
-- JEE DUO — Migration 0004: Mistakes, Revision, Targets, Calendar, Notifications & Audit
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.mistake_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  question_id uuid NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  attempt_id uuid REFERENCES public.attempts(id) ON DELETE SET NULL,
  mistake_type text CHECK (
    mistake_type IS NULL OR mistake_type IN (
      'conceptual_misunderstanding',
      'formula_recall',
      'calculation_error',
      'question_interpretation',
      'incorrect_application',
      'time_management',
      'guessing',
      'careless_error',
      'not_studied',
      'other'
    )
  ),
  source_outcome text NOT NULL DEFAULT 'incorrect' CHECK (source_outcome IN ('incorrect', 'unattempted', 'bookmarked')),
  previous_answer text,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  personal_note text NOT NULL DEFAULT '',
  mastery_status text NOT NULL DEFAULT 'new' CHECK (
    mastery_status IN ('new', 'needs_revision', 'practising', 'corrected', 'mastered')
  ),
  shared_status text NOT NULL DEFAULT 'private' CHECK (shared_status IN ('private', 'shared')),
  revision_stage integer NOT NULL DEFAULT 0 CHECK (revision_stage >= 0),
  last_revised_at timestamptz,
  next_revision_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, question_id)
);

DROP TRIGGER IF EXISTS trg_mistake_notes_updated_at ON public.mistake_notes;
CREATE TRIGGER trg_mistake_notes_updated_at
BEFORE UPDATE ON public.mistake_notes
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE TABLE IF NOT EXISTS public.study_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  subject_id uuid REFERENCES public.subjects(id) ON DELETE CASCADE,
  target_type text NOT NULL DEFAULT 'subject' CHECK (target_type IN ('subject', 'overall')),
  target_score numeric(8,2) NOT NULL CHECK (target_score >= 0),
  maximum_marks numeric(8,2) NOT NULL DEFAULT 100 CHECK (maximum_marks > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_study_targets_user_subject
  ON public.study_targets(user_id, COALESCE(subject_id, '00000000-0000-0000-0000-000000000000'::uuid), target_type);

CREATE TABLE IF NOT EXISTS public.scheduled_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  test_id uuid REFERENCES public.tests(id) ON DELETE CASCADE,
  title text NOT NULL,
  event_category text NOT NULL DEFAULT 'full_mock' CHECK (
    event_category IN ('full_mock', 'subject_test', 'chapter_test', 'revision_session', 'milestone')
  ),
  duration_minutes integer NOT NULL DEFAULT 180 CHECK (duration_minutes > 0),
  scheduled_at timestamptz NOT NULL,
  available_from timestamptz,
  available_until timestamptz,
  reminder_minutes_before integer NOT NULL DEFAULT 30,
  notes text,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(trim(title)) >= 2),
  content text NOT NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'important', 'urgent')),
  related_test_id uuid REFERENCES public.tests(id) ON DELETE SET NULL,
  created_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  published_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  notification_type text NOT NULL CHECK (
    notification_type IN (
      'exam_published',
      'exam_updated',
      'exam_scheduled',
      'room_invitation',
      'partner_ready',
      'exam_starting',
      'partner_submitted',
      'results_released',
      'personal_best',
      'revision_due',
      'upcoming_exam',
      'announcement',
      'key_corrected'
    )
  ),
  dedupe_key text,
  title text NOT NULL,
  message text NOT NULL,
  target_url text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_dedupe
  ON public.notifications(user_id, dedupe_key)
  WHERE dedupe_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.notification_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  in_app_enabled boolean NOT NULL DEFAULT true,
  browser_enabled boolean NOT NULL DEFAULT false,
  email_enabled boolean NOT NULL DEFAULT false,
  notify_room_events boolean NOT NULL DEFAULT true,
  notify_results boolean NOT NULL DEFAULT true,
  notify_revision_due boolean NOT NULL DEFAULT true,
  notify_scheduled_exams boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  subscription_data jsonb NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, endpoint)
);

CREATE TABLE IF NOT EXISTS public.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES public.notifications(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('in_app', 'browser_push', 'email')),
  status text NOT NULL CHECK (status IN ('delivered', 'skipped_disabled', 'skipped_unconfigured', 'failed', 'expired_subscription')),
  detail text,
  delivery_timestamp timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_achievements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  achievement_key text NOT NULL,
  title text NOT NULL,
  description text NOT NULL,
  attempt_id uuid REFERENCES public.attempts(id) ON DELETE SET NULL,
  unlocked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, achievement_key)
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mistake_notes_user_revision ON public.mistake_notes(user_id, mastery_status, next_revision_at);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications(user_id, read_at, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_scheduled_tests_date ON public.scheduled_tests(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_announcements_published ON public.announcements(published_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);


-- ============================================================================
-- FILE: 0005_functions_and_atomic_rpcs.sql
-- ============================================================================
-- ============================================================================
-- JEE DUO — Migration 0005: Security Predicate Functions & Atomic Exam Operations
-- ============================================================================

-- Check if caller is one of the two active authorized JEE DUO accounts
CREATE OR REPLACE FUNCTION public.is_authorized_member()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.user_roles ur ON ur.user_id = p.id
    WHERE p.id = auth.uid()
      AND p.is_active = true
      AND ur.role IN ('student', 'admin')
  );
$$;

-- Check if caller holds server-assigned administrator role
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    JOIN public.user_roles ur ON ur.user_id = p.id
    WHERE p.id = auth.uid()
      AND p.is_active = true
      AND ur.role = 'admin'
  );
$$;

-- Check if caller has an unreleased shared examination room on a given test_version_id.
-- CRITICAL SECURITY RULE (Section 12 & 13):
-- Prevents an independent attempt of the same test_version_id from revealing answer keys
-- while the student is participating in an unreleased shared attempt!
CREATE OR REPLACE FUNCTION public.has_unreleased_shared_attempt(p_user_id uuid, p_test_version_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.exam_rooms er
    JOIN public.room_participants rp ON rp.room_id = er.id
    WHERE rp.user_id = p_user_id
      AND er.test_version_id = p_test_version_id
      AND er.status IN ('countdown', 'in_progress', 'awaiting_partner_submission')
      AND er.result_released_at IS NULL
  );
$$;

-- Check if a specific attempt's result is released and viewable by caller
CREATE OR REPLACE FUNCTION public.can_view_attempt_result(p_attempt_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.results r
    JOIN public.attempts a ON a.id = r.attempt_id
    WHERE a.id = p_attempt_id
      AND public.is_authorized_member()
      AND r.released_at IS NOT NULL
      AND r.released_at <= now()
      AND NOT public.has_unreleased_shared_attempt(auth.uid(), a.test_version_id)
  );
$$;

-- Check if caller may read the answer key / solution for a specific question.
-- Administrators may always access answer keys for content management.
-- Students may ONLY access answer keys when:
--   1. They have at least one released result on that test_version_id (or a shared room where results are released), AND
--   2. They have NO active/unreleased shared attempt on that test_version_id, AND
--   3. They have NO currently in_progress independent attempt on that test_version_id.
CREATE OR REPLACE FUNCTION public.can_view_question_solution(p_question_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_admin()
    OR (
      public.is_authorized_member()
      AND EXISTS (
        SELECT 1
        FROM public.questions q
        WHERE q.id = p_question_id
          AND NOT public.has_unreleased_shared_attempt(auth.uid(), q.test_version_id)
          AND NOT EXISTS (
            SELECT 1
            FROM public.attempts active_a
            WHERE active_a.user_id = auth.uid()
              AND active_a.test_version_id = q.test_version_id
              AND active_a.status = 'in_progress'
              AND active_a.expires_at > now()
          )
          AND EXISTS (
            SELECT 1
            FROM public.attempts done_a
            JOIN public.results res ON res.attempt_id = done_a.id
            WHERE done_a.user_id = auth.uid()
              AND done_a.test_version_id = q.test_version_id
              AND res.released_at IS NOT NULL
              AND res.released_at <= now()
          )
      )
    );
$$;

-- ----------------------------------------------------------------------------
-- Atomic Shared Room Readiness & Synchronised 5-Second Countdown Start
-- Creates BOTH examination attempts atomically with identical start_at & expires_at
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_room_participant_ready(
  p_room_id uuid,
  p_user_id uuid,
  p_is_ready boolean,
  p_presentation_mode text DEFAULT 'structured'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_room public.exam_rooms%ROWTYPE;
  v_version public.test_versions%ROWTYPE;
  v_participant_count integer;
  v_ready_count integer;
  v_countdown_start timestamptz;
  v_exam_start timestamptz;
  v_exam_expires timestamptz;
  v_part RECORD;
  v_next_attempt_num integer;
  v_new_attempt_id uuid;
  v_effective_mode text;
BEGIN
  SELECT * INTO v_room FROM public.exam_rooms WHERE id = p_room_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Shared room not found.';
  END IF;

  IF v_room.status NOT IN ('waiting', 'ready') THEN
    RAISE EXCEPTION 'Room readiness can no longer be changed (status: %).', v_room.status;
  END IF;

  UPDATE public.room_participants
  SET ready_at = CASE WHEN p_is_ready THEN COALESCE(ready_at, now()) ELSE NULL END,
      is_online = true,
      last_heartbeat_at = now()
  WHERE room_id = p_room_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User is not a participant in this room.';
  END IF;

  SELECT COUNT(*), COUNT(ready_at)
  INTO v_participant_count, v_ready_count
  FROM public.room_participants
  WHERE room_id = p_room_id;

  IF v_participant_count = 2 AND v_ready_count = 2 THEN
    SELECT * INTO v_version FROM public.test_versions WHERE id = v_room.test_version_id;
    IF v_version.publication_status <> 'published' THEN
      RAISE EXCEPTION 'Examination version is not published.';
    END IF;

    v_countdown_start := now();
    v_exam_start := v_countdown_start + interval '5 seconds';
    v_exam_expires := v_exam_start + make_interval(secs => v_version.duration_seconds);

    v_effective_mode := CASE
      WHEN v_version.presentation_mode = 'original_pdf' THEN 'original_pdf'
      WHEN p_presentation_mode IN ('structured', 'original_pdf') THEN p_presentation_mode
      ELSE 'structured'
    END;

    -- Atomically create synchronized attempts for both participants
    FOR v_part IN
      SELECT * FROM public.room_participants WHERE room_id = p_room_id ORDER BY joined_at ASC FOR UPDATE
    LOOP
      SELECT COALESCE(MAX(attempt_number), 0) + 1
      INTO v_next_attempt_num
      FROM public.attempts
      WHERE user_id = v_part.user_id AND test_version_id = v_version.id;

      INSERT INTO public.attempts (
        user_id,
        test_version_id,
        room_id,
        attempt_number,
        attempt_type,
        exam_mode,
        presentation_mode,
        status,
        allowed_duration_seconds,
        start_at,
        expires_at,
        maximum_marks,
        scoring_policy_snapshot
      ) VALUES (
        v_part.user_id,
        v_version.id,
        p_room_id,
        v_next_attempt_num,
        CASE WHEN v_next_attempt_num = 1 THEN 'initial' ELSE 'reattempt_full' END,
        'shared_room',
        v_effective_mode,
        'in_progress',
        v_version.duration_seconds,
        v_exam_start,
        v_exam_expires,
        v_version.maximum_marks,
        v_version.marking_policy
      )
      RETURNING id INTO v_new_attempt_id;

      INSERT INTO public.attempt_questions (attempt_id, question_id, display_order)
      SELECT v_new_attempt_id, q.id, q.question_number
      FROM public.questions q
      WHERE q.test_version_id = v_version.id
      ORDER BY q.question_number ASC;

      UPDATE public.attempts
      SET current_question_id = (
        SELECT aq.question_id
        FROM public.attempt_questions aq
        WHERE aq.attempt_id = v_new_attempt_id
        ORDER BY aq.display_order ASC
        LIMIT 1
      )
      WHERE id = v_new_attempt_id;

      UPDATE public.room_participants
      SET attempt_id = v_new_attempt_id,
          total_questions = v_version.total_questions,
          attempted_count = 0,
          submission_status = 'in_progress'
      WHERE id = v_part.id;
    END LOOP;

    UPDATE public.exam_rooms
    SET status = 'in_progress',
        countdown_started_at = v_countdown_start,
        start_at = v_exam_start,
        expires_at = v_exam_expires
    WHERE id = p_room_id;

    RETURN jsonb_build_object(
      'room_id', p_room_id,
      'status', 'in_progress',
      'countdown_started_at', v_countdown_start,
      'start_at', v_exam_start,
      'expires_at', v_exam_expires
    );
  ELSE
    UPDATE public.exam_rooms
    SET status = CASE WHEN v_ready_count > 0 THEN 'ready' ELSE 'waiting' END
    WHERE id = p_room_id;

    RETURN jsonb_build_object(
      'room_id', p_room_id,
      'status', CASE WHEN v_ready_count > 0 THEN 'ready' ELSE 'waiting' END,
      'participant_count', v_participant_count,
      'ready_count', v_ready_count
    );
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.is_authorized_member() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_unreleased_shared_attempt(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_view_attempt_result(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_view_question_solution(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_room_participant_ready(uuid, uuid, boolean, text) TO authenticated, service_role;


-- ============================================================================
-- FILE: 0006_rls_and_storage_policies.sql
-- ============================================================================
-- ============================================================================
-- JEE DUO — Migration 0006: Row-Level Security (RLS) & Table Privileges
-- ============================================================================

-- Grant base table permissions to authenticated role so PostgreSQL RLS policies govern row access
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

-- Enable Row-Level Security on EVERY table in public schema
ALTER TABLE public.allowed_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chapters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.test_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.answer_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.solutions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.exam_rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attempt_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.responses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_time_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integrity_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scoring_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mistake_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_targets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scheduled_tests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 1. allowed_invitations: Admin read/manage only
CREATE POLICY allowed_invitations_admin_all ON public.allowed_invitations
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 2. profiles: Both authorized members can view both profiles; each member updates only own profile
CREATE POLICY profiles_select_members ON public.profiles
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY profiles_update_self ON public.profiles
  FOR UPDATE TO authenticated
  USING (id = auth.uid() AND public.is_authorized_member())
  WITH CHECK (id = auth.uid() AND public.is_authorized_member());

-- 3. user_roles: Readable by authorized members; NEVER writable by students (only service_role / DB admin)
CREATE POLICY user_roles_select_members ON public.user_roles
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

-- Explicitly NO INSERT/UPDATE/DELETE policy for authenticated on user_roles so students cannot escalate roles

-- 4. platform_settings: Readable by members; updatable only by admin
CREATE POLICY platform_settings_select ON public.platform_settings
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY platform_settings_admin_update ON public.platform_settings
  FOR UPDATE TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 5. subjects & chapters: Readable by members; writable by admin
CREATE POLICY subjects_select ON public.subjects
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY subjects_admin_write ON public.subjects
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY chapters_select ON public.chapters
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY chapters_admin_write ON public.chapters
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 6. tests & test_versions: Admin sees all; students see published/scheduled tests
CREATE POLICY tests_select ON public.tests
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (public.is_authorized_member() AND status IN ('published', 'scheduled'))
  );

CREATE POLICY tests_admin_write ON public.tests
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY test_versions_select ON public.test_versions
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_authorized_member()
      AND publication_status IN ('published', 'superseded')
    )
  );

CREATE POLICY test_versions_admin_write ON public.test_versions
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 7. test_files: Question papers/diagrams visible to members for published tests;
--    answer_key and solution_pdf metadata restricted!
CREATE POLICY test_files_select ON public.test_files
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_authorized_member()
      AND file_type IN ('question_paper', 'diagram_asset')
      AND EXISTS (
        SELECT 1 FROM public.test_versions tv
        WHERE tv.id = test_files.test_version_id
          AND tv.publication_status IN ('published', 'superseded')
      )
    )
    OR (
      public.is_authorized_member()
      AND file_type = 'solution_pdf'
      AND NOT public.has_unreleased_shared_attempt(auth.uid(), test_files.test_version_id)
      AND EXISTS (
        SELECT 1
        FROM public.attempts a
        JOIN public.results r ON r.attempt_id = a.id
        WHERE a.user_id = auth.uid()
          AND a.test_version_id = test_files.test_version_id
          AND r.released_at IS NOT NULL
          AND r.released_at <= now()
      )
    )
  );

CREATE POLICY test_files_admin_write ON public.test_files
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 8. questions & question_options: Admin full access; students can read questions of published versions
CREATE POLICY questions_select ON public.questions
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_authorized_member()
      AND EXISTS (
        SELECT 1 FROM public.test_versions tv
        WHERE tv.id = questions.test_version_id
          AND tv.publication_status IN ('published', 'superseded')
      )
    )
  );

CREATE POLICY questions_admin_write ON public.questions
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY question_options_select ON public.question_options
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR (
      public.is_authorized_member()
      AND EXISTS (
        SELECT 1
        FROM public.questions q
        JOIN public.test_versions tv ON tv.id = q.test_version_id
        WHERE q.id = question_options.question_id
          AND tv.publication_status IN ('published', 'superseded')
      )
    )
  );

CREATE POLICY question_options_admin_write ON public.question_options
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 9. answer_keys & solutions: STRICTLY PROTECTED BEFORE AUTHORISED RESULT RELEASE!
CREATE POLICY answer_keys_select ON public.answer_keys
  FOR SELECT TO authenticated
  USING (public.can_view_question_solution(question_id));

CREATE POLICY answer_keys_admin_write ON public.answer_keys
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY solutions_select ON public.solutions
  FOR SELECT TO authenticated
  USING (public.can_view_question_solution(question_id));

CREATE POLICY solutions_admin_write ON public.solutions
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 10. exam_rooms & room_participants: Both authorized members can view/create rooms & update own participant status
CREATE POLICY exam_rooms_select ON public.exam_rooms
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY exam_rooms_insert ON public.exam_rooms
  FOR INSERT TO authenticated
  WITH CHECK (public.is_authorized_member() AND created_by = auth.uid());

CREATE POLICY exam_rooms_update ON public.exam_rooms
  FOR UPDATE TO authenticated
  USING (
    public.is_authorized_member()
    AND (
      created_by = auth.uid()
      OR EXISTS (
        SELECT 1 FROM public.room_participants rp
        WHERE rp.room_id = exam_rooms.id AND rp.user_id = auth.uid()
      )
    )
  );

CREATE POLICY room_participants_select ON public.room_participants
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY room_participants_insert ON public.room_participants
  FOR INSERT TO authenticated
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

CREATE POLICY room_participants_update_self ON public.room_participants
  FOR UPDATE TO authenticated
  USING (public.is_authorized_member() AND user_id = auth.uid())
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

-- 11. attempts & attempt_questions:
--     Own attempts always visible; partner's attempt metadata visible once completed/released
CREATE POLICY attempts_select ON public.attempts
  FOR SELECT TO authenticated
  USING (
    public.is_authorized_member()
    AND (
      user_id = auth.uid()
      OR public.can_view_attempt_result(id)
    )
  );

CREATE POLICY attempts_insert_self ON public.attempts
  FOR INSERT TO authenticated
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

CREATE POLICY attempts_update_self ON public.attempts
  FOR UPDATE TO authenticated
  USING (public.is_authorized_member() AND user_id = auth.uid())
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

CREATE POLICY attempt_questions_select ON public.attempt_questions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = attempt_questions.attempt_id
        AND (a.user_id = auth.uid() OR public.can_view_attempt_result(a.id))
    )
  );

CREATE POLICY attempt_questions_insert_self ON public.attempt_questions
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = attempt_questions.attempt_id AND a.user_id = auth.uid()
    )
  );

-- 12. responses: STRICTLY private during exam; ONLY owner can insert/update own active responses!
--     Partner can only read responses after attempt result is released (for head-to-head comparison).
CREATE POLICY responses_select ON public.responses
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = responses.attempt_id
        AND (
          a.user_id = auth.uid()
          OR public.can_view_attempt_result(a.id)
        )
    )
  );

CREATE POLICY responses_insert_self ON public.responses
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = responses.attempt_id
        AND a.user_id = auth.uid()
        AND a.status = 'in_progress'
    )
  );

CREATE POLICY responses_update_self ON public.responses
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = responses.attempt_id
        AND a.user_id = auth.uid()
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = responses.attempt_id
        AND a.user_id = auth.uid()
    )
  );

-- 13. question_time_events & integrity_events
CREATE POLICY question_time_events_select ON public.question_time_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = question_time_events.attempt_id
        AND (a.user_id = auth.uid() OR public.can_view_attempt_result(a.id))
    )
  );

CREATE POLICY question_time_events_insert_self ON public.question_time_events
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = question_time_events.attempt_id AND a.user_id = auth.uid()
    )
  );

CREATE POLICY integrity_events_select ON public.integrity_events
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = integrity_events.attempt_id
        AND (a.user_id = auth.uid() OR public.can_view_attempt_result(a.id))
    )
  );

CREATE POLICY integrity_events_insert_self ON public.integrity_events
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.attempts a
      WHERE a.id = integrity_events.attempt_id AND a.user_id = auth.uid()
    )
  );

-- 14. results, scoring_revisions, question_results, subject_results:
--     READ-ONLY for authenticated members AND ONLY AFTER RELEASE!
--     NO INSERT/UPDATE/DELETE policy for authenticated role — scores can ONLY be written by server scoring engine (service_role)!
CREATE POLICY results_select_released ON public.results
  FOR SELECT TO authenticated
  USING (public.can_view_attempt_result(attempt_id));

CREATE POLICY scoring_revisions_select_released ON public.scoring_revisions
  FOR SELECT TO authenticated
  USING (public.can_view_attempt_result(attempt_id));

CREATE POLICY question_results_select_released ON public.question_results
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.results r
      WHERE r.id = question_results.result_id
        AND public.can_view_attempt_result(r.attempt_id)
    )
  );

CREATE POLICY subject_results_select_released ON public.subject_results
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.results r
      WHERE r.id = subject_results.result_id
        AND public.can_view_attempt_result(r.attempt_id)
    )
  );

-- 15. mistake_notes: Private by default! Partner can only read rows explicitly marked shared_status = 'shared'
CREATE POLICY mistake_notes_select ON public.mistake_notes
  FOR SELECT TO authenticated
  USING (
    public.is_authorized_member()
    AND (user_id = auth.uid() OR shared_status = 'shared')
  );

CREATE POLICY mistake_notes_write_self ON public.mistake_notes
  FOR ALL TO authenticated
  USING (public.is_authorized_member() AND user_id = auth.uid())
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

-- 16. study_targets: Visible to both members for transparency; editable only by owner
CREATE POLICY study_targets_select ON public.study_targets
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY study_targets_write_self ON public.study_targets
  FOR ALL TO authenticated
  USING (public.is_authorized_member() AND user_id = auth.uid())
  WITH CHECK (public.is_authorized_member() AND user_id = auth.uid());

-- 17. scheduled_tests & announcements: Visible to members; writable only by admin
CREATE POLICY scheduled_tests_select ON public.scheduled_tests
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY scheduled_tests_admin_write ON public.scheduled_tests
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY announcements_select ON public.announcements
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY announcements_admin_write ON public.announcements
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- 18. notifications, preferences, push_subscriptions, deliveries, achievements, audit_logs
CREATE POLICY notifications_select_self ON public.notifications
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY notifications_update_self ON public.notifications
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY notification_preferences_self ON public.notification_preferences
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY push_subscriptions_self ON public.push_subscriptions
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

CREATE POLICY notification_deliveries_select_self ON public.notification_deliveries
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.notifications n
      WHERE n.id = notification_deliveries.notification_id AND n.user_id = auth.uid()
    )
  );

CREATE POLICY user_achievements_select ON public.user_achievements
  FOR SELECT TO authenticated
  USING (public.is_authorized_member());

CREATE POLICY audit_logs_admin_select ON public.audit_logs
  FOR SELECT TO authenticated
  USING (public.is_admin());


-- ============================================================================
-- FILE: 0007_upgrade_jobs_pdf_ai_and_indexes.sql
-- ============================================================================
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


-- ============================================================================
-- FILE: 0008_percentile_air_engine.sql
-- ============================================================================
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

