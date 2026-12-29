# JEE DUO — Production Bug Fix Report

## 1. Original Production Errors (`https://jee-duo.vercel.app/admin/tests/new`)
- **Error A (`EROFS: read-only file system, mkdir '/var/task/.local-data'`)**: `uploadPrivateObject()` in `src/lib/storage/private-storage.ts` fell back to local filesystem writes under `process.cwd()/.local-data` when Supabase Storage was not configured or a bucket was missing.
- **Error B & C (Answer-Key Extraction Failure)**: `parseAnswerKeyInput()` in `src/lib/services/admin-service.ts` required a punctuation delimiter immediately after the question number, failing on JEE DUO structured PDF tables (`Q001 MCQ A 4 -1` and multi-line PDF cells), 5-column CSV (`question_id,type,correct_answer,marks,negative_marks`), JSON `question_id`, Unicode minus signs (`−`), and subject-separated numbering resets.
- **Error D (False Green Success Notification)**: `src/components/admin/exam-wizard.tsx` displayed a green success banner (`"Mapped 0 answer key entries. Review warnings before publishing."`) even when 0 entries were mapped.
- **Error E (Mobile Layout Overflow)**: `<main>` in `src/components/layout/app-shell.tsx` lacked top breathing room and `overflow-x-hidden` on narrow viewports.

## 2. Root Causes & Code Fixes
- **[src/lib/storage/private-storage.ts](file:///c:/Users/Lesso/Documents/JEE%20DUO/src/lib/storage/private-storage.ts)**:
  - Auto-provisions missing private Supabase Storage buckets (`createBucket(..., { public: false })`) on first upload.
  - Explicitly blocks local filesystem writes when `VERCEL=1` or `NODE_ENV=production`, returning a clear configuration error instead of attempting `mkdir /var/task/.local-data`.
- **[src/lib/services/admin-service.ts](file:///c:/Users/Lesso/Documents/JEE%20DUO/src/lib/services/admin-service.ts)**:
  - Rebuilt `parseAnswerKeyInput()` to support structured `Q001 MCQ A 4 -1` rows, multi-line PDF table cells, 5-column CSV, JSON `question_id`, subject-separated numbering resets (`Physics` 1–25, `Chemistry` 26–50, `Mathematics` 51–75), Unicode minus signs, and metadata header filtering.
- **[src/components/admin/exam-wizard.tsx](file:///c:/Users/Lesso/Documents/JEE%20DUO/src/components/admin/exam-wizard.tsx)**:
  - Zero mapped entries now trigger a red error banner (`"Answer-key extraction failed. No valid question-answer pairs were detected."`).
  - Partial mappings display an amber warning banner with exact counts.
  - Key lookup uses canonical `q.question_number` instead of array index.
- **[src/components/layout/app-shell.tsx](file:///c:/Users/Lesso/Documents/JEE%20DUO/src/components/layout/app-shell.tsx)**:
  - Added mobile top padding and `overflow-x-hidden` on `<main>` to prevent header overlap and horizontal page overflow.

## 3. Automated Test Verification
- Added [tests/unit/answer-key-parser-and-storage.test.ts](file:///c:/Users/Lesso/Documents/JEE%20DUO/tests/unit/answer-key-parser-and-storage.test.ts) covering structured PDF tables, multi-line cells, 5-column CSV, JSON `question_id`, subject numbering resets, and full 75-question answer-key mapping.
- All unit & integration tests verified via `npm test` and production build verified via `npm run build` before pushing to `main` for Vercel deployment.
