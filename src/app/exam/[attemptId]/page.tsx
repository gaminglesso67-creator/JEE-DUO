import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { getActiveExamSession } from "@/lib/services/exam-service";
import { CbtExamInterface } from "@/components/exam/cbt-interface";

export const metadata = { title: "CBT Examination" };

export default async function ActiveExamPage({
  params,
}: {
  params: Promise<{ attemptId: string }>;
}) {
  const user = await requireUser();
  const { attemptId } = await params;

  const session = await getActiveExamSession({
    userId: user.id,
    attemptId,
  }).catch(() => null);

  if (!session) {
    redirect("/tests");
  }

  if (session.attempt.status !== "in_progress") {
    redirect(`/results/${attemptId}`);
  }

  return <CbtExamInterface user={user} initialSession={session} />;
}
