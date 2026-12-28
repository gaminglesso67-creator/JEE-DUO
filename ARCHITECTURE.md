# JEE DUO — System Architecture

JEE DUO is separated into four logical systems:

1. **Core Web Application (`src/app/(platform)/`)**: Authentication (`src/proxy.ts` + `src/lib/auth/session.ts`), Dashboard, Examination Library, Scoreboard, Analytics, Mistake Notebook, Revision, Calendar, Notifications, Profile, Settings, and Administration.
2. **Instant CBT Examination Engine (`src/app/exam/[attemptId]/`, `src/components/exam/`)**:
   - Isolated `ExamTimer` component preventing full-page 1Hz re-renders.
   - Optimistic local response updates backed by scoped IndexedDB (`src/lib/offline/response-queue.ts`) and monotonic `revision_number` server sync.
   - Nearby question image prefetching (`prev 2 / next 3`) and dynamic code-split PDF.js viewer.
   - Atomic shared rooms (`set_room_participant_ready`) with sanitized live partner progress.
3. **Fault-Tolerant Visual PDF Ingestion (`src/lib/pdf/`, `src/components/pdf/`)**:
   - 4-level fallback hierarchy: Level 1 `[Q001] [MCQ] ... [END_Q001]` structured parser → Level 2 ordinary PDF detection → Level 3 interactive `VisualRegionEditor` with lossless PNG cropping → Level 4 Original PDF split-screen mode.
4. **AI Paper Generator & Deterministic Document Production (`src/lib/paper-generator/`, `python-worker/`)**:
   - 6 logical agents (Architect, Generator, Independent Verifier, Diagram Specialist, Format Validator, Document Controller).
   - Persistent `processing_jobs` & `generated_question_drafts` tables with direct structured draft import into JEE DUO.
