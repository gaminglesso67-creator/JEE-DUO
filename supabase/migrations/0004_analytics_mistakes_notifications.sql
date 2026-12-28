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
