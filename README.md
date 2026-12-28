# JEE DUO

> **Two minds. One mission.**
> Private Collaborative JEE Main CBT Examination, Performance Analytics, Visual PDF Ingestion, and AI-Assisted Paper Generation Platform for **Kunal Phogat** (Administrator & Student) and **Vaishnavi Jawak** (Student).

## Core Capabilities

- **Invitation-Only Private Access**: Strictly limited to 2 authorized accounts enforced by PostgreSQL triggers, Row-Level Security (RLS), and server-side RBAC.
- **NTA-Style CBT Engine (`/exam/[attemptId]`)**:
  - 5-state NTA Question Palette (`Not visited`, `Not answered`, `Answered`, `Marked for review`, `Answered & marked for review`).
  - Isolated server-authoritative `ExamTimer` (zero full-page re-renders per second) with 30/15/5/1-minute warnings and lazy server auto-finalisation.
  - IndexedDB scoped offline response queue with monotonic `revision_number` reconciliation.
  - Both **Mode A (Structured CBT with KaTeX)** and **Mode B (Split-Screen Original PDF)**.
- **Collaborative Shared Examination Rooms (`/rooms`, `/rooms/[roomId]`)**:
  - Live waiting lobby, independent readiness confirmation, atomic 5-second server-controlled countdown creating synchronized attempts with identical `start_at` and `expires_at`.
  - Sanitized live partner progress (attempted count & submission status only — zero answer or score leakage).
  - Server-enforced dual-completion result release.
- **Deterministic JEE Main Marking & Analytics**:
  - Default `+4 / −1 / 0` across MCQs and Numerical-value questions, configurable per examination version, supporting exact/rounded/tolerance numerical rules and dropped-question policies.
  - Immutable reattempts (`Full`, `Incorrect-only`, `Unattempted-only`, `Combined`), comparable dual-line progress graphs, sample-size-guarded chapter heatmaps, Mistake Notebook, Spaced-Repetition Revision (`Day 1 → 3 → 7 → 14`), IST Calendar, 3-channel Notifications, and CSV Exports.
- **Fault-Tolerant Visual PDF Ingestion & AI Paper Generator (`/admin/tests/new`, `/admin/paper-generator`)**:
  - 4-level PDF extraction fallback (`[Q001] [MCQ] ... [END_Q001]` structured parser, ordinary PDF boundary detection, interactive `VisualRegionEditor` with lossless PNG cropping, and Original PDF split-screen mode).
  - Multi-agent AI Paper Generator (Original, PYQ Conversion, Hybrid, and Weakness-Targeted modes), deterministic SVG/Schemdraw/Matplotlib/RDKit diagrams, independent verification, complete ZIP package export, and direct structured Draft Import into JEE DUO.

## Quick Start (Local Development)

```bash
npm install
npm run dev
```

Open `http://localhost:3000/login`. In local development without cloud Supabase credentials, JEE DUO runs against an embedded PostgreSQL 16 (`@electric-sql/pglite`) engine executing the exact same `supabase/migrations/*.sql` schema and RLS policies.

See [SETUP.md](./SETUP.md) for full Supabase Cloud, Resend, Web Push VAPID, Python Worker, and Vercel deployment instructions.
