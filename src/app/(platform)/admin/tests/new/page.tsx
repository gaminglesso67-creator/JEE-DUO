import { requireAdmin } from "@/lib/auth/session";
import { withRlsTransaction } from "@/lib/db/postgres";
import { ExamCreationWizard } from "@/components/admin/exam-wizard";
import type { ChapterRecord, SubjectRecord } from "@/lib/types";

export const metadata = { title: "Create Examination" };

export default async function AdminNewTestPage() {
  const admin = await requireAdmin();
  const syllabus = await withRlsTransaction(admin.id, async (tx) => {
    const subjects = await tx.query<SubjectRecord>(
      `SELECT id, code, name, display_order FROM public.subjects ORDER BY display_order ASC`
    );
    const chapters = await tx.query<ChapterRecord>(
      `SELECT id, subject_id, name, syllabus_unit, display_order FROM public.chapters ORDER BY display_order ASC`
    );
    return { subjects: subjects.rows, chapters: chapters.rows };
  });

  return (
    <ExamCreationWizard
      subjects={syllabus.subjects}
      chapters={syllabus.chapters}
    />
  );
}
