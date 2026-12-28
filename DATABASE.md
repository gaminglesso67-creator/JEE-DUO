# JEE DUO — Database Architecture & Backup Guide

## Schema Overview (`supabase/migrations/`)

| Migration | Responsibility |
|---|---|
| `0001_extensions_and_core.sql` | Auth mirror helpers, `allowed_invitations`, `profiles` (max-2-profiles trigger), `user_roles`, `platform_settings`, `subjects`, `chapters` |
| `0002_tests_and_questions.sql` | `tests`, `test_versions`, `test_files`, `questions`, `question_options`, isolated `answer_keys`, isolated `solutions` |
| `0003_rooms_attempts_and_scoring.sql` | `exam_rooms`, `room_participants` (max-2 trigger), `attempts`, `attempt_questions`, `responses` (deadline & monotonic revision trigger), `question_time_events`, `integrity_events`, `results`, `scoring_revisions`, `question_results`, `subject_results` |
| `0004_analytics_mistakes_notifications.sql` | `mistake_notes`, `study_targets`, `scheduled_tests`, `announcements`, `notifications`, `notification_preferences`, `push_subscriptions`, `notification_deliveries`, `user_achievements`, `audit_logs` |
| `0005_functions_and_atomic_rpcs.sql` | `is_authorized_member()`, `is_admin()`, `has_unreleased_shared_attempt()`, `can_view_attempt_result()`, `can_view_question_solution()`, and atomic `set_room_participant_ready()` |
| `0006_rls_and_storage_policies.sql` | Row-Level Security enabled on every table with strict student vs administrator boundaries |
| `0007_upgrade_jobs_pdf_ai_and_indexes.sql` | Composite performance indexes, `pdf_documents`, `pdf_page_regions`, `question_assets`, `processing_jobs`, `generated_question_drafts`, `verification_records`, `export_packages`, `worker_heartbeats`, `provider_usage_logs`, `operational_events` |

## Rollback Procedure

Migration `0007` is strictly additive and non-destructive. Existing examination history, attempts, results, and user profiles are never altered. To roll back `0007` in staging, drop the 10 tables added in `0007` and remove its row from `public.schema_migrations`.

## Free-Tier Backup & Recovery

1. **Logical SQL Dump**: Run weekly `pg_dump "$DATABASE_URL" --format=custom --file=jeeduo-backup-$(date +%F).dump`.
2. **CSV Data Ownership**: Students and administrators can export results, subject performance, mistakes, scoreboard, and chapter analytics anytime from `/settings`.
3. **Recovery**: Restore into a fresh Supabase PostgreSQL instance via `pg_restore --clean --if-exists --dbname="$NEW_DATABASE_URL" jeeduo-backup.dump`.
