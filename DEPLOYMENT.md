# JEE DUO — Vercel Deployment Guide

## 1. Environment Variables (Vercel Project Settings)

Configure the following environment variables in Vercel (Production & Preview):

- **Mandatory**:
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `SUPABASE_SERVICE_ROLE_KEY` (Server-only)
  - `DATABASE_URL` (Supabase Supavisor Transaction Pooler URI)
  - `NEXT_PUBLIC_APP_URL` (e.g., `https://jeeduo.vercel.app`)
  - `JEE_DUO_ADMIN_EMAIL`
  - `JEE_DUO_PARTNER_EMAIL`
  - `JEE_DUO_SESSION_SECRET` (32+ random bytes)
  - `JEE_DUO_LOCAL_ENGINE="false"`
  - `JEE_DUO_SEED_DEV_FIXTURES="false"`
- **Optional Integrations**:
  - `RESEND_API_KEY`, `EMAIL_FROM_ADDRESS`
  - `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
  - `GEMINI_API_KEY` (if using Gemini API in `/admin/paper-generator`)

## 2. Deploy

```bash
npx vercel --prod
```

## 3. Free-Tier Compatibility Notes

- **Vercel Hobby**: Node.js Fluid Compute handles all SSR routes, API routes, and SSE streams within free-tier limits for 2 users.
- **Supabase Free Tier**: 500 MB PostgreSQL, 1 GB private Storage, 200 concurrent Realtime connections — more than sufficient for 2 students.
- **Local Python Worker**: Heavy ReportLab/SymPy/Schemdraw PDF jobs can run locally on Kunal's machine (`python-worker/`); the deployed Vercel app remains 100% available when the worker is offline.
