"use client";

import * as React from "react";
import Link from "next/link";
import { Download, Info, Trophy } from "lucide-react";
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
import { EmptyState } from "@/components/ui/feedback-states";
import { formatISTDate } from "@/lib/utils";
import {
  DEFAULT_CANDIDATE_POPULATION,
  formatIndianNumber,
  formatPercentile,
  getPercentileDisclosureText,
} from "@/lib/engine/percentile";
import type { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";

type AnalyticsPayload = Awaited<ReturnType<typeof getDashboardAndAnalyticsData>>;

type ScoreboardView =
  | "competitive_default"
  | "first_attempts"
  | "latest_comparable"
  | "best_results"
  | "shared_only"
  | "independent_only"
  | "full_mocks"
  | "subject_tests"
  | "chapter_tests"
  | "all_attempts";

export function ScoreboardClient({ data }: { data: AnalyticsPayload }) {
  const [view, setView] = React.useState<ScoreboardView>("first_attempts");

  const kunal =
    data.profiles.find((p) => p.student_slug === "kunal") ?? data.profiles[0];
  const vaish =
    data.profiles.find((p) => p.student_slug === "vaishnavi") ??
    data.profiles.find((p) => p.id !== kunal?.id);

  const kunalCard = data.student_cards.find((c) => c.user_id === kunal?.id);
  const vaishCard = data.student_cards.find((c) => c.user_id === vaish?.id);

  // Competitive Leaderboard strictly computed on First-Attempt Shared Full Mocks by default (Section 17)
  const competitiveStats = React.useMemo(() => {
    const sharedMockRooms = new Map<string, typeof data.attempts>();
    for (const a of data.attempts) {
      if (
        a.room_id &&
        a.test_category === "full_mock" &&
        a.attempt_number === 1
      ) {
        const list = sharedMockRooms.get(a.room_id) ?? [];
        list.push(a);
        sharedMockRooms.set(a.room_id, list);
      }
    }

    let kWins = 0,
      vWins = 0,
      ties = 0;
    const kScores: number[] = [];
    const vScores: number[] = [];

    for (const [, list] of sharedMockRooms.entries()) {
      const k = list.find((x) => x.user_id === kunal?.id);
      const v = list.find((x) => x.user_id === vaish?.id);
      if (k && v) {
        kScores.push(k.total_score);
        vScores.push(v.total_score);
        if (k.total_score > v.total_score) kWins += 1;
        else if (v.total_score > k.total_score) vWins += 1;
        else ties += 1;
      }
    }

    const avg = (arr: number[]) =>
      arr.length > 0
        ? Math.round((arr.reduce((s, c) => s + c, 0) / arr.length) * 10) / 10
        : null;

    return {
      sharedFullMockMatches: kWins + vWins + ties,
      kWins,
      vWins,
      ties,
      kAvgComparable: avg(kScores),
      vAvgComparable: avg(vScores),
    };
  }, [data.attempts, kunal?.id, vaish?.id]);

  // Build paired scoreboard rows WITHOUT pairing arbitrary reattempts as simultaneous exams!
  const scoreboardRows = React.useMemo(() => {
    type Row = {
      key: string;
      test_title: string;
      category: string;
      date: string;
      version_number: number;
      attempt_label: string;
      mode_label: string;
      maximum_marks: number;
      kunal_score: number | null;
      kunal_acc: number | null;
      kunal_attempt_id: string | null;
      vaish_score: number | null;
      vaish_acc: number | null;
      vaish_attempt_id: string | null;
    };

    const comparableFull = data.attempts.filter(
      (a) => a.attempt_type === "initial" || a.attempt_type === "reattempt_full"
    );

    const filterByCategoryOrMode = (a: (typeof data.attempts)[number]) => {
      if (view === "competitive_default") {
        return (
          a.exam_mode === "shared_room" &&
          a.test_category === "full_mock" &&
          a.attempt_number === 1
        );
      }
      if (view === "shared_only") return a.exam_mode === "shared_room";
      if (view === "independent_only") return a.exam_mode === "independent";
      if (view === "full_mocks") return a.test_category === "full_mock";
      if (view === "subject_tests") return a.test_category === "subject_test";
      if (view === "chapter_tests") return a.test_category === "chapter_test";
      return true;
    };

    if (view === "all_attempts") {
      // List each individual attempt honestly without false pairing unless same shared room_id
      const rows: Row[] = [];
      const handledRooms = new Set<string>();

      for (const att of [...data.attempts].reverse()) {
        if (att.room_id) {
          if (handledRooms.has(att.room_id)) continue;
          handledRooms.add(att.room_id);
          const pair = data.attempts.filter((x) => x.room_id === att.room_id);
          const k = pair.find((x) => x.user_id === kunal?.id);
          const v = pair.find((x) => x.user_id === vaish?.id);
          rows.push({
            key: `room-${att.room_id}`,
            test_title: att.test_title,
            category: att.test_category,
            date: att.submitted_at,
            version_number: att.version_number,
            attempt_label: `Shared Room (#${att.attempt_number})`,
            mode_label: "Shared",
            maximum_marks: att.maximum_marks,
            kunal_score: k?.total_score ?? null,
            kunal_acc: k?.accuracy ?? null,
            kunal_attempt_id: k?.attempt_id ?? null,
            vaish_score: v?.total_score ?? null,
            vaish_acc: v?.accuracy ?? null,
            vaish_attempt_id: v?.attempt_id ?? null,
          });
        } else {
          const isK = att.user_id === kunal?.id;
          rows.push({
            key: att.attempt_id,
            test_title: att.test_title,
            category: att.test_category,
            date: att.submitted_at,
            version_number: att.version_number,
            attempt_label: `Attempt #${att.attempt_number} (${att.attempt_type.replace("reattempt_", "")})`,
            mode_label: "Independent",
            maximum_marks: att.maximum_marks,
            kunal_score: isK ? att.total_score : null,
            kunal_acc: isK ? att.accuracy : null,
            kunal_attempt_id: isK ? att.attempt_id : null,
            vaish_score: !isK ? att.total_score : null,
            vaish_acc: !isK ? att.accuracy : null,
            vaish_attempt_id: !isK ? att.attempt_id : null,
          });
        }
      }
      return rows;
    }

    // Group by test_version_id for comparable views (First-attempt, Latest comparable, Best)
    const byVersion = new Map<string, typeof comparableFull>();
    for (const a of comparableFull.filter(filterByCategoryOrMode)) {
      const list = byVersion.get(a.test_version_id) ?? [];
      list.push(a);
      byVersion.set(a.test_version_id, list);
    }

    const rows: Row[] = [];
    for (const [verId, list] of byVersion.entries()) {
      const kList = list.filter((x) => x.user_id === kunal?.id);
      const vList = list.filter((x) => x.user_id === vaish?.id);

      const pick = (arr: typeof list) => {
        if (arr.length === 0) return null;
        if (view === "latest_comparable") return arr[arr.length - 1];
        if (view === "best_results") {
          return arr.reduce((best, c) =>
            c.total_score > best.total_score ? c : best
          );
        }
        // Default: First comparable attempt (#1)
        return arr.find((x) => x.attempt_number === 1) ?? arr[0];
      };

      const k = pick(kList);
      const v = pick(vList);
      const sample = k ?? v;
      if (!sample) continue;

      rows.push({
        key: verId,
        test_title: sample.test_title,
        category: sample.test_category,
        date:
          k && v
            ? new Date(k.submitted_at) > new Date(v.submitted_at)
              ? k.submitted_at
              : v.submitted_at
            : sample.submitted_at,
        version_number: sample.version_number,
        attempt_label:
          view === "best_results"
            ? "Best Full"
            : view === "latest_comparable"
            ? "Latest Full"
            : "Attempt #1",
        mode_label:
          k?.room_id && k.room_id === v?.room_id ? "Shared Room" : "Comparable",
        maximum_marks: sample.maximum_marks,
        kunal_score: k?.total_score ?? null,
        kunal_acc: k?.accuracy ?? null,
        kunal_attempt_id: k?.attempt_id ?? null,
        vaish_score: v?.total_score ?? null,
        vaish_acc: v?.accuracy ?? null,
        vaish_attempt_id: v?.attempt_id ?? null,
      });
    }

    return rows.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime()
    );
  }, [data.attempts, kunal?.id, vaish?.id, view]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Global Scoreboard &amp; Leaderboard</h1>
          <p className="text-sm text-secondary mt-1">
            Transparent competitive benchmarks across shared and independent JEE Main assessments.
          </p>
        </div>

        <Button asChild variant="secondary" size="sm">
          <a href="/api/export?scope=scoreboard" download>
            <Download className="h-4 w-4" />
            Export Scoreboard CSV
          </a>
        </Button>
      </div>

      {/* Competitive Leaderboard & Ranking Methodology */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2">
            <Trophy className="h-4 w-4 text-warning" />
            Competitive Leaderboard
          </CardTitle>
          <CardDescription className="flex items-center gap-1.5">
            <Info className="h-3.5 w-3.5 text-accent shrink-0" />
            Methodology: Competitive head-to-head rankings default strictly to First-Attempt Shared Full Mocks so repeated reattempts never artificially inflate standings.
          </CardDescription>
        </CardHeader>

        <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4 tabular-nums">
          {[
            {
              profile: kunal,
              card: kunalCard,
              wins: competitiveStats.kWins,
              losses: competitiveStats.vWins,
              avgComp: competitiveStats.kAvgComparable,
              isKunal: true,
            },
            {
              profile: vaish,
              card: vaishCard,
              wins: competitiveStats.vWins,
              losses: competitiveStats.kWins,
              avgComp: competitiveStats.vAvgComparable,
              isKunal: false,
            },
          ].map((item, idx) => (
            <div
              key={item.profile?.id ?? idx}
              className={`p-4 rounded-xl border space-y-3 ${
                item.isKunal
                  ? "border-kunal/35 bg-kunal/5"
                  : "border-vaishnavi/35 bg-vaishnavi/5"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="font-semibold text-base">
                  {item.profile?.display_name ?? "Student"}
                </span>
                <Badge variant={item.isKunal ? "kunal" : "vaishnavi"}>
                  {item.wins}W – {item.losses}L – {competitiveStats.ties}T
                </Badge>
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs">
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Highest Mock</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.card?.personal_best_full_mock ?? "—"}
                  </div>
                </div>
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Avg Accuracy</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.card?.overall_accuracy ?? 0}%
                  </div>
                </div>
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Unique Exams</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.card?.unique_tests_completed ?? 0}
                  </div>
                </div>
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Shared Mock Avg</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.avgComp ?? "—"}
                  </div>
                </div>
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Current Streak</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.card?.current_streak ?? 0}d
                  </div>
                </div>
                <div className="p-2 rounded bg-surface border border-border">
                  <div className="text-secondary">Longest Streak</div>
                  <div className="font-semibold text-sm mt-0.5">
                    {item.card?.longest_streak ?? 0}d
                  </div>
                </div>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Scoreboard Table */}
      <Card>
        <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3">
          <div>
            <CardTitle>Scoreboard Records ({scoreboardRows.length})</CardTitle>
            <CardDescription>
              Clearly indicates when a partner has not yet completed a comparable attempt.
            </CardDescription>
          </div>
          <SelectField
            aria-label="Select scoreboard view"
            value={view}
            onChange={(e) => setView(e.target.value as ScoreboardView)}
            className="w-64 text-xs h-9"
          >
            <option value="first_attempts">First-Attempt Results (Comparable)</option>
            <option value="competitive_default">
              First-Attempt Shared Full Mocks
            </option>
            <option value="latest_comparable">Latest Comparable Full Results</option>
            <option value="best_results">Personal Best Results</option>
            <option value="shared_only">Shared Examinations Only</option>
            <option value="independent_only">Independent Examinations Only</option>
            <option value="full_mocks">Full Mocks Only</option>
            <option value="subject_tests">Subject Tests Only</option>
            <option value="chapter_tests">Chapter Tests Only</option>
            <option value="all_attempts">All Attempts (Chronological)</option>
          </SelectField>
        </CardHeader>

        <CardContent>
          {scoreboardRows.length === 0 ? (
            <EmptyState
              title="No released scoreboard entries in this view"
              description="Complete a published examination or switch the scoreboard view filter above."
            />
          ) : (
            <div className="overflow-x-auto">
              <table
                data-testid="global-scoreboard-table"
                className="w-full text-xs"
              >
                <thead className="bg-elevated text-secondary border-b border-border">
                  <tr>
                    <th className="p-2.5 text-left">Examination</th>
                    <th className="p-2.5 text-left">Category</th>
                    <th className="p-2.5 text-left">Date</th>
                    <th className="p-2.5 text-left">Ver / Attempt</th>
                    <th className="p-2.5 text-left">
                      {kunal?.display_name.split(" ")[0] ?? "Kunal"}
                    </th>
                    <th className="p-2.5 text-left">
                      {vaish?.display_name.split(" ")[0] ?? "Vaishnavi"}
                    </th>
                    <th className="p-2.5 text-left">Max</th>
                    <th className="p-2.5 text-left">Diff</th>
                    <th className="p-2.5 text-left">Est. %ile / AIR</th>
                    <th className="p-2.5 text-left">Winner / Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border tabular-nums">
                  {scoreboardRows.map((row) => {
                    const bothDone =
                      row.kunal_score !== null && row.vaish_score !== null;
                    const diff = bothDone
                      ? Math.abs(row.kunal_score! - row.vaish_score!)
                      : null;
                    const winner = !bothDone
                      ? "Pending Partner"
                      : row.kunal_score! > row.vaish_score!
                      ? kunal?.display_name.split(" ")[0] ?? "Kunal"
                      : row.vaish_score! > row.kunal_score!
                      ? vaish?.display_name.split(" ")[0] ?? "Vaishnavi"
                      : "Tie";

                    return (
                      <tr key={row.key} className="hover:bg-elevated/30">
                        <td className="p-2.5 font-medium text-foreground max-w-xs truncate">
                          {row.test_title}
                        </td>
                        <td className="p-2.5 capitalize">
                          {row.category.replace("_", " ")}
                        </td>
                        <td className="p-2.5 text-secondary">
                          {formatISTDate(row.date)}
                        </td>
                        <td className="p-2.5 text-secondary">
                          v{row.version_number} • {row.attempt_label}
                        </td>
                        <td className="p-2.5">
                          {row.kunal_score !== null ? (
                            <Link
                              href={`/results/${row.kunal_attempt_id}`}
                              className="font-semibold text-kunal hover:underline"
                            >
                              {row.kunal_score} ({row.kunal_acc}%)
                            </Link>
                          ) : (
                            <span className="text-muted">Not completed</span>
                          )}
                        </td>
                        <td className="p-2.5">
                          {row.vaish_score !== null ? (
                            <Link
                              href={`/results/${row.vaish_attempt_id}`}
                              className="font-semibold text-vaishnavi hover:underline"
                            >
                              {row.vaish_score} ({row.vaish_acc}%)
                            </Link>
                          ) : (
                            <span className="text-muted">Not completed</span>
                          )}
                        </td>
                        <td className="p-2.5">{row.maximum_marks}</td>
                        <td className="p-2.5">
                          {diff !== null ? `±${diff}` : "—"}
                        </td>
                        <td className="p-2.5 text-secondary">
                          {(() => {
                            const kAtt = data.attempts.find(
                              (a) => a.attempt_id === row.kunal_attempt_id
                            );
                            const vAtt = data.attempts.find(
                              (a) => a.attempt_id === row.vaish_attempt_id
                            );
                            const parts: string[] = [];
                            if (kAtt?.estimated_percentile !== null && kAtt?.estimated_percentile !== undefined) {
                              parts.push(
                                `K: ${formatPercentile(kAtt.estimated_percentile)}% (${formatIndianNumber(kAtt.estimated_air ?? 0)})`
                              );
                            }
                            if (vAtt?.estimated_percentile !== null && vAtt?.estimated_percentile !== undefined) {
                              parts.push(
                                `V: ${formatPercentile(vAtt.estimated_percentile)}% (${formatIndianNumber(vAtt.estimated_air ?? 0)})`
                              );
                            }
                            return parts.length > 0 ? parts.join(" • ") : "—";
                          })()}
                        </td>
                        <td className="p-2.5">
                          <Badge
                            variant={
                              !bothDone
                                ? "outline"
                                : winner === "Tie"
                                ? "default"
                                : winner ===
                                  (kunal?.display_name.split(" ")[0] ?? "Kunal")
                                ? "kunal"
                                : "vaishnavi"
                            }
                          >
                            {winner}
                          </Badge>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="text-[11px] text-secondary mt-3">
            {getPercentileDisclosureText(
              data.student_cards[0]?.assumed_candidate_population ??
                DEFAULT_CANDIDATE_POPULATION
            )}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
