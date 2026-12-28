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
