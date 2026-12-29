"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Save,
  Target,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
} from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/feedback-states";
import {
  DEFAULT_CANDIDATE_POPULATION,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
} from "@/lib/engine/percentile";
import type { AuthenticatedUser } from "@/lib/types";
import type { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";

type AnalyticsPayload = Awaited<ReturnType<typeof getDashboardAndAnalyticsData>>;

const BAND_STYLES: Record<
  string,
  { label: string; className: string }
> = {
  critical: {
    label: "Critical (<40%)",
    className: "border-error/45 bg-error/15 text-error",
  },
  weak: {
    label: "Weak (40–59%)",
    className: "border-warning/45 bg-warning/15 text-warning",
  },
  developing: {
    label: "Developing (60–74%)",
    className: "border-accent/40 bg-accent/15 text-accent",
  },
  strong: {
    label: "Strong (75–89%)",
    className: "border-success/40 bg-success/15 text-success",
  },
  mastered: {
    label: "Mastered (90–100%)",
    className: "border-emerald-400/50 bg-emerald-500/20 text-emerald-400",
  },
  insufficient_evidence: {
    label: "Insufficient Sample",
    className: "border-border bg-elevated text-secondary",
  },
};

export function AnalyticsClient({
  viewer,
  data,
}: {
  viewer: AuthenticatedUser;
  data: AnalyticsPayload;
}) {
  const router = useRouter();
  const [selectedUserId, setSelectedUserId] = React.useState<string>(viewer.id);

  // Editable targets state for current viewer
  const myTargets = data.study_targets.filter((t) => t.user_id === viewer.id);
  const [overallTarget, setOverallTarget] = React.useState<number>(
    myTargets.find((t) => t.target_type === "overall")?.target_score ?? 150
  );
  const [physTarget, setPhysTarget] = React.useState<number>(
    myTargets.find((t) => t.subject_code === "physics")?.target_score ?? 60
  );
  const [chemTarget, setChemTarget] = React.useState<number>(
    myTargets.find((t) => t.subject_code === "chemistry")?.target_score ?? 60
  );
  const [mathTarget, setMathTarget] = React.useState<number>(
    myTargets.find((t) => t.subject_code === "mathematics")?.target_score ?? 30
  );
  const [savingTargets, setSavingTargets] = React.useState(false);
  const [targetSavedMsg, setTargetSavedMsg] = React.useState<string | null>(
    null
  );

  const userAttempts = React.useMemo(
    () =>
      data.attempts.filter(
        (a) =>
          a.user_id === selectedUserId &&
          (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
      ),
    [data.attempts, selectedUserId]
  );

  // Score progression + 3-attempt rolling average + negative marks trend
  const progressionSeries = React.useMemo(() => {
    return userAttempts.map((att, idx) => {
      const windowSlice = userAttempts.slice(Math.max(0, idx - 2), idx + 1);
      const rollingPct =
        Math.round(
          (windowSlice.reduce((s, c) => s + c.score_percentage, 0) /
            windowSlice.length) *
            10
        ) / 10;

      return {
        label: `#${idx + 1} ${att.test_title
          .replace(/^\[DEV FIXTURE\]\s*/i, "")
          .slice(0, 14)}`,
        scorePct: att.score_percentage,
        rollingPct,
        accuracy: att.accuracy,
        negativeLost: att.negative_marks_lost,
        elapsedMin: Math.round(att.elapsed_seconds / 60),
        activeMin: Math.round(att.active_question_seconds / 60),
      };
    });
  }, [userAttempts]);

  const heatmap = data.chapter_heatmap_by_user[selectedUserId] ?? [];
  const qStats = data.question_type_stats_by_user[selectedUserId];

  // Target gap calculation on viewer's latest comparable full mock
  const viewerFullMocks = data.attempts.filter(
    (a) =>
      a.user_id === viewer.id &&
      a.test_category === "full_mock" &&
      (a.attempt_type === "initial" || a.attempt_type === "reattempt_full")
  );
  const latestViewerMock =
    viewerFullMocks.length > 0
      ? viewerFullMocks[viewerFullMocks.length - 1]
      : null;

  async function handleSaveTargets(e: React.FormEvent) {
    e.preventDefault();
    setSavingTargets(true);
    setTargetSavedMsg(null);
    try {
      const profRes = await fetch("/api/profile");
      const profData = await profRes.json();
      const subjs: Array<{ id: string; code: string }> =
        profData.subjects ?? [];

      const physId = subjs.find((s) => s.code === "physics")?.id ?? null;
      const chemId = subjs.find((s) => s.code === "chemistry")?.id ?? null;
      const mathId = subjs.find((s) => s.code === "mathematics")?.id ?? null;

      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          study_targets: [
            {
              subject_id: null,
              target_type: "overall",
              target_score: overallTarget,
              maximum_marks: 300,
            },
            ...(physId
              ? [
                  {
                    subject_id: physId,
                    target_type: "subject",
                    target_score: physTarget,
                    maximum_marks: 100,
                  },
                ]
              : []),
            ...(chemId
              ? [
                  {
                    subject_id: chemId,
                    target_type: "subject",
                    target_score: chemTarget,
                    maximum_marks: 100,
                  },
                ]
              : []),
            ...(mathId
              ? [
                  {
                    subject_id: mathId,
                    target_type: "subject",
                    target_score: mathTarget,
                    maximum_marks: 100,
                  },
                ]
              : []),
          ],
        }),
      });
      if (res.ok) {
        setTargetSavedMsg("Preparation targets updated.");
        router.refresh();
      }
    } finally {
      setSavingTargets(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Advanced Performance Analytics</h1>
          <p className="text-sm text-secondary mt-1">
            Rolling progression, negative-mark diagnostics, deduplicated time telemetry, and sample-guarded chapter heatmaps.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data.profiles.map((p) => (
            <Button
              key={p.id}
              type="button"
              size="xs"
              variant={selectedUserId === p.id ? "default" : "outline"}
              onClick={() => setSelectedUserId(p.id)}
            >
              {p.display_name}
            </Button>
          ))}
          <Button asChild variant="secondary" size="xs">
            <a href="/api/export?scope=chapters" download>
              <Download className="h-3.5 w-3.5" />
              Chapters CSV
            </a>
          </Button>
        </div>
      </div>

      {/* Rule-Based Weakness Diagnosis (Section 18) */}
      {selectedUserId === viewer.id ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Transparent Rule-Based Weakness Diagnosis</CardTitle>
            <CardDescription>
              Deterministic findings grounded strictly in recorded examination evidence — never speculative psychological claims.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {data.viewer_diagnosis.length === 0 ? (
              <div className="p-3 rounded-lg bg-elevated/50 border border-border text-xs text-secondary flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-success shrink-0" />
                <span>
                  No critical rule-based weaknesses triggered yet. Complete more full mocks to refine chapter diagnostics.
                </span>
              </div>
            ) : (
              data.viewer_diagnosis.map((d) => (
                <div
                  key={d.code}
                  className="p-3.5 rounded-xl border border-border bg-elevated/40 space-y-1 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground flex items-center gap-1.5">
                      <AlertTriangle
                        className={`h-3.5 w-3.5 ${
                          d.severity === "high" ? "text-error" : "text-warning"
                        }`}
                      />
                      {d.title}
                    </span>
                    <Badge
                      variant={
                        d.severity === "high"
                          ? "error"
                          : d.severity === "medium"
                          ? "warning"
                          : "outline"
                      }
                    >
                      {d.severity}
                    </Badge>
                  </div>
                  <p className="text-secondary">{d.evidence}</p>
                  <p className="text-foreground font-medium">
                    Next Action: {d.recommendedAction}
                  </p>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ) : null}

      {progressionSeries.length === 0 ? (
        <EmptyState
          title="No completed full-paper attempts yet"
          description="Complete a published examination to populate progression charts, negative-mark analytics, and chapter heatmaps."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* Score Progression & Rolling Average */}
          <Card>
            <CardHeader>
              <CardTitle>Score % &amp; 3-Exam Rolling Average</CardTitle>
              <CardDescription>
                Tracks consistency alongside accuracy (%) across comparable papers.
              </CardDescription>
            </CardHeader>
            <CardContent className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={progressionSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: "#A1A1AA" }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: "#A1A1AA" }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111113",
                      borderColor: "#27272A",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="scorePct"
                    name="Score (%)"
                    stroke="#6366F1"
                    strokeWidth={2}
                  />
                  <Line
                    type="monotone"
                    dataKey="rollingPct"
                    name="3-Test Rolling Avg (%)"
                    stroke="#22C55E"
                    strokeWidth={2}
                    strokeDasharray="4 4"
                  />
                  <Line
                    type="monotone"
                    dataKey="accuracy"
                    name="Accuracy (%)"
                    stroke="#F59E0B"
                    strokeWidth={1.75}
                  />
                </LineChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          {/* Negative Marking & Active Time Analytics */}
          <Card>
            <CardHeader>
              <CardTitle>Negative Marks Lost &amp; Time Discipline</CardTitle>
              <CardDescription>
                MCQ Acc: {qStats?.mcq_accuracy ?? 0}% • Numerical Acc:{" "}
                {qStats?.numerical_accuracy ?? 0}% • Avg Correct Time:{" "}
                {qStats?.avg_seconds_correct ?? 0}s vs Incorrect:{" "}
                {qStats?.avg_seconds_incorrect ?? 0}s
              </CardDescription>
            </CardHeader>
            <CardContent className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={progressionSeries}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: "#A1A1AA" }}
                  />
                  <YAxis tick={{ fontSize: 11, fill: "#A1A1AA" }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111113",
                      borderColor: "#27272A",
                      borderRadius: "10px",
                      fontSize: "12px",
                    }}
                  />
                  <Bar
                    dataKey="negativeLost"
                    name="Negative Marks Lost"
                    fill="#EF4444"
                    radius={[4, 4, 0, 0]}
                  />
                  <Bar
                    dataKey="activeMin"
                    name="Active Q Time (min)"
                    fill="#3B82F6"
                    radius={[4, 4, 0, 0]}
                  />
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Chapter-Wise Performance Heatmap (Section 18) */}
      <Card>
        <CardHeader>
          <CardTitle>Chapter-Wise Performance Heatmap</CardTitle>
          <CardDescription>
            Minimum sample threshold:{" "}
            <strong>
              n ≥ {data.settings.heatmap_thresholds?.min_sample_size ?? 5}
            </strong>{" "}
            graded exposures required before assigning Critical / Weak / Developing / Strong / Mastered bands. Untagged items appear explicitly under &ldquo;Unclassified&rdquo;.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {heatmap.length === 0 ? (
            <p className="text-xs text-secondary py-6 text-center">
              No chapter performance records available yet.
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {heatmap.map((ch) => {
                const style =
                  BAND_STYLES[ch.band] ?? BAND_STYLES.insufficient_evidence;
                return (
                  <div
                    key={`${ch.subject_code}-${ch.chapter_name}`}
                    className={`p-3.5 rounded-xl border space-y-1.5 ${style.className}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-semibold text-xs leading-snug">
                        {ch.chapter_name}
                      </div>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full border border-current shrink-0">
                        {style.label}
                      </span>
                    </div>
                    <div className="text-[11px] opacity-85 tabular-nums">
                      {ch.subject_name} • Sample <strong>n = {ch.sampleSize}</strong>{" "}
                      (+{ch.correct} / −{ch.incorrect} / {ch.unattempted}U)
                    </div>
                    <div className="text-xs font-semibold tabular-nums">
                      Accuracy: {ch.accuracy}% • Attempt Rate: {ch.attemptRate}%
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Editable Preparation Targets & Full-Mock Target Gaps (Section 18) */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Target className="h-4 w-4 text-accent" />
            My Configurable Preparation Targets &amp; Full-Mock Gap
          </CardTitle>
          <CardDescription>
            Initial suggested targets: Physics 60/100, Chemistry 60/100, Mathematics 30/100, Overall 150/300. Independently editable by each student.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {targetSavedMsg ? (
            <div className="p-2.5 rounded-lg border border-success/40 bg-success/10 text-success text-xs">
              {targetSavedMsg}
            </div>
          ) : null}

          <form
            onSubmit={handleSaveTargets}
            className="grid grid-cols-2 sm:grid-cols-5 gap-3 items-end"
          >
            <div>
              <Label>Physics (/100)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                value={physTarget}
                onChange={(e) => setPhysTarget(Number(e.target.value))}
              />
            </div>
            <div>
              <Label>Chemistry (/100)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                value={chemTarget}
                onChange={(e) => setChemTarget(Number(e.target.value))}
              />
            </div>
            <div>
              <Label>Mathematics (/100)</Label>
              <Input
                type="number"
                min={0}
                max={100}
                value={mathTarget}
                onChange={(e) => setMathTarget(Number(e.target.value))}
              />
            </div>
            <div>
              <Label>Overall (/300)</Label>
              <Input
                type="number"
                min={0}
                max={300}
                value={overallTarget}
                onChange={(e) => setOverallTarget(Number(e.target.value))}
              />
            </div>
            <Button type="submit" size="sm" disabled={savingTargets}>
              <Save className="h-3.5 w-3.5" />
              {savingTargets ? "Saving..." : "Update Targets"}
            </Button>
          </form>

          {latestViewerMock ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 text-xs tabular-nums">
              {[
                {
                  label: "Overall (/300)",
                  actual: latestViewerMock.total_score,
                  target: overallTarget,
                },
                {
                  label: "Physics (/100)",
                  actual:
                    latestViewerMock.subjects.find(
                      (s) => s.subject_code === "physics"
                    )?.score ?? 0,
                  target: physTarget,
                },
                {
                  label: "Chemistry (/100)",
                  actual:
                    latestViewerMock.subjects.find(
                      (s) => s.subject_code === "chemistry"
                    )?.score ?? 0,
                  target: chemTarget,
                },
                {
                  label: "Mathematics (/100)",
                  actual:
                    latestViewerMock.subjects.find(
                      (s) => s.subject_code === "mathematics"
                    )?.score ?? 0,
                  target: mathTarget,
                },
              ].map((g) => {
                const delta = g.actual - g.target;
                return (
                  <div
                    key={g.label}
                    className="p-3 rounded-lg bg-elevated/60 border border-border"
                  >
                    <div className="text-secondary">{g.label}</div>
                    <div className="font-semibold text-sm mt-0.5">
                      Actual {g.actual} vs Target {g.target}
                    </div>
                    <div
                      className={
                        delta >= 0 ? "text-success mt-0.5" : "text-warning mt-0.5"
                      }
                    >
                      {delta >= 0
                        ? `+${delta} above target`
                        : `${delta} marks gap`}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="text-xs text-muted">
              Complete a comparable full-syllabus mock to view live target gaps.
            </p>
          )}
        </CardContent>
      </Card>

      {/* Estimated JEE Main Percentile & AIR Progression (Dual-Student) */}
      {(() => {
        const kunalProf = data.profiles.find((p) => p.student_slug === "kunal");
        const vaishProf = data.profiles.find((p) => p.student_slug === "vaishnavi");
        const eligibleMocks = data.attempts.filter(
          (a) =>
            a.test_category === "full_mock" &&
            a.estimated_percentile !== null &&
            a.estimated_percentile !== undefined
        );
        const series = eligibleMocks.map((a, idx) => ({
          label: `${a.test_title.slice(0, 14)} #${idx + 1}`,
          kunalPercentile:
            a.user_id === kunalProf?.id ? a.estimated_percentile : null,
          vaishPercentile:
            a.user_id === vaishProf?.id ? a.estimated_percentile : null,
          kunalAir: a.user_id === kunalProf?.id ? a.estimated_air : null,
          vaishAir: a.user_id === vaishProf?.id ? a.estimated_air : null,
        }));

        if (series.length === 0) return null;

        return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Estimated Percentile Progression
                </CardTitle>
                <CardDescription>
                  Full-syllabus mock estimated percentile trend for Kunal &amp; Vaishnavi.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} />
                      <Tooltip
                        formatter={(val) =>
                          typeof val === "number"
                            ? `${formatPercentile(val)} %ile`
                            : "—"
                        }
                      />
                      <Line
                        type="monotone"
                        dataKey="kunalPercentile"
                        name="Kunal"
                        stroke="#3B82F6"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="vaishPercentile"
                        name="Vaishnavi"
                        stroke="#EC4899"
                        strokeWidth={2}
                        connectNulls
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-[11px] text-secondary">
                  {getPercentileDisclosureText(
                    data.student_cards[0]?.assumed_candidate_population ??
                      DEFAULT_CANDIDATE_POPULATION
                  )}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Estimated AIR Progression (Rank 1 at Top)
                </CardTitle>
                <CardDescription>
                  Vertical axis is reversed so improvement toward AIR 1 trends upward.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#27272A" />
                      <XAxis dataKey="label" tick={{ fontSize: 11 }} />
                      <YAxis
                        reversed
                        tick={{ fontSize: 11 }}
                        tickFormatter={(v) => formatIndianNumber(Number(v))}
                      />
                      <Tooltip
                        formatter={(val) =>
                          typeof val === "number"
                            ? `AIR ${formatIndianNumber(val)}`
                            : "—"
                        }
                      />
                      <Line
                        type="monotone"
                        dataKey="kunalAir"
                        name="Kunal"
                        stroke="#3B82F6"
                        strokeWidth={2}
                        connectNulls
                      />
                      <Line
                        type="monotone"
                        dataKey="vaishAir"
                        name="Vaishnavi"
                        stroke="#EC4899"
                        strokeWidth={2}
                        connectNulls
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-[11px] text-secondary">
                  {getPercentileDisclosureText(
                    data.student_cards[0]?.assumed_candidate_population ??
                      DEFAULT_CANDIDATE_POPULATION
                  )}
                </p>
              </CardContent>
            </Card>
          </div>
        );
      })()}
    </div>
  );
}
