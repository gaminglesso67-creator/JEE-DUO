# JEE DUO — Complete Setup Guide

## 1. Create a Supabase Project (Free Tier)

1. Sign in to [Supabase](https://supabase.com) and create a new project in the `ap-south-1` (Mumbai) region for lowest latency in India.
2. Copy the following values from **Project Settings → API** and **Project Settings → Database**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY` (server-only — never expose via `NEXT_PUBLIC_*`)
   - `DATABASE_URL` (Transaction Pooler URI)

## 2. Apply Versioned Database Migrations

Apply all SQL migrations in `supabase/migrations/` in lexical order (`0001` through `0007`) via Supabase CLI or `psql`:

```bash
supabase link --project-ref <your-project-ref>
supabase db push
```

## 3. Configure Private Storage Buckets

In **Supabase Dashboard → Storage**, create **5 private buckets** (Public = OFF):
- `exam-papers`
- `answer-keys`
- `solutions`
- `question-assets`
- `avatars`

## 4. Configure Invitation-Only Authentication & Roles

1. In **Supabase Dashboard → Authentication → Providers → Email**, disable open public sign-ups (`Allow new users to sign up = OFF` if provisioning via admin API, or let JEE DUO's `/api/auth/activate` route validate against `public.allowed_invitations`).
2. Set `JEE_DUO_ADMIN_EMAIL` (Kunal Phogat) and `JEE_DUO_PARTNER_EMAIL` (Vaishnavi Jawak) in `.env.local` and Vercel Environment Variables.
3. Visit `/login` → **Activate Invite** to set each student's password. Administrator permissions are assigned strictly in `public.user_roles` (`role = 'admin'`).

## 5. Configure Optional Notifications

- **Browser Web Push**: Generate free VAPID keys with `npx web-push generate-vapid-keys` and set `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
- **Transactional Email (Resend Free Tier)**: Create a Resend API key, verify a sender domain, and set `RESEND_API_KEY` and `EMAIL_FROM_ADDRESS`. When omitted, JEE DUO gracefully retains full in-app notifications.

## 6. Run Locally

Copy `.env.example` to `.env.local`, fill in your values, and run:

```bash
npm install
npm run dev
```

## 7. Run Automated Tests

```bash
npm run typecheck
npm run lint
npm test
npm run test:e2e
```
