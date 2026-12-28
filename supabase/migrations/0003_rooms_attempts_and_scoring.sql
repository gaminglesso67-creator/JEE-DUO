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
