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
