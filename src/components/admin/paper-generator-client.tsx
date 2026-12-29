"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  Cpu,
  Download,
  FileInput,
  Sparkles,
  Trash2,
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
  SelectField,
} from "@/components/ui/primitives";
import { MathText } from "@/components/ui/math-text";
import type { SubjectCode, TestCategory } from "@/lib/types";
import type { GenerationMode } from "@/lib/paper-generator/engine";

export function PaperGeneratorClient() {
  const router = useRouter();
  const [title, setTitle] = React.useState(
    "JEE Main 2026 Targeted Practice Mock"
  );
  const [category, setCategory] = React.useState<TestCategory>("subject_test");
  const [mode, setMode] = React.useState<GenerationMode>("original");
  const [targetStudent, setTargetStudent] = React.useState<
    "kunal" | "vaishnavi" | "common"
  >("common");
  const [selectedSubjects, setSelectedSubjects] = React.useState<SubjectCode[]>(
    ["physics", "chemistry", "mathematics"]
  );
  const [questionCount, setQuestionCount] = React.useState<number>(10);
  const [mcqCount, setMcqCount] = React.useState<number>(8);
  const [durationMin, setDurationMin] = React.useState<number>(45);
  const [provider, setProvider] = React.useState<
    "deterministic_local" | "gemini" | "openai_compatible"
  >("deterministic_local");

  const [jobs, setJobs] = React.useState<Array<Record<string, unknown>>>([]);
  const [activeJobId, setActiveJobId] = React.useState<string | null>(null);
  const [drafts, setDrafts] = React.useState<Array<Record<string, unknown>>>([]);
  const [workerOnline, setWorkerOnline] = React.useState(false);

  const [running, setRunning] = React.useState(false);
  const [importing, setImporting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  const loadJobs = React.useCallback(async (focusJobId?: string | null) => {
    const q = focusJobId ? `?jobId=${encodeURIComponent(focusJobId)}` : "";
    const res = await fetch(`/api/admin/paper-generator${q}`);
    if (!res.ok) return;
    const data = await res.json();
    setJobs(data.jobs ?? []);
    setWorkerOnline(Boolean(data.python_worker_online));
    if (focusJobId) {
      setDrafts(data.drafts ?? []);
    }
  }, []);

  React.useEffect(() => {
    const id = setTimeout(() => void loadJobs(activeJobId), 0);
    return () => clearTimeout(id);
  }, [loadJobs, activeJobId]);

  const handlePresetFullMock = () => {
    setCategory("full_mock");
    setSelectedSubjects(["physics", "chemistry", "mathematics"]);
    setQuestionCount(75);
    setMcqCount(60);
    setDurationMin(180);
  };

  async function handleGenerate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setRunning(true);
    try {
      const res = await fetch("/api/admin/paper-generator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "generate",
          config: {
            title,
            category,
            generation_mode: mode,
            subjects: selectedSubjects,
            question_count: questionCount,
            mcq_count: mcqCount,
            numerical_count: Math.max(0, questionCount - mcqCount),
            duration_minutes: durationMin,
            difficulty_distribution: { easy: 30, moderate: 50, hard: 20 },
            target_student: targetStudent,
            provider,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Generation failed.");
        return;
      }
      setActiveJobId(data.jobId);
      setNotice(
        "Examination blueprint, questions, independent deterministic verifications, and SVG diagrams completed."
      );
      await loadJobs(data.jobId);
    } finally {
      setRunning(false);
    }
  }

  async function handleImportToJeeDuo() {
    if (!activeJobId) return;
    setImporting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/paper-generator", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_to_jeeduo",
          job_id: activeJobId,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Import failed.");
        return;
      }
      router.push(`/admin/tests/${data.testId}/verify`);
    } finally {
      setImporting(false);
    }
  }

  const activeJob = jobs.find((j) => String(j.id) === activeJobId);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="type-page-title">AI Examination Paper Generator</h1>
          <p className="text-sm text-secondary mt-1">
            Multi-agent examination blueprint, deterministic scientific diagrams, independent answer verification, standardized A4 PDF/ZIP export, and direct JEE DUO draft import.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant={workerOnline ? "success" : "outline"}>
            <Cpu className="h-3 w-3" />
            Python Worker: {workerOnline ? "Online" : "Offline (Built-in Engine Ready)"}
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="xs"
            onClick={handlePresetFullMock}
          >
            75Q Full Mock Preset
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="p-3 rounded-xl border border-error/40 bg-error/10 text-error text-xs">
          {error}
        </div>
      ) : null}

      {notice ? (
        <div className="p-3 rounded-xl border border-success/40 bg-success/10 text-success text-xs">
          {notice}
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Configure Generation Job</CardTitle>
          <CardDescription>
            Original AI questions are never labelled as authentic previous-year questions.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={handleGenerate}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end"
          >
            <div className="sm:col-span-2">
              <Label>Examination Title</Label>
              <Input
                data-testid="pg-title-input"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>

            <div>
              <Label>Generation Mode</Label>
              <SelectField
                value={mode}
                onChange={(e) => setMode(e.target.value as GenerationMode)}
              >
                <option value="original">Original JEE Main-Style</option>
                <option value="pyq_conversion">PYQ Conversion Package</option>
                <option value="hybrid">Hybrid (Source + Similar)</option>
                <option value="weakness_targeted">
                  Weakness-Based (From Analytics)
                </option>
              </SelectField>
            </div>

            <div>
              <Label>Category</Label>
              <SelectField
                value={category}
                onChange={(e) => {
                  const nextCat = e.target.value as TestCategory;
                  setCategory(nextCat);
                  if (nextCat === "full_mock") {
                    setQuestionCount(75);
                    setMcqCount(60);
                    setDurationMin(180);
                    setSelectedSubjects(["physics", "chemistry", "mathematics"]);
                  } else if (nextCat === "subject_test") {
                    setQuestionCount(25);
                    setMcqCount(20);
                    setDurationMin(60);
                  } else if (nextCat === "chapter_test") {
                    setQuestionCount(15);
                    setMcqCount(12);
                    setDurationMin(35);
                  }
                }}
              >
                <option value="full_mock">Full Syllabus Mock (75Q)</option>
                <option value="subject_test">Subject Test</option>
                <option value="chapter_test">Chapter Test</option>
              </SelectField>
            </div>

            <div>
              <Label>Total Questions</Label>
              <Input
                data-testid="pg-count-input"
                type="number"
                min={1}
                max={75}
                value={questionCount}
                onChange={(e) => {
                  const n = Math.max(1, Math.min(75, Number(e.target.value) || 1));
                  setQuestionCount(n);
                  setMcqCount(Math.min(n, Math.round(n * 0.8)));
                }}
              />
            </div>

            <div>
              <Label>MCQ Count (Rest Numerical)</Label>
              <Input
                type="number"
                min={0}
                max={questionCount}
                value={mcqCount}
                onChange={(e) =>
                  setMcqCount(Math.min(questionCount, Number(e.target.value) || 0))
                }
              />
            </div>

            <div>
              <Label>Duration (Minutes)</Label>
              <Input
                type="number"
                min={5}
                max={360}
                value={durationMin}
                onChange={(e) => setDurationMin(Number(e.target.value) || 60)}
              />
            </div>

            <div>
              <Label>AI Provider</Label>
              <SelectField
                value={provider}
                onChange={(e) =>
                  setProvider(
                    e.target.value as
                      | "deterministic_local"
                      | "gemini"
                      | "openai_compatible"
                  )
                }
              >
                <option value="deterministic_local">
                  Deterministic Local Verification Bank
                </option>
                <option value="gemini">Gemini API (Server Key)</option>
                <option value="openai_compatible">
                  OpenAI-Compatible / Local Ollama
                </option>
              </SelectField>
            </div>

            {mode === "weakness_targeted" ? (
              <div>
                <Label>Target Student Weaknesses</Label>
                <SelectField
                  value={targetStudent}
                  onChange={(e) =>
                    setTargetStudent(
                      e.target.value as "kunal" | "vaishnavi" | "common"
                    )
                  }
                >
                  <option value="common">Common Weaknesses (Both)</option>
                  <option value="kunal">Kunal Phogat</option>
                  <option value="vaishnavi">Vaishnavi Jawak</option>
                </SelectField>
              </div>
            ) : null}

            <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-3 pt-1">
              <div className="flex items-center gap-3 text-xs">
                <span className="text-secondary">Subjects:</span>
                {(["physics", "chemistry", "mathematics"] as const).map((s) => (
                  <label key={s} className="inline-flex items-center gap-1.5 capitalize cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedSubjects.includes(s)}
                      onChange={(e) => {
                        setSelectedSubjects((prev) =>
                          e.target.checked
                            ? [...prev, s]
                            : prev.length > 1
                            ? prev.filter((x) => x !== s)
                            : prev
                        );
                      }}
                    />
                    {s}
                  </label>
                ))}
              </div>

              <Button
                type="submit"
                data-testid="pg-generate-btn"
                disabled={running}
              >
                <Sparkles className="h-4 w-4" />
                {running ? "Running Multi-Agent Pipeline..." : "Generate & Verify Paper"}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Active Job Progress, Export ZIP & Direct Import to JEE DUO */}
      {activeJob ? (
        <Card data-testid="pg-active-job-card">
          <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>
                Generated Package Review ({drafts.length} Questions)
              </CardTitle>
              <CardDescription className="tabular-nums">
                Stage: {String(activeJob.current_stage)} • Deterministic Verified:{" "}
                {Number(activeJob.questions_verified)} • Needs Review:{" "}
                {Number(activeJob.questions_needing_review)} • Failed:{" "}
                {Number(activeJob.questions_failed)}
              </CardDescription>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button asChild variant="secondary" size="sm">
                <a
                  href={`/api/admin/paper-generator/${String(activeJob.id)}/export`}
                  download
                  data-testid="pg-download-zip-btn"
                >
                  <Download className="h-4 w-4" />
                  Download Complete ZIP Package
                </a>
              </Button>

              <Button
                type="button"
                size="sm"
                data-testid="pg-import-draft-btn"
                disabled={importing}
                onClick={() => void handleImportToJeeDuo()}
              >
                <FileInput className="h-4 w-4" />
                {importing ? "Importing Draft..." : "Import to JEE DUO as Draft"}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="space-y-3 max-h-[540px] overflow-y-auto">
            {drafts.map((q) => (
              <div
                key={String(q.id)}
                className="p-3.5 rounded-xl border border-border bg-elevated/30 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-semibold">
                      {String(q.question_id_code)}
                    </span>
                    <Badge variant="outline" className="capitalize">
                      {String(q.subject_code)} • {String(q.chapter_name)}
                    </Badge>
                    <Badge variant="outline" className="uppercase">
                      {String(q.question_type)}
                    </Badge>
                    <Badge
                      variant={
                        q.verification_status === "verified_deterministic" ||
                        q.admin_approved
                          ? "success"
                          : "warning"
                      }
                    >
                      {q.admin_approved
                        ? "Admin Approved"
                        : String(q.verification_status)}
                    </Badge>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {!q.admin_approved ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={async () => {
                          await fetch("/api/admin/paper-generator", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "update_draft_question",
                              draft_id: String(q.id),
                              admin_approved: true,
                            }),
                          });
                          await loadJobs(activeJobId);
                        }}
                      >
                        <CheckCircle2 className="h-3 w-3 text-success" />
                        Approve
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={async () => {
                        await fetch("/api/admin/paper-generator", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "delete_draft_question",
                            draft_id: String(q.id),
                          }),
                        });
                        await loadJobs(activeJobId);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-error" />
                    </Button>
                  </div>
                </div>

                <MathText text={String(q.question_text)} className="text-sm" />

                {q.diagram_svg ? (
                  <div
                    className="inline-block rounded-lg border border-border bg-white p-1.5"
                    dangerouslySetInnerHTML={{ __html: String(q.diagram_svg) }}
                  />
                ) : null}

                <div className="text-secondary">
                  Answer: <strong className="text-success">{String(q.correct_answer)}</strong>{" "}
                  • Source: {String(q.source_type)}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
