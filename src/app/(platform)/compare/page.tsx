import { requireUser } from "@/lib/auth/session";
import { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/feedback-states";

export const metadata = { title: "Head-to-Head Comparison" };

export default async function ComparePage() {
  const user = await requireUser();
  const data = await getDashboardAndAnalyticsData(user.id);

  const kunal =
    data.profiles.find((p) => p.student_slug === "kunal") ?? data.profiles[0];
  const vaish =
    data.profiles.find((p) => p.student_slug === "vaishnavi") ??
    data.profiles.find((p) => p.id !== kunal?.id);

  const computeSubjectAvg = (
    userId: string | undefined,
    subjectCode: "physics" | "chemistry" | "mathematics"
  ) => {
    if (!userId) return { avgPct: 0, avgAcc: 0, negAvg: 0 };
    const comparable = data.attempts.filter(
      (a) =>
        a.user_id === userId &&
        (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
    );
    const items = comparable
      .map((a) => a.subjects.find((s) => s.subject_code === subjectCode))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
    if (items.length === 0) return { avgPct: 0, avgAcc: 0, negAvg: 0 };
    const avgPct =
      items.reduce(
        (acc, s) =>
          acc + (s.maximum_marks > 0 ? (s.score / s.maximum_marks) * 100 : 0),
        0
      ) / items.length;
    const avgAcc =
      items.reduce((acc, s) => acc + s.accuracy, 0) / items.length;
    const negAvg =
      items.reduce((acc, s) => acc + s.negative_marks_lost, 0) / items.length;
    return {
      avgPct: Math.round(avgPct * 10) / 10,
      avgAcc: Math.round(avgAcc * 10) / 10,
      negAvg: Math.round(negAvg * 10) / 10,
    };
  };

  const kQStats = kunal ? data.question_type_stats_by_user[kunal.id] : null;
  const vQStats = vaish ? data.question_type_stats_by_user[vaish.id] : null;

  // Build merged verified chapter comparison table
  const kChaps = kunal
    ? (data.chapter_heatmap_by_user[kunal.id] ?? []).filter(
        (c) => c.is_verified_tag
      )
    : [];
  const vChaps = vaish
    ? (data.chapter_heatmap_by_user[vaish.id] ?? []).filter(
        (c) => c.is_verified_tag
      )
    : [];

  const allChapKeys = new Set([
    ...kChaps.map((c) => `${c.subject_name}::${c.chapter_name}`),
    ...vChaps.map((c) => `${c.subject_name}::${c.chapter_name}`),
  ]);

  const chapterComparisons = Array.from(allChapKeys).map((key) => {
    const [subjectName, chapterName] = key.split("::");
    const kc = kChaps.find(
      (c) => c.subject_name === subjectName && c.chapter_name === chapterName
    );
    const vc = vChaps.find(
      (c) => c.subject_name === subjectName && c.chapter_name === chapterName
    );
    return {
      subjectName,
      chapterName,
      kAcc: kc ? kc.accuracy : null,
      kN: kc ? kc.sampleSize : 0,
      vAcc: vc ? vc.accuracy : null,
      vN: vc ? vc.sampleSize : 0,
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="type-page-title">Deep Performance Comparison</h1>
        <p className="text-sm text-secondary mt-1">
          Side-by-side subject, question-type, timing, and verified chapter comparison between{" "}
          {kunal?.display_name ?? "Kunal"} and{" "}
          {vaish?.display_name ?? "Vaishnavi"}.
        </p>
      </div>

      {data.attempts.length === 0 ? (
        <EmptyState
          title="No released attempts available to compare yet"
          description="Once either student completes a published examination, subject and chapter comparisons populate automatically."
        />
      ) : (
        <>
          {/* Subject Comparison Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {(
              [
                { code: "physics", label: "Physics" },
                { code: "chemistry", label: "Chemistry" },
                { code: "mathematics", label: "Mathematics" },
              ] as const
            ).map((subj) => {
              const ks = computeSubjectAvg(kunal?.id, subj.code);
              const vs = computeSubjectAvg(vaish?.id, subj.code);
              return (
                <Card key={subj.code}>
                  <CardHeader className="pb-3">
                    <CardTitle>{subj.label} Comparison</CardTitle>
                    <CardDescription>
                      Normalized score %, accuracy &amp; avg negative marks
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs tabular-nums">
                    <div className="p-3 rounded-lg border border-kunal/30 bg-kunal/10 flex justify-between">
                      <span className="font-medium">
                        {kunal?.display_name.split(" ")[0] ?? "Kunal"}
                      </span>
                      <span>
                        <strong>{ks.avgPct}%</strong> score • {ks.avgAcc}% acc • −
                        {ks.negAvg}M
                      </span>
                    </div>
                    <div className="p-3 rounded-lg border border-vaishnavi/30 bg-vaishnavi/10 flex justify-between">
                      <span className="font-medium">
                        {vaish?.display_name.split(" ")[0] ?? "Vaishnavi"}
                      </span>
                      <span>
                        <strong>{vs.avgPct}%</strong> score • {vs.avgAcc}% acc • −
                        {vs.negAvg}M
                      </span>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* MCQ vs Numerical & Active Question Timing */}
          <Card>
            <CardHeader>
              <CardTitle>Question Type &amp; Active Problem-Solving Speed</CardTitle>
              <CardDescription>
                Section A (MCQ) vs Section B (Numerical) accuracy and average deduplicated active time per question.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs tabular-nums">
              {[
                { prof: kunal, st: kQStats, variant: "kunal" as const },
                { prof: vaish, st: vQStats, variant: "vaishnavi" as const },
              ].map((item, idx) => (
                <div
                  key={item.prof?.id ?? idx}
                  className="p-4 rounded-xl border border-border bg-elevated/35 space-y-2"
                >
                  <Badge variant={item.variant}>
                    {item.prof?.display_name ?? "Student"}
                  </Badge>
                  <div className="flex justify-between pt-1">
                    <span className="text-secondary">MCQ Accuracy</span>
                    <strong>{item.st?.mcq_accuracy ?? 0}%</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-secondary">Numerical Value Accuracy</span>
                    <strong>{item.st?.numerical_accuracy ?? 0}%</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-secondary">Avg Time (Correct Q)</span>
                    <span>{item.st?.avg_seconds_correct ?? 0}s</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-secondary">Avg Time (Incorrect Q)</span>
                    <span>{item.st?.avg_seconds_incorrect ?? 0}s</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Verified Chapter-by-Chapter Comparison */}
          <Card>
            <CardHeader>
              <CardTitle>Verified Chapter-Level Accuracy Comparison</CardTitle>
              <CardDescription>
                Shows accuracy percentage and total questions seen in each chapter across completed attempts.
              </CardDescription>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead className="bg-elevated text-secondary border-b border-border">
                  <tr>
                    <th className="p-2.5 text-left">Subject</th>
                    <th className="p-2.5 text-left">Verified Chapter</th>
                    <th className="p-2.5 text-left">
                      {kunal?.display_name.split(" ")[0] ?? "Kunal"} Accuracy (Questions)
                    </th>
                    <th className="p-2.5 text-left">
                      {vaish?.display_name.split(" ")[0] ?? "Vaishnavi"} Accuracy (Questions)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {chapterComparisons.map((c) => (
                    <tr key={`${c.subjectName}-${c.chapterName}`}>
                      <td className="p-2.5 text-secondary">{c.subjectName}</td>
                      <td className="p-2.5 font-medium">{c.chapterName}</td>
                      <td className="p-2.5 text-kunal">
                        {c.kAcc !== null ? `${c.kAcc}% (${c.kN} Qs)` : "—"}
                      </td>
                      <td className="p-2.5 text-vaishnavi">
                        {c.vAcc !== null ? `${c.vAcc}% (${c.vN} Qs)` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
