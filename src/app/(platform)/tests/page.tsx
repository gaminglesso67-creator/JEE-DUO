"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  BookOpen,
  CheckCircle2,
  Clock,
  Play,
  RefreshCcw,
  Search,
  Users,
} from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
  Input,
  SelectField,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatDurationHuman, formatISTDate } from "@/lib/utils";

interface LibraryTestItem {
  id: string;
  title: string;
  description: string | null;
  category: "full_mock" | "subject_test" | "chapter_test";
  primary_subject_id: string | null;
  primary_subject_name: string | null;
  primary_chapter_id: string | null;
  primary_chapter_name: string | null;
  source: string | null;
  exam_year: number | null;
  exam_shift: string | null;
  difficulty: string;
  status: string;
  is_dev_fixture: boolean;
  version_number: number;
  duration_seconds: number;
  maximum_marks: number;
  total_questions: number;
  published_at: string | null;
  my_attempt_count: number;
  my_latest_score: number | null;
  my_best_score: number | null;
  my_active_attempt_id: string | null;
  my_latest_released_attempt_id: string | null;
  completion_by_student: Array<{
    user_id: string;
    display_name: string;
    student_slug: string | null;
    completed: boolean;
  }>;
  open_room: { id: string; room_code: string; status: string } | null;
}

export default function TestsLibraryPage() {
  const router = useRouter();
  const [tests, setTests] = React.useState<LibraryTestItem[]>([]);
  const [subjects, setSubjects] = React.useState<
    Array<{ id: string; name: string }>
  >([]);
  const [chapters, setChapters] = React.useState<
    Array<{ id: string; subject_id: string; name: string }>
  >([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [creatingRoomFor, setCreatingRoomFor] = React.useState<string | null>(
    null
  );

  // Filters (Section 7)
  const [search, setSearch] = React.useState("");
  const [categoryFilter, setCategoryFilter] = React.useState("all");
  const [subjectFilter, setSubjectFilter] = React.useState("all");
  const [chapterFilter, setChapterFilter] = React.useState("all");
  const [difficultyFilter, setDifficultyFilter] = React.useState("all");
  const [yearFilter, setYearFilter] = React.useState("all");
  const [completionFilter, setCompletionFilter] = React.useState("all");
  const [sortBy, setSortBy] = React.useState("recent");

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/tests");
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Unable to load examination library.");
        return;
      }
      setTests(data.tests ?? []);
      setSubjects(data.subjects ?? []);
      setChapters(data.chapters ?? []);
    } catch {
      setError("Network error while loading examinations.");
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  const distinctYears = React.useMemo(() => {
    const yrs = new Set<number>();
    for (const t of tests) {
      if (t.exam_year) yrs.add(t.exam_year);
    }
    return Array.from(yrs).sort((a, b) => b - a);
  }, [tests]);

  const filteredTests = React.useMemo(() => {
    return tests
      .filter((t) => {
        if (search.trim()) {
          const q = search.toLowerCase();
          const hit =
            t.title.toLowerCase().includes(q) ||
            (t.source ?? "").toLowerCase().includes(q) ||
            (t.exam_shift ?? "").toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (categoryFilter !== "all" && t.category !== categoryFilter) {
          return false;
        }
        if (
          subjectFilter !== "all" &&
          t.category !== "full_mock" &&
          t.primary_subject_id !== subjectFilter
        ) {
          return false;
        }
        if (chapterFilter !== "all" && t.primary_chapter_id !== chapterFilter) {
          return false;
        }
        if (difficultyFilter !== "all" && t.difficulty !== difficultyFilter) {
          return false;
        }
        if (yearFilter !== "all" && String(t.exam_year) !== yearFilter) {
          return false;
        }

        const completedCount = t.completion_by_student.filter(
          (s) => s.completed
        ).length;
        if (completionFilter === "attempted" && t.my_attempt_count === 0) {
          return false;
        }
        if (completionFilter === "unattempted" && t.my_attempt_count > 0) {
          return false;
        }
        if (completionFilter === "both" && completedCount < 2) {
          return false;
        }
        if (completionFilter === "one" && completedCount !== 1) {
          return false;
        }
        if (completionFilter === "scheduled" && t.status !== "scheduled") {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === "marks_desc") return b.maximum_marks - a.maximum_marks;
        if (sortBy === "duration_asc")
          return a.duration_seconds - b.duration_seconds;
        if (sortBy === "title_asc") return a.title.localeCompare(b.title);
        return (
          new Date(b.published_at ?? 0).getTime() -
          new Date(a.published_at ?? 0).getTime()
        );
      });
  }, [
    tests,
    search,
    categoryFilter,
    subjectFilter,
    chapterFilter,
    difficultyFilter,
    yearFilter,
    completionFilter,
    sortBy,
  ]);

  async function handleInvitePartner(testId: string) {
    setCreatingRoomFor(testId);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", test_id: testId }),
      });
      const data = await res.json();
      if (res.ok && data.roomId) {
        router.push(`/rooms/${data.roomId}`);
      }
    } finally {
      setCreatingRoomFor(null);
    }
  }

  if (loading) return <PageSkeleton cards={6} />;
  if (error) return <ErrorState message={error} onRetry={load} />;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title">Examination Library</h1>
          <p className="text-sm text-secondary mt-1">
            Full-syllabus JEE Main mocks, subject assessments, and chapter tests. Start independently or invite your partner to a synchronized room.
          </p>
        </div>
        <Badge variant="outline" className="tabular-nums">
          {filteredTests.length} of {tests.length} Examinations
        </Badge>
      </div>

      {/* Filters & Search Bar */}
      <Card>
        <CardContent className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="relative sm:col-span-2">
            <Search className="h-4 w-4 text-muted absolute left-3 top-2.5" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by title, shift, or source..."
              className="pl-9"
            />
          </div>

          <SelectField
            aria-label="Filter by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
          >
            <option value="all">All Categories</option>
            <option value="full_mock">Full Syllabus Mock</option>
            <option value="subject_test">Subject-Wise Test</option>
            <option value="chapter_test">Chapter-Wise Test</option>
          </SelectField>

          <SelectField
            aria-label="Filter by completion status"
            value={completionFilter}
            onChange={(e) => setCompletionFilter(e.target.value)}
          >
            <option value="all">All Completion States</option>
            <option value="unattempted">Unattempted by Me</option>
            <option value="attempted">Attempted by Me</option>
            <option value="both">Completed by Both Students</option>
            <option value="one">Completed by One Student</option>
            <option value="scheduled">Scheduled</option>
          </SelectField>

          <SelectField
            aria-label="Filter by subject"
            value={subjectFilter}
            onChange={(e) => {
              setSubjectFilter(e.target.value);
              setChapterFilter("all");
            }}
          >
            <option value="all">All Subjects</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </SelectField>

          <SelectField
            aria-label="Filter by chapter"
            value={chapterFilter}
            onChange={(e) => setChapterFilter(e.target.value)}
          >
            <option value="all">All Chapters</option>
            {chapters
              .filter(
                (c) =>
                  subjectFilter === "all" || c.subject_id === subjectFilter
              )
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </SelectField>

          <div className="grid grid-cols-2 gap-2">
            <SelectField
              aria-label="Filter by difficulty"
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
            >
              <option value="all">Any Difficulty</option>
              <option value="easy">Easy</option>
              <option value="moderate">Moderate</option>
              <option value="hard">Hard</option>
            </SelectField>

            <SelectField
              aria-label="Filter by year"
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
            >
              <option value="all">Any Year</option>
              {distinctYears.map((y) => (
                <option key={y} value={String(y)}>
                  {y}
                </option>
              ))}
            </SelectField>
          </div>

          <SelectField
            aria-label="Sort examinations"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
          >
            <option value="recent">Sort: Recently Published</option>
            <option value="marks_desc">Sort: Maximum Marks</option>
            <option value="duration_asc">Sort: Shortest Duration</option>
            <option value="title_asc">Sort: Title (A–Z)</option>
          </SelectField>
        </CardContent>
      </Card>

      {filteredTests.length === 0 ? (
        <EmptyState
          icon={<BookOpen className="h-5 w-5" />}
          title="No matching examinations found"
          description="Adjust your filters or publish a new examination from the Administration Wizard."
        />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {filteredTests.map((t) => (
            <Card key={t.id} className="flex flex-col justify-between">
              <div>
                <CardHeader className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="accent">
                        {t.category === "full_mock"
                          ? "Full Syllabus Mock"
                          : t.category === "subject_test"
                          ? `Subject • ${t.primary_subject_name ?? "PCM"}`
                          : `Chapter • ${t.primary_chapter_name ?? "Topic"}`}
                      </Badge>
                      <Badge variant="outline" className="capitalize">
                        {t.difficulty}
                      </Badge>
                      {t.exam_year ? (
                        <Badge variant="outline">
                          {t.exam_year} {t.exam_shift ?? ""}
                        </Badge>
                      ) : null}
                      {t.is_dev_fixture ? (
                        <Badge variant="warning">DEV FIXTURE</Badge>
                      ) : null}
                    </div>
                    <span className="text-[11px] text-muted tabular-nums">
                      v{t.version_number} • {formatISTDate(t.published_at)}
                    </span>
                  </div>
                  <CardTitle className="text-base leading-snug">
                    <Link href={`/tests/${t.id}`} className="hover:underline">
                      {t.title}
                    </Link>
                  </CardTitle>
                </CardHeader>

                <CardContent className="space-y-4">
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                      <div className="text-secondary">Questions</div>
                      <div className="font-semibold text-sm tabular-nums mt-0.5">
                        {t.total_questions} Qs
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                      <div className="text-secondary">Maximum</div>
                      <div className="font-semibold text-sm tabular-nums mt-0.5">
                        {t.maximum_marks} Marks
                      </div>
                    </div>
                    <div className="p-2.5 rounded-lg bg-elevated/60 border border-border">
                      <div className="text-secondary">Duration</div>
                      <div className="font-semibold text-sm tabular-nums mt-0.5">
                        {formatDurationHuman(t.duration_seconds)}
                      </div>
                    </div>
                  </div>

                  {/* Personal Score & Both Students' Completion Status */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                    <div className="flex items-center gap-2">
                      {t.completion_by_student.map((st) => (
                        <Badge
                          key={st.user_id}
                          variant={
                            st.completed
                              ? st.student_slug === "vaishnavi"
                                ? "vaishnavi"
                                : "kunal"
                              : "outline"
                          }
                        >
                          {st.completed ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <Clock className="h-3 w-3" />
                          )}
                          {st.display_name.split(" ")[0]}:{" "}
                          {st.completed ? "Done" : "Pending"}
                        </Badge>
                      ))}
                    </div>

                    <div className="text-secondary tabular-nums">
                      {t.my_attempt_count > 0 ? (
                        <span>
                          Attempts: <strong>{t.my_attempt_count}</strong>
                          {t.my_best_score !== null ? (
                            <>
                              {" "}
                              • Best:{" "}
                              <strong className="text-foreground">
                                {t.my_best_score}/{t.maximum_marks}
                              </strong>
                            </>
                          ) : null}
                        </span>
                      ) : (
                        <span>Not attempted yet</span>
                      )}
                    </div>
                  </div>
                </CardContent>
              </div>

              <CardFooter className="flex flex-wrap items-center justify-between gap-2 bg-elevated/25">
                <div className="flex flex-wrap items-center gap-2">
                  {t.my_active_attempt_id ? (
                    <Button asChild size="sm">
                      <Link href={`/exam/${t.my_active_attempt_id}`}>
                        <Play className="h-3.5 w-3.5" />
                        Resume Active Exam
                      </Link>
                    </Button>
                  ) : (
                    <Button asChild size="sm">
                      <Link
                        href={`/tests/${t.id}`}
                        data-testid={`open-test-${t.id}`}
                      >
                        {t.my_attempt_count > 0 ? (
                          <>
                            <RefreshCcw className="h-3.5 w-3.5" />
                            Instructions & Reattempt
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Start Independently
                          </>
                        )}
                      </Link>
                    </Button>
                  )}

                  {t.open_room ? (
                    <Button asChild variant="secondary" size="sm">
                      <Link href={`/rooms/${t.open_room.id}`}>
                        <Users className="h-3.5 w-3.5 text-accent" />
                        Join Room ({t.open_room.room_code})
                      </Link>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled={creatingRoomFor === t.id}
                      onClick={() => void handleInvitePartner(t.id)}
                    >
                      <Users className="h-3.5 w-3.5" />
                      {creatingRoomFor === t.id
                        ? "Creating Room..."
                        : "Invite Partner"}
                    </Button>
                  )}
                </div>

                {t.my_latest_released_attempt_id ? (
                  <Button asChild variant="ghost" size="xs">
                    <Link href={`/results/${t.my_latest_released_attempt_id}`}>
                      View Solutions
                    </Link>
                  </Button>
                ) : null}
              </CardFooter>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
