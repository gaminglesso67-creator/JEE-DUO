# JEE DUO — Security & Privacy Architecture

## Row-Level Security (RLS) Enforcement

Every table in the `public` schema has `ENABLE ROW LEVEL SECURITY` active:
- **2-User Private Gate**: `allowed_invitations` and `trg_enforce_max_two_profiles` prevent public registration and cap profiles to 2 accounts.
- **Role Immutability**: `user_roles` has no `INSERT`/`UPDATE`/`DELETE` policy for `authenticated` users. `/api/profile` explicitly rejects any payload containing `role`, `roles`, or `isAdmin` with `403`.
- **Answer Key & Solution Isolation**: `answer_keys` and `solutions` are stored in separate tables gated by `public.can_view_question_solution(question_id)`. Students receive `0` rows before authorized result release, and even prior independent attempts on the same `test_version_id` are sealed while participating in an unreleased shared room.
- **Score Integrity**: `results`, `question_results`, `subject_results`, and `scoring_revisions` have no client write policies; scores are calculated deterministically on the server inside `service_role` transactions.
- **Private Mistake Notes**: `mistake_notes` are readable only by their owner unless explicitly toggled to `shared_status = 'shared'`.
- **Private Storage**: All uploaded PDFs, answer keys, diagrams, and avatars reside in private buckets served via short-lived HMAC/Supabase signed URLs.

## Untrusted Asset & AI Hardening

- **SVG Sanitization (`src/lib/security/sanitize.ts`)**: Strips `<script>`, `<foreignObject>`, `<iframe>`, `on*` event handlers, and external `href`/`xlink:href` URLs.
- **ZIP Import Validation**: Rejects `..` path traversal, absolute paths, and non-whitelisted file extensions.
- **Prompt Injection Defense**: Uploaded PDF text is wrapped in `<UNTRUSTED_SOURCE_DOCUMENT_DATA>` delimiters before AI processing.
- **Admin Disclosure**: Because the administrator uploads and verifies answer keys, the platform does not claim that an administrator taking an exam is independently isolated from prior knowledge of keys they uploaded.
