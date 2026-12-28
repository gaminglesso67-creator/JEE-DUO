"use client";

import * as React from "react";
import Link from "next/link";
import {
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
  Award,
  BookOpen,
  Calendar,
  Flame,
  Megaphone,
  RefreshCcw,
  Swords,
  TrendingUp,
  Users,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  SelectField,
} from "@/components/ui/primitives";
import {
  DEFAULT_CANDIDATE_POPULATION,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
} from "@/lib/engine/percentile";
import { EmptyState } from "@/components/ui/feedback-states";
import { formatDurationHuman, formatISTDate, formatISTDateTime } from "@/lib/utils";
import type { AuthenticatedUser } from "@/lib/types";
import type { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";

type DashboardPayload = Awaited<ReturnType<typeof getDashboardAndAnalyticsData>>;

export function DashboardClient({
  viewer,
  data,
  adminAccessDenied,
}: {
  viewer: AuthenticatedUser;
  data: DashboardPayload;
  adminAccessDenied?: boolean;
}) {
  // Dual-line graph controls (Section 6)
  const [showKunal, setShowKunal] = React.useState(true);
  const [showVaishnavi, setShowVaishnavi] = React.useState(true);
  const [categoryFilter, setCategoryFilter] = React.useState<
    "full_mock" | "subject_test" | "chapter_test" | "all_normalized"
  >("full_mock");
  const [subjectFilter, setSubjectFilter] = React.useState<
    "overall" | "physics" | "chemistry" | "mathematics"
  >("overall");
  const [attemptScope, setAttemptScope] = React.useState<"first" | "all_comparable">(
    "first"
  );
  const [dateRange, setDateRange] = React.useState<"all" | "30d" | "7d">("all");

  const kunalProfile =
    data.profiles.find((p) => p.student_slug === "kunal") ?? data.profiles[0];
  const vaishProfile =
    data.profiles.find((p) => p.student_slug === "vaishnavi") ??
    data.profiles.find((p) => p.id !== kunalProfile?.id);

  const [mountNowMs] = React.useState(() => Date.now());

  // Build comparable dual-line chart points (NEVER mixing raw scores of different max marks!)
  const chartModel = React.useMemo(() => {
    const minMs =
      dateRange === "7d"
        ? mountNowMs - 7 * 86_400_000
        : dateRange === "30d"
        ? mountNowMs - 30 * 86_400_000
        : 0;

    // Exclude subset seen-question practice from comparable trend graph
    const eligible = data.attempts.filter((a) => {
      if (
        a.attempt_type !== "initial" &&
        a.attempt_type !== "reattempt_full"
      ) {
        return false;
      }
      if (attemptScope === "first" && a.attempt_number !== 1) {
        return false;
      }
      if (
        categoryFilter !== "all_normalized" &&
        a.test_category !== categoryFilter
      ) {
        return false;
      }
      if (new Date(a.submitted_at).getTime() < minMs) {
        return false;
      }
      return true;
    });

    const distinctMaxMarks = new Set(eligible.map((e) => e.maximum_marks));
    const usePercentage =
      categoryFilter === "all_normalized" || distinctMaxMarks.size > 1;

    // Group by test_version + attempt_number so simultaneous/comparable exams align on X-axis
    const groups = new Map<
      string,
      {
        label: string;
        sortTime: number;
        kunalVal: number | null;
        vaishnaviVal: number | null;
      }
    >();

    for (const att of eligible) {
      const key =
        attemptScope === "first"
          ? att.test_id
          : `${att.test_id}:#${att.attempt_number}`;

      let metricVal: number | null = null;
      if (subjectFilter === "overall") {
        metricVal = usePercentage ? att.score_percentage : att.total_score;
      } else {
        const sub = att.subjects.find((s) => s.subject_code === subjectFilter);
        if (sub) {
          metricVal = usePercentage
            ? sub.maximum_marks > 0
              ? Math.round((sub.score / sub.maximum_marks) * 1000) / 10
              : 0
            : sub.score;
        }
      }

      if (metricVal === null) continue;

      const cur = groups.get(key) ?? {
        label:
          att.test_title.replace(/^\[DEV FIXTURE\]\s*/i, "").slice(0, 22) +
          (attemptScope === "all_comparable" ? ` (#${att.attempt_number})` : ""),
        sortTime: new Date(att.submitted_at).getTime(),
        kunalVal: null,
        vaishnaviVal: null,
      };
      cur.sortTime = Math.min(cur.sortTime, new Date(att.submitted_at).getTime());

      if (kunalProfile && att.user_id === kunalProfile.id) {
        cur.kunalVal = metricVal;
      } else if (vaishProfile && att.user_id === vaishProfile.id) {
        cur.vaishnaviVal = metricVal;
      }
      groups.set(key, cur);
    }

    const points = Array.from(groups.values()).sort(
      (a, b) => a.sortTime - b.sortTime
    );

    const yAxisLabel = usePercentage
      ? "% of Maximum Marks"
      : subjectFilter !== "overall"
      ? "Subject Marks"
      : `Raw Score (/${Array.from(distinctMaxMarks)[0] ?? 300})`;

    return { points, usePercentage, yAxisLabel };
  }, [
    data.attempts,
    attemptScope,
    categoryFilter,
    subjectFilter,
    dateRange,
    mountNowMs,
    kunalProfile,
    vaishProfile,
  ]);

  const recentResults = [...data.attempts].reverse().slice(0, 6);

  return (
    <div className="space-y-6">
      {adminAccessDenied ? (
        <div
          role="alert"
          data-testid="admin-denied-banner"
          className="p-3.5 rounded-xl border border-error/40 bg-error/10 text-error text-xs flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Access Denied: Administrative test management is restricted to authorised administrators.
          </span>
        </div>
      ) : null}

      {/* Active Shared Examination Room Banner */}
      {data.active_rooms.length > 0 ? (
        <Card className="border-accent/45 bg-accent/10">
          <CardContent className="p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Users className="h-5 w-5 text-accent shrink-0" />
              <div>
                <div className="font-semibold text-sm">
                  Active Shared Room: {data.active_rooms[0].test_title} (
                  {data.active_rooms[0].room_code})
                </div>
                <div className="text-xs text-secondary capitalize">
                  Status: {data.active_rooms[0].status.replace(/_/g, " ")}
                </div>
              </div>
            </div>
            <Button asChild size="sm">
              <Link href={`/rooms/${data.active_rooms[0].id}`}>
                Open Shared Room
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      {/* Side-by-Side Student Performance Overview Cards (Section 6) */}
      <section aria-label="Student performance overview">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h1 className="type-page-title">Preparation Overview</h1>
            <p className="text-xs text-secondary">
              Transparent side-by-side readiness across completed JEE Main assessments.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Button asChild variant="secondary" size="sm">
              <Link href="/rooms">
                <Users className="h-3.5 w-3.5" />
                Shared Room
              </Link>
            </Button>
            <Button asChild size="sm">
              <Link href="/tests">
                <BookOpen className="h-3.5 w-3.5" />
                Take Exam
              </Link>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {data.student_cards.map((card) => {
            const isKunal = card.student_slug === "kunal";
            return (
              <Card
                key={card.user_id}
                className={
                  isKunal ? "border-kunal/35" : "border-vaishnavi/35"
                }
              >
                <CardHeader className="pb-3 flex flex-row items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`h-9 w-9 rounded-full text-sm font-bold text-white flex items-center justify-center ${
                        isKunal ? "bg-kunal" : "bg-vaishnavi"
                      }`}
                    >
                      {card.display_name.slice(0, 1)}
                    </div>
                    <div>
                      <CardTitle>{card.display_name}</CardTitle>
                      <CardDescription>
                        {card.weekly_attempt_count} exam(s) this week •{" "}
                        {card.unique_tests_completed} unique tests completed
                      </CardDescription>
                    </div>
                  </div>
                  <Badge variant={isKunal ? "kunal" : "vaishnavi"}>
                    <Flame className="h-3 w-3" />
                    {card.current_streak}d streak
                  </Badge>
                </CardHeader>

                <CardContent className="grid grid-cols-3 gap-2.5 text-xs tabular-nums">
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Latest Full Mock</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.latest_full_mock_score !== null
                        ? `${card.latest_full_mock_score}/${card.latest_full_mock_max}`
                        : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Personal Best</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.personal_best_full_mock !== null
                        ? `${card.personal_best_full_mock}/300`
                        : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Avg Full Mock</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.average_full_mock_score !== null
                        ? `${card.average_full_mock_score}`
                        : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Overall Accuracy</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.total_completed_attempts > 0
                        ? `${card.overall_accuracy}%`
                        : "—"}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Total Attempts</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.total_completed_attempts}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                    <div className="text-secondary">Exam Time</div>
                    <div className="text-base font-semibold mt-0.5">
                      {card.total_exam_time_seconds > 0
                        ? formatDurationHuman(card.total_exam_time_seconds)
                        : "0m"}
                    </div>
                  </div>
                  <div className="col-span-3 p-2.5 rounded-lg bg-elevated/40 border border-border flex items-center justify-between">
                    <span className="text-secondary">Highest Subject Score</span>
                    <strong>
                      {card.highest_subject
                        ? `${card.highest_subject.subject_name}: ${card.highest_subject.score}/${card.highest_subject.maximum_marks}`
                        : "No completed mock yet"}
                    </strong>
                  </div>

                  {/* Estimated JEE Main Percentile & AIR Summary */}
                  <div className="col-span-3 pt-2 border-t border-border grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div>
                      <div className="text-[11px] text-secondary">Est. %ile (Latest)</div>
                      <div className="font-semibold tabular-nums">
                        {formatPercentile(card.latest_estimated_percentile)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-secondary">Best %ile (Fresh)</div>
                      <div className="font-semibold tabular-nums">
                        {formatPercentile(card.best_estimated_percentile)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-secondary">Est. AIR (Latest)</div>
                      <div className="font-semibold tabular-nums">
                        {card.latest_estimated_air !== null
                          ? formatIndianNumber(card.latest_estimated_air)
                          : "—"}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-secondary">Best AIR (Fresh)</div>
                      <div className="font-semibold tabular-nums">
                        {card.best_estimated_air !== null
                          ? formatIndianNumber(card.best_estimated_air)
                          : "—"}
                      </div>
                    </div>
                    {card.target_percentile !== null ? (
                      <div className="col-span-2 sm:col-span-4 text-[11px] text-secondary flex flex-wrap items-center justify-between gap-2">
                        <span>
                          Target: <strong className="text-foreground">{formatPercentile(card.target_percentile)}%ile</strong>
                          {card.target_air !== null ? ` (AIR ${formatIndianNumber(card.target_air)})` : ""}
                        </span>
                        {card.marks_for_target_percentile !== null ? (
                          <span>
                            Model target score: <strong className="text-foreground">{card.marks_for_target_percentile}/300</strong>
                          </span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
        <p className="text-[11px] text-secondary mt-2">
          {getPercentileDisclosureText(
            data.student_cards[0]?.assumed_candidate_population ??
              DEFAULT_CANDIDATE_POPULATION
          )}
        </p>
      </section>

      {/* Shared Dual-Line Progress Graph (Section 6) */}
      <Card>
        <CardHeader className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-accent" />
                Shared Dual-Line Performance Progression
              </CardTitle>
              <CardDescription>
                Displaying{" "}
                <strong>{chartModel.yAxisLabel}</strong>.{" "}
                {chartModel.usePercentage
                  ? "Normalized to Percentage of Maximum Marks so papers with different totals remain strictly comparable."
                  : "Raw marks across uniform-maximum examinations."}
              </CardDescription>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setShowKunal((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                  showKunal
                    ? "border-kunal bg-kunal/15 text-kunal"
                    : "border-border text-muted"
                }`}
              >
                ● {kunalProfile?.display_name.split(" ")[0] ?? "Kunal"}
              </button>
              <button
                type="button"
                onClick={() => setShowVaishnavi((v) => !v)}
                className={`px-2.5 py-1 rounded-full text-xs font-medium border cursor-pointer ${
                  showVaishnavi
                    ? "border-vaishnavi bg-vaishnavi/15 text-vaishnavi"
                    : "border-border text-muted"
                }`}
              >
                ● {vaishProfile?.display_name.split(" ")[0] ?? "Vaishnavi"}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <SelectField
              value={categoryFilter}
              onChange={(e) =>
                setCategoryFilter(
                  e.target.value as typeof categoryFilter
                )
              }
              className="h-8 text-xs"
            >
              <option value="full_mock">Full Syllabus Mocks</option>
              <option value="subject_test">Subject Tests</option>
              <option value="chapter_test">Chapter Tests</option>
              <option value="all_normalized">
                All Categories (% of Max Marks)
              </option>
            </SelectField>

            <SelectField
              value={subjectFilter}
              onChange={(e) =>
                setSubjectFilter(e.target.value as typeof subjectFilter)
              }
              className="h-8 text-xs"
            >
              <option value="overall">Overall Total</option>
              <option value="physics">Physics</option>
              <option value="chemistry">Chemistry</option>
              <option value="mathematics">Mathematics</option>
            </SelectField>

            <SelectField
              value={attemptScope}
              onChange={(e) =>
                setAttemptScope(e.target.value as typeof attemptScope)
              }
              className="h-8 text-xs"
            >
              <option value="first">First Attempts Only</option>
              <option value="all_comparable">All Full-Paper Attempts</option>
            </SelectField>

            <SelectField
              value={dateRange}
              onChange={(e) =>
                setDateRange(e.target.value as typeof dateRange)
              }
              className="h-8 text-xs"
            >
              <option value="all">All Dates</option>
              <option value="30d">Last 30 Days</option>
              <option value="7d">Last 7 Days</option>
            </SelectField>
          </div>
        </CardHeader>

        <CardContent>
          {chartModel.points.length === 0 ? (
            <EmptyState
              title="No comparable released scores for selected filter"
              description="Complete a published examination in the Library or switch category filter to view progression."
            />
          ) : (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartModel.points}>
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
                  {showKunal ? (
                    <Line
                      type="monotone"
                      dataKey="kunalVal"
                      name={kunalProfile?.display_name ?? "Kunal"}
                      stroke="#3B82F6"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                      connectNulls
                    />
                  ) : null}
                  {showVaishnavi ? (
                    <Line
                      type="monotone"
                      dataKey="vaishnaviVal"
                      name={vaishProfile?.display_name ?? "Vaishnavi"}
                      stroke="#EC4899"
                      strokeWidth={2.5}
                      dot={{ r: 4 }}
                      connectNulls
                    />
                  ) : null}
                </LineChart>
              </ResponsiveContainer>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Middle Trio: Head-to-Head, Revision Priorities & Weakest Verified Chapters */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Swords className="h-4 w-4 text-accent" />
              Shared Room Head-to-Head
            </CardTitle>
            <CardDescription>
              Simultaneous shared examination outcomes
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
              <div className="p-3 rounded-xl bg-kunal/10 border border-kunal/30">
                <div className="text-xl font-bold text-kunal">
                  {data.head_to_head.kunal_wins}
                </div>
                <div className="text-[11px] text-secondary mt-0.5">
                  {data.head_to_head.kunal_name.split(" ")[0]} Wins
                </div>
              </div>
              <div className="p-3 rounded-xl bg-elevated border border-border">
                <div className="text-xl font-bold">
                  {data.head_to_head.ties}
                </div>
                <div className="text-[11px] text-secondary mt-0.5">Ties</div>
              </div>
              <div className="p-3 rounded-xl bg-vaishnavi/10 border border-vaishnavi/30">
                <div className="text-xl font-bold text-vaishnavi">
                  {data.head_to_head.vaishnavi_wins}
                </div>
                <div className="text-[11px] text-secondary mt-0.5">
                  {data.head_to_head.vaishnavi_name.split(" ")[0]} Wins
                </div>
              </div>
            </div>
            <Button asChild variant="outline" size="xs" className="w-full">
              <Link href="/scoreboard">Open Full Global Scoreboard</Link>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <RefreshCcw className="h-4 w-4 text-warning" />
              My Revision Priorities
            </CardTitle>
            <CardDescription>
              Spaced-repetition &amp; Mistake Notebook action queue
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs">
            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="p-2.5 rounded-lg bg-elevated border border-border">
                <div className="text-secondary">Due Today</div>
                <div className="text-lg font-semibold text-warning mt-0.5">
                  {data.viewer_mistake_summary.due_count}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-elevated border border-border">
                <div className="text-secondary">Repeated</div>
                <div className="text-lg font-semibold text-error mt-0.5">
                  {data.viewer_mistake_summary.repeated_count}
                </div>
              </div>
              <div className="p-2.5 rounded-lg bg-elevated border border-border">
                <div className="text-secondary">Active Open</div>
                <div className="text-lg font-semibold mt-0.5">
                  {data.viewer_mistake_summary.total_open}
                </div>
              </div>
            </div>
            <Button asChild variant="secondary" size="xs" className="w-full">
              <Link href="/revision">Start Due Revision Practice</Link>
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Weakest Verified Chapters</CardTitle>
            <CardDescription>
              Based strictly on verified chapter tags
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {data.profiles.map((prof) => {
              const weakest = (data.chapter_heatmap_by_user[prof.id] ?? [])
                .filter((c) => c.is_verified_tag && c.sampleSize >= 2)
                .sort((a, b) => a.accuracy - b.accuracy)
                .slice(0, 2);

              return (
                <div
                  key={prof.id}
                  className="p-2.5 rounded-lg bg-elevated/50 border border-border"
                >
                  <div className="font-semibold text-foreground">
                    {prof.display_name.split(" ")[0]}:
                  </div>
                  {weakest.length === 0 ? (
                    <div className="text-muted mt-0.5">
                      Needs more completed tagged attempts
                    </div>
                  ) : (
                    <div className="text-secondary mt-0.5 tabular-nums">
                      {weakest
                        .map((w) => `${w.chapter_name} (${w.accuracy}%)`)
                        .join(" • ")}
                    </div>
                  )}
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      {/* Bottom Grid: Recent Results, Pending Exams, Upcoming Schedule, Announcements & Achievements */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Recent Released Results</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {recentResults.length === 0 ? (
              <p className="text-secondary py-4 text-center">
                No released examination results yet.
              </p>
            ) : (
              recentResults.map((r) => (
                <Link
                  key={r.attempt_id}
                  href={`/results/${r.attempt_id}`}
                  className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-elevated/35 hover:border-border-strong"
                >
                  <div className="min-w-0 pr-2">
                    <div className="font-medium text-foreground truncate">
                      {r.test_title}
                    </div>
                    <div className="text-secondary">
                      {r.display_name} • Attempt #{r.attempt_number} •{" "}
                      {formatISTDate(r.submitted_at)}
                    </div>
                  </div>
                  <div className="text-right tabular-nums shrink-0">
                    <div className="font-semibold text-sm">
                      {r.total_score}/{r.maximum_marks}
                    </div>
                    <div className="text-secondary">{r.accuracy}% acc</div>
                  </div>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Pending Examinations for {viewer.display_name.split(" ")[0]}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {data.pending_tests.length === 0 ? (
              <p className="text-secondary py-4 text-center">
                All currently published examinations have been attempted.
              </p>
            ) : (
              data.pending_tests.map((pt) => (
                <Link
                  key={pt.id}
                  href={`/tests/${pt.id}`}
                  className="flex items-center justify-between p-2.5 rounded-lg border border-border bg-elevated/35 hover:border-border-strong"
                >
                  <div className="min-w-0 pr-2">
                    <div className="font-medium text-foreground truncate">
                      {pt.title}
                    </div>
                    <div className="text-secondary tabular-nums">
                      {pt.total_questions} Qs • {pt.maximum_marks}M •{" "}
                      {formatDurationHuman(pt.duration_seconds)}
                    </div>
                  </div>
                  <Badge variant="accent">Attempt</Badge>
                </Link>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3 flex flex-row items-center justify-between">
            <CardTitle className="flex items-center gap-2">
              <Calendar className="h-4 w-4 text-accent" />
              Upcoming Scheduled Assessments
            </CardTitle>
            <Link href="/calendar" className="text-xs text-accent hover:underline">
              Calendar
            </Link>
          </CardHeader>
          <CardContent className="space-y-2 text-xs">
            {data.upcoming_exams.length === 0 ? (
              <p className="text-secondary py-4 text-center">
                No upcoming scheduled examinations on the calendar.
              </p>
            ) : (
              data.upcoming_exams.map((ev) => (
                <div
                  key={ev.id}
                  className="p-2.5 rounded-lg border border-border bg-elevated/35 flex items-center justify-between"
                >
                  <div>
                    <div className="font-medium">{ev.title}</div>
                    <div className="text-secondary">
                      {ev.event_category.replace("_", " ")} • {ev.duration_minutes}m
                    </div>
                  </div>
                  <span className="text-secondary tabular-nums">
                    {formatISTDateTime(ev.scheduled_at)}
                  </span>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-accent" />
              Announcements &amp; Milestones
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2.5 text-xs">
            {data.announcements.slice(0, 3).map((ann) => (
              <div
                key={ann.id}
                className="p-2.5 rounded-lg border border-border bg-elevated/35"
              >
                <div className="font-semibold">{ann.title}</div>
                <p className="text-secondary mt-0.5 line-clamp-2">
                  {ann.content}
                </p>
              </div>
            ))}
            {data.achievements.slice(0, 3).map((ach, idx) => (
              <div
                key={`${ach.achievement_key}-${idx}`}
                className="p-2.5 rounded-lg border border-success/30 bg-success/5 flex items-center gap-2"
              >
                <Award className="h-4 w-4 text-success shrink-0" />
                <div>
                  <span className="font-semibold">{ach.title}: </span>
                  <span className="text-secondary">{ach.description}</span>
                </div>
              </div>
            ))}
            {data.announcements.length === 0 &&
            data.achievements.length === 0 ? (
              <p className="text-secondary py-4 text-center">
                Announcements and unlocked milestones appear here.
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
