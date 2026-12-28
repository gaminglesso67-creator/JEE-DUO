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
