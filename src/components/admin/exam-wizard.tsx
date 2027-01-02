"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  FileText,
  ImagePlus,
  Layers,
  Plus,
  Save,
  Send,
  Sparkles,
  Trash2,
  Upload,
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
  Textarea,
} from "@/components/ui/primitives";
import { MathText } from "@/components/ui/math-text";
import { PdfPageViewer } from "@/components/pdf/pdf-viewer";
import {
  extractQuestionsFromPdfFile,
  renderDiagramPdfPages,
} from "@/lib/pdf/pdf-client";
import {
  DEFAULT_JEE_MARKING_POLICY,
  type ChapterRecord,
  type DifficultyLevel,
  type DroppedStatus,
  type EvaluationType,
  type MarkingPolicy,
  type PresentationMode,
  type QuestionType,
  type RoundingRule,
  type SubjectRecord,
  type TestCategory,
} from "@/lib/types";

export interface WizardQuestionItem {
  question_number: number;
  external_question_id: string;
  subject_id: string;
  chapter_id: string;
  chapter_tag_verified: boolean;
  section: "A" | "B";
  subtopic: string;
  concept: string;
  source_year: number | null;
  source_shift: string;
  question_type: QuestionType;
  question_text: string;
  difficulty: DifficultyLevel;
  positive_marks: number;
  negative_marks: number;
  image_path: string | null;
  pdf_page: number | null;
  pdf_bounding_box: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  verification_status: "pending" | "uncertain" | "verified";
  options: Array<{
    option_label: "A" | "B" | "C" | "D";
    option_text: string;
    image_path?: string | null;
  }>;
  accepted_answers_raw: string;
  evaluation_type: EvaluationType;
  tolerance: number;
  rounding_rule: RoundingRule;
  dropped_status: DroppedStatus;
  extracted_raw_answer: string;
  ak_verification: "pending" | "warning" | "verified";
  warning_notes: string;
  solution_text: string;
  source_reference: string;
}

const WIZARD_STEPS = [
  "1. Exam Info",
  "2. Question Paper",
  "3. PDF Extract & Edit",
  "4. Answer Key",
  "5. Solutions",
  "6. Tagging",
  "7. Preview",
  "8. Publish",
] as const;

export function ExamCreationWizard({
  initialTestId,
  initialStep = 0,
  subjects,
  chapters,
}: {
  initialTestId?: string;
  initialStep?: number;
  subjects: SubjectRecord[];
  chapters: ChapterRecord[];
}) {
  const router = useRouter();
  const [step, setStep] = React.useState<number>(initialStep);
  const [testId, setTestId] = React.useState<string | undefined>(initialTestId);
  const [versionId, setVersionId] = React.useState<string | undefined>(undefined);
  const [publicationStatus, setPublicationStatus] =
    React.useState<string>("draft");

  // Step 1 fields
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [category, setCategory] = React.useState<TestCategory>("full_mock");
  const [primarySubjectId, setPrimarySubjectId] = React.useState<string>(
    subjects[0]?.id ?? ""
  );
  const [primaryChapterId, setPrimaryChapterId] = React.useState<string>("");
  const [topic, setTopic] = React.useState("");
  const [source, setSource] = React.useState("NTA JEE Main");
  const [examYear, setExamYear] = React.useState<string>("2026");
  const [examShift, setExamShift] = React.useState("Shift 1");
  const [difficulty, setDifficulty] = React.useState<
    "easy" | "moderate" | "hard" | "mixed"
  >("moderate");
  const [durationMinutes, setDurationMinutes] = React.useState<number>(180);
  const [maximumMarks, setMaximumMarks] = React.useState<number>(300);
  const [presentationMode, setPresentationMode] =
    React.useState<PresentationMode>("structured");
  const [markingPolicy, setMarkingPolicy] = React.useState<MarkingPolicy>(
    DEFAULT_JEE_MARKING_POLICY
  );
  const [availableFrom, setAvailableFrom] = React.useState("");
  const [instructions, setInstructions] = React.useState(
    "Standard JEE Main marking scheme: +4 for correct response, -1 for incorrect response across both MCQs and numerical-value questions, 0 for unattempted."
  );

  // Step 2 & 3 PDF state
  const [pdfSignedUrl, setPdfSignedUrl] = React.useState<string | null>(null);
  const [pdfPageCount, setPdfPageCount] = React.useState<number>(1);
  const [enableOcr, setEnableOcr] = React.useState<boolean>(false);
  const [extractStatus, setExtractStatus] = React.useState<string | null>(null);
  const [extractWarnings, setExtractWarnings] = React.useState<string[]>([]);

  // Questions state
  const [questions, setQuestions] = React.useState<WizardQuestionItem[]>([]);
  const [selectedQuestionIdx, setSelectedQuestionIdx] = React.useState<number>(0);

  // Step 4 Answer Key bulk import
  const [keyFormat, setKeyFormat] = React.useState<"csv" | "json" | "text">("csv");
  const [keyRawInput, setKeyRawInput] = React.useState("");
  const [keyWarnings, setKeyWarnings] = React.useState<string[]>([]);
  const [correctionReason, setCorrectionReason] = React.useState("");
  const [aiEnriching, setAiEnriching] = React.useState(false);
  const [bulkUploadingDiagrams, setBulkUploadingDiagrams] = React.useState(false);
  const [uploadingSolutionPdf, setUploadingSolutionPdf] = React.useState(false);

  async function handleSolutionPdfUpload(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadingSolutionPdf(true);
    setError(null);
    setSuccessMsg(null);

    try {
      let activeVerId = versionId;
      if (!activeVerId) {
        const saved = await saveDraftToServer();
        activeVerId = saved?.savedVersionId ?? undefined;
      }
      if (!activeVerId) {
        setError("Save the draft first before uploading a Solution PDF.");
        return;
      }

      // 1. Upload Solution PDF to private Supabase Storage bucket
      const form = new FormData();
      form.append("file", file);
      form.append("bucket", "solutions");
      form.append("testVersionId", activeVerId);
      form.append("fileType", "solution_pdf");

      const upRes = await fetch("/api/storage/upload", {
        method: "POST",
        body: form,
      });
      const upData = await upRes.json();
      if (!upRes.ok) {
        throw new Error(upData.error || "Failed to upload Solution PDF.");
      }

      // 2. Extract per-question solutions (Q001..Q075) from the PDF text
      const rep = await extractQuestionsFromPdfFile({ file });
      const fullText = rep.raw_page_texts.map((p) => p.text).join("\n");
      const lines = fullText.split(/\r?\n/);

      const solMap = new Map<number, string[]>();
      let activeQ: number | null = null;
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || /^\d+\s*\/\s*\d+$/.test(line)) continue;
        const m =
          line.match(/^\[?Q\.?\s*0*(\d{1,3})\]?(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i) ??
          line.match(/^Question\s+(?:No\.?\s*)?0*(\d{1,3})(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i);
        if (m) {
          const n = Number(m[1]);
          if (n >= 1 && n <= 150) {
            activeQ = n;
            const rem = (m[2] ?? "").trim();
            solMap.set(n, rem ? [rem] : []);
            continue;
          }
        }
        if (activeQ !== null) {
          solMap.get(activeQ)?.push(line);
        }
      }

      let matchedCount = 0;
      if (solMap.size > 0) {
        setQuestions((prev) =>
          prev.map((q) => {
            const solLines = solMap.get(q.question_number);
            if (!solLines || solLines.length === 0) return q;
            matchedCount += 1;
            return {
              ...q,
              solution_text: solLines.join("\n").trim(),
            };
          })
        );
      }

      setSuccessMsg(
        `Uploaded Solution PDF "${file.name}" (${rep.page_count} page(s)) and mapped ${matchedCount} detailed solution(s).`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Solution PDF upload failed."
      );
    } finally {
      setUploadingSolutionPdf(false);
      e.target.value = "";
    }
  }

  async function handleBulkDiagramUpload(
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setBulkUploadingDiagrams(true);
    setError(null);
    setSuccessMsg(null);

    try {
      let activeVerId = versionId;
      if (!activeVerId) {
        const saved = await saveDraftToServer();
        activeVerId = saved?.savedVersionId ?? undefined;
      }
      if (!activeVerId) {
        setError("Save the draft first before uploading diagrams.");
        return;
      }

      const assigned: number[] = [];
      const unmatched: string[] = [];

      for (const file of Array.from(files)) {
        const isPdf =
          file.type === "application/pdf" ||
          file.name.toLowerCase().endsWith(".pdf");

        if (isPdf) {
          const baseName = file.name.replace(/\.[^.]+$/, "");
          const fileMatch = baseName.match(
            /(?:^|[^0-9])(?:q|question)?[_\-\s]*0*(\d{1,3})(?:[^0-9]|$)/i
          );
          const fallbackFileQNum = fileMatch ? Number(fileMatch[1]) : null;

          const renderedPages = await renderDiagramPdfPages(file);
          for (const rp of renderedPages) {
            const qNum =
              rp.detectedQuestionNumber ??
              (renderedPages.length === 1 ? fallbackFileQNum : null);
            if (!qNum || !Number.isInteger(qNum) || qNum < 1 || qNum > 150) {
              unmatched.push(`${file.name} (Page ${rp.page})`);
              continue;
            }
            const targetExists = questions.some((q) => q.question_number === qNum);
            if (!targetExists) {
              unmatched.push(`${file.name} p${rp.page} (Q${qNum} not in draft)`);
              continue;
            }
            const pngFile = new File([rp.pngBlob], `Q${String(qNum).padStart(3, "0")}.png`, {
              type: "image/png",
            });
            const form = new FormData();
            form.append("file", pngFile);
            form.append("bucket", "question-assets");
            form.append("testVersionId", activeVerId);
            form.append("fileType", "diagram_asset");

            const upRes = await fetch("/api/storage/upload", {
              method: "POST",
              body: form,
            });
            const upData = await upRes.json();
            if (!upRes.ok) {
              throw new Error(
                upData.error || `Failed to upload diagram for Q${qNum}.`
              );
            }
            setQuestions((prev) =>
              prev.map((q) =>
                q.question_number === qNum
                  ? { ...q, image_path: upData.storagePath }
                  : q
              )
            );
            assigned.push(qNum);
          }
          continue;
        }

        // Parse question number from image filenames like Q009.png, q12_circuit.jpg, 35.webp, Question_41.svg
        const baseName = file.name.replace(/\.[^.]+$/, "");
        const match = baseName.match(
          /(?:^|[^0-9])(?:q|question)?[_\-\s]*0*(\d{1,3})(?:[^0-9]|$)/i
        );
        const qNum = match ? Number(match[1]) : NaN;

        if (!Number.isInteger(qNum) || qNum < 1 || qNum > 150) {
          unmatched.push(file.name);
          continue;
        }

        const targetExists = questions.some((q) => q.question_number === qNum);
        if (!targetExists) {
          unmatched.push(`${file.name} (Q${qNum} not in draft)`);
          continue;
        }

        const form = new FormData();
        form.append("file", file);
        form.append("bucket", "question-assets");
        form.append("testVersionId", activeVerId);
        form.append("fileType", "diagram_asset");

        const upRes = await fetch("/api/storage/upload", {
          method: "POST",
          body: form,
        });
        const upData = await upRes.json();
        if (!upRes.ok) {
          throw new Error(
            upData.error || `Failed to upload diagram ${file.name}.`
          );
        }

        setQuestions((prev) =>
          prev.map((q) =>
            q.question_number === qNum
              ? { ...q, image_path: upData.storagePath }
              : q
          )
        );
        assigned.push(qNum);
      }

      if (assigned.length > 0) {
        assigned.sort((a, b) => a - b);
        setSuccessMsg(
          `Assigned ${assigned.length} diagram(s) automatically: ${assigned
            .map((n) => `Q${n}`)
            .join(", ")}.${
            unmatched.length > 0
              ? ` Unmatched: ${unmatched.join(", ")}`
              : ""
          }`
        );
      } else {
        setError(
          `No diagrams matched. Name files with their question number (e.g. Q009.png, 12.jpg, Q35.webp). Unmatched: ${unmatched.join(
            ", "
          )}`
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Bulk diagram upload failed."
      );
    } finally {
      setBulkUploadingDiagrams(false);
      e.target.value = "";
    }
  }

  async function handleAiAutoFillRemaining() {
    if (questions.length === 0) return;
    setAiEnriching(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const allChapterNames = chapters.map((c) => c.name);
      const batchSize = 15;
      let totalEnriched = 0;

      for (let start = 0; start < questions.length; start += batchSize) {
        const slice = questions.slice(start, start + batchSize);
        setExtractStatus(
          `AI auto-filling solutions & chapter tags (${start + 1}–${Math.min(
            start + batchSize,
            questions.length
          )} of ${questions.length})...`
        );

        const res = await fetch("/api/admin/ai-extract-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "enrich_remaining",
            chapters: allChapterNames,
            items: slice.map((q) => ({
              question_number: q.question_number,
              subject:
                subjects.find((s) => s.id === q.subject_id)?.name ?? "Physics",
              question_type: q.question_type,
              question_text: q.question_text,
              answer: q.accepted_answers_raw || "Unverified",
            })),
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "AI auto-fill failed.");
        }

        const enrichedList = Array.isArray(data.enriched) ? data.enriched : [];
        const byNum = new Map<number, Record<string, unknown>>();
        for (const item of enrichedList) {
          byNum.set(Number(item.question_number), item);
        }

        setQuestions((prev) =>
          prev.map((q) => {
            const match = byNum.get(q.question_number);
            if (!match) return q;
            const chName = String(match.chapter_name ?? "").toLowerCase().trim();
            const matchedChapter = chapters.find(
              (c) =>
                c.subject_id === q.subject_id &&
                (c.name.toLowerCase() === chName ||
                  c.name.toLowerCase().includes(chName) ||
                  chName.includes(c.name.toLowerCase()))
            );
            const diffRaw = String(match.difficulty ?? "moderate").toLowerCase();
            const difficulty: DifficultyLevel =
              diffRaw === "easy" || diffRaw === "hard" ? diffRaw : "moderate";

            return {
              ...q,
              chapter_id: matchedChapter?.id ?? q.chapter_id,
              chapter_tag_verified: matchedChapter ? true : q.chapter_tag_verified,
              subtopic: String(match.subtopic ?? q.subtopic),
              concept: String(match.concept ?? q.concept),
              difficulty,
              solution_text:
                q.solution_text.trim() || String(match.solution_text ?? ""),
            };
          })
        );
        totalEnriched += enrichedList.length;
      }

      setExtractStatus(null);
      setSuccessMsg(
        `Gemini AI auto-filled solutions, chapters, subtopics, concepts & difficulty for ${totalEnriched} question(s).`
      );
    } catch (err) {
      setExtractStatus(null);
      setError(
        err instanceof Error ? err.message : "AI auto-fill encountered an error."
      );
    } finally {
      setAiEnriching(false);
    }
  }

  // Step 7 Preview state
  const [previewViewport, setPreviewViewport] = React.useState<"desktop" | "mobile">("desktop");

  // Status feedback
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [successMsg, setSuccessMsg] = React.useState<string | null>(null);

  // Load existing test when editing or verifying
  React.useEffect(() => {
    if (!initialTestId) return;
    let cancelled = false;

    (async () => {
      const res = await fetch(`/api/admin/tests/${initialTestId}`);
      if (!res.ok) return;
      const data = await res.json();
      if (cancelled) return;

      setTestId(data.test.id);
      setVersionId(data.version.id);
      setPublicationStatus(data.version.publication_status);
      setTitle(data.test.title ?? "");
      setDescription(data.test.description ?? "");
      setCategory(data.test.category ?? "full_mock");
      setPrimarySubjectId(data.test.primary_subject_id ?? subjects[0]?.id ?? "");
      setPrimaryChapterId(data.test.primary_chapter_id ?? "");
      setTopic(data.test.topic ?? "");
      setSource(data.test.source ?? "");
      setExamYear(data.test.exam_year ? String(data.test.exam_year) : "");
      setExamShift(data.test.exam_shift ?? "");
      setDifficulty(data.test.difficulty ?? "moderate");
      setDurationMinutes(Math.round((data.version.duration_seconds ?? 10800) / 60));
      setMaximumMarks(Number(data.version.maximum_marks ?? 300));
      setPresentationMode(data.version.presentation_mode ?? "structured");
      if (data.version.marking_policy) {
        setMarkingPolicy({
          ...DEFAULT_JEE_MARKING_POLICY,
          ...data.version.marking_policy,
        });
      }
      setInstructions(data.version.instructions ?? "");

      const paper = (data.files ?? []).find(
        (f: { file_type: string }) => f.file_type === "question_paper"
      );
      if (paper) {
        setPdfSignedUrl(paper.signed_url);
        setPdfPageCount(paper.page_count ?? 1);
      }

      if (Array.isArray(data.questions)) {
        setQuestions(
          data.questions.map((q: Record<string, unknown>) => {
            const opts = Array.isArray(q.options)
              ? (q.options as WizardQuestionItem["options"])
              : [];
            const fullOpts: WizardQuestionItem["options"] =
              q.question_type === "mcq"
                ? (["A", "B", "C", "D"] as const).map((lbl) => ({
                    option_label: lbl,
                    option_text:
                      opts.find((o) => o.option_label === lbl)?.option_text ?? "",
                  }))
                : [];

            return {
              question_number: Number(q.question_number),
              external_question_id: String(q.external_question_id ?? ""),
              subject_id: String(q.subject_id),
              chapter_id: String(q.chapter_id ?? ""),
              chapter_tag_verified: Boolean(q.chapter_tag_verified),
              section: (q.section as "A" | "B") ?? "A",
              subtopic: String(q.subtopic ?? ""),
              concept: String(q.concept ?? ""),
              source_year: q.source_year ? Number(q.source_year) : null,
              source_shift: String(q.source_shift ?? ""),
              question_type: (q.question_type as QuestionType) ?? "mcq",
              question_text: String(q.question_text ?? ""),
              difficulty: (q.difficulty as DifficultyLevel) ?? "moderate",
              positive_marks: Number(q.positive_marks ?? 4),
              negative_marks: Number(q.negative_marks ?? 1),
              image_path: (q.image_path as string) ?? null,
              pdf_page: q.pdf_page ? Number(q.pdf_page) : 1,
              pdf_bounding_box:
                (q.pdf_bounding_box as WizardQuestionItem["pdf_bounding_box"]) ??
                null,
              verification_status:
                (q.verification_status as WizardQuestionItem["verification_status"]) ??
                "pending",
              options: fullOpts,
              accepted_answers_raw: Array.isArray(q.accepted_answers)
                ? (q.accepted_answers as string[]).join(" | ")
                : "",
              evaluation_type:
                (q.evaluation_type as EvaluationType) ??
                (q.question_type === "numerical"
                  ? "exact_numeric"
                  : "single_option"),
              tolerance: Number(q.tolerance ?? 0),
              rounding_rule: (q.rounding_rule as RoundingRule) ?? "none",
              dropped_status: (q.dropped_status as DroppedStatus) ?? "active",
              extracted_raw_answer: String(q.extracted_raw_answer ?? ""),
              ak_verification:
                (q.ak_verification as "pending" | "warning" | "verified") ??
                "pending",
              warning_notes: String(q.warning_notes ?? ""),
              solution_text: String(q.solution_text ?? ""),
              source_reference: String(q.source_reference ?? ""),
            };
          })
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialTestId, subjects]);

  const handleCategoryChange = (next: TestCategory) => {
    setCategory(next);
    if (next === "full_mock") {
      setDurationMinutes(180);
      setMaximumMarks(300);
    } else if (next === "subject_test") {
      setDurationMinutes(60);
      setMaximumMarks(100);
    } else {
      setDurationMinutes(45);
      setMaximumMarks(60);
    }
  };

  function generateTemplateQuestions(count: number) {
    const phys = subjects.find((s) => s.code === "physics") ?? subjects[0];
    const chem = subjects.find((s) => s.code === "chemistry") ?? subjects[0];
    const math = subjects.find((s) => s.code === "mathematics") ?? subjects[0];

    const list: WizardQuestionItem[] = [];
    for (let i = 1; i <= count; i++) {
      let subj = phys;
      let sec: "A" | "B" = "A";
      let qType: QuestionType = "mcq";

      if (category === "full_mock" && count === 75) {
        if (i <= 25) {
          subj = phys;
          qType = i <= 20 ? "mcq" : "numerical";
        } else if (i <= 50) {
          subj = chem;
          qType = i <= 45 ? "mcq" : "numerical";
        } else {
          subj = math;
          qType = i <= 70 ? "mcq" : "numerical";
        }
        sec = qType === "numerical" ? "B" : "A";
      } else {
        subj =
          subjects.find((s) => s.id === primarySubjectId) ?? phys;
        qType = i > Math.floor(count * 0.8) ? "numerical" : "mcq";
        sec = qType === "numerical" ? "B" : "A";
      }

      list.push({
        question_number: i,
        external_question_id: `Q${i}`,
        subject_id: subj.id,
        chapter_id: primaryChapterId || "",
        chapter_tag_verified: Boolean(primaryChapterId),
        section: sec,
        subtopic: "",
        concept: "",
        source_year: examYear ? Number(examYear) : null,
        source_shift: examShift,
        question_type: qType,
        question_text:
          presentationMode === "original_pdf"
            ? `Refer to Question #${i} in Original Question Paper PDF`
            : "",
        difficulty: "moderate",
        positive_marks: markingPolicy[qType].correct,
        negative_marks: Math.abs(markingPolicy[qType].incorrect),
        image_path: null,
        pdf_page: Math.min(pdfPageCount, Math.ceil(i / 6)),
        pdf_bounding_box: null,
        verification_status:
          presentationMode === "original_pdf" ? "verified" : "pending",
        options:
          qType === "mcq"
            ? [
                { option_label: "A", option_text: "Option A" },
                { option_label: "B", option_text: "Option B" },
                { option_label: "C", option_text: "Option C" },
                { option_label: "D", option_text: "Option D" },
              ]
            : [],
        accepted_answers_raw: "",
        evaluation_type: qType === "mcq" ? "single_option" : "exact_numeric",
        tolerance: 0,
        rounding_rule: "none",
        dropped_status: "active",
        extracted_raw_answer: "",
        ak_verification: "pending",
        warning_notes: "",
        solution_text: "",
        source_reference: "",
      });
    }
    setQuestions(list);
    setMaximumMarks(count * markingPolicy.mcq.correct);
  }

  async function saveDraftToServer(): Promise<{
    savedTestId: string;
    savedVersionId: string;
  } | null> {
    setError(null);
    setSuccessMsg(null);
    if (!title.trim()) {
      setError("Enter an examination title in Step 1 before saving.");
      return null;
    }

    setSaving(true);
    try {
      const payload = {
        test_id: testId,
        title: title.trim(),
        description,
        category,
        primary_subject_id: primarySubjectId || null,
        primary_chapter_id: primaryChapterId || null,
        topic: topic || null,
        source: source || null,
        exam_year: examYear ? Number(examYear) : null,
        exam_shift: examShift || null,
        difficulty,
        duration_seconds: Math.max(60, durationMinutes * 60),
        maximum_marks: maximumMarks,
        presentation_mode: presentationMode,
        marking_policy: markingPolicy,
        instructions,
        available_from: availableFrom || null,
        questions: questions.map((q, idx) => {
          const parsedAnswers = q.accepted_answers_raw
            .split("|")
            .map((s) => s.trim())
            .filter(Boolean);
          return {
            question_number: idx + 1,
            external_question_id: q.external_question_id || null,
            subject_id: q.subject_id,
            chapter_id: q.chapter_id || null,
            chapter_tag_verified: Boolean(q.chapter_id && q.chapter_tag_verified),
            section: q.section,
            subtopic: q.subtopic || null,
            concept: q.concept || null,
            source_year: q.source_year,
            source_shift: q.source_shift || null,
            question_type: q.question_type,
            question_text: q.question_text,
            difficulty: q.difficulty,
            positive_marks: q.positive_marks,
            negative_marks: q.negative_marks,
            image_path: q.image_path,
            pdf_page: q.pdf_page,
            pdf_bounding_box: q.pdf_bounding_box,
            verification_status: q.verification_status,
            options: q.options,
            answer_key: {
              accepted_answers: parsedAnswers,
              evaluation_type: q.evaluation_type,
              tolerance: q.tolerance,
              rounding_rule: q.rounding_rule,
              dropped_status: q.dropped_status,
              extracted_raw_answer: q.extracted_raw_answer || null,
              verification_status: q.ak_verification,
              warning_notes: q.warning_notes || null,
            },
            solution: {
              solution_text: q.solution_text || null,
              source_reference: q.source_reference || null,
            },
          };
        }),
      };

      const res = await fetch("/api/admin/tests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to save draft.");
        return null;
      }

      setTestId(data.testId);
      setVersionId(data.versionId);
      setSuccessMsg("Draft saved to PostgreSQL.");
      return { savedTestId: data.testId, savedVersionId: data.versionId };
    } catch {
      setError("Network error while saving draft.");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function handlePdfUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);

    let activeVerId = versionId;
    if (!activeVerId) {
      const saved = await saveDraftToServer();
      if (!saved) return;
      activeVerId = saved.savedVersionId;
    }

    setExtractStatus("Reading PDF with PDF.js...");
    try {
      const report = await extractQuestionsFromPdfFile({
        file,
        enableOcrOnScannedPages: enableOcr,
        onProgress: (msg) => setExtractStatus(msg),
      });

      setPdfPageCount(report.page_count);
      setExtractWarnings(report.warnings);

      const form = new FormData();
      form.append("file", file);
      form.append("bucket", "exam-papers");
      form.append("testVersionId", activeVerId);
      form.append("fileType", "question_paper");
      form.append("pageCount", String(report.page_count));

      const upRes = await fetch("/api/storage/upload", {
        method: "POST",
        body: form,
      });
      const upData = await upRes.json();
      if (!upRes.ok) {
        setError(upData.error || "Failed to upload PDF to private bucket.");
        setExtractStatus(null);
        return;
      }

      setPdfSignedUrl(upData.signedUrl);

      let finalExtracted = report.questions;
      let extractedByAi = false;

      // Automatically invoke Gemini AI PDF reader when deterministic text extraction finds < 2 questions
      if (finalExtracted.length < 2) {
        setExtractStatus(
          "Reading PDF with Gemini AI (4-key failover) to extract questions & equations..."
        );
        try {
          const aiForm = new FormData();
          aiForm.append("file", file);
          aiForm.append("mode", "questions");
          const aiRes = await fetch("/api/admin/ai-extract-pdf", {
            method: "POST",
            body: aiForm,
          });
          const aiData = await aiRes.json();
          if (aiRes.ok && Array.isArray(aiData.questions) && aiData.questions.length > 0) {
            finalExtracted = aiData.questions;
            extractedByAi = true;
            setExtractWarnings([]);
          } else if (!aiRes.ok && aiData.error) {
            setExtractWarnings((prev) => [...prev, `AI fallback: ${aiData.error}`]);
          }
        } catch {
          // Keep deterministic report if AI endpoint fails
        }
      }

      const hasOnlyPlaceholders =
        questions.length === 0 ||
        questions.every((q) => !q.question_text.trim());

      if (finalExtracted.length > 0 && hasOnlyPlaceholders) {
        const mapped: WizardQuestionItem[] = finalExtracted.map((dq, idx) => {
          const subj =
            subjects.find((s) => s.code === dq.subject_code) ?? subjects[0];
          return {
            question_number: idx + 1,
            external_question_id: `Q${String(dq.question_number).padStart(3, "0")}`,
            subject_id: subj.id,
            chapter_id: "",
            chapter_tag_verified: false,
            section: dq.section,
            subtopic: "",
            concept: "",
            source_year: examYear ? Number(examYear) : null,
            source_shift: examShift,
            question_type: dq.question_type,
            question_text: dq.question_text,
            difficulty: "moderate",
            positive_marks: 4,
            negative_marks: 1,
            image_path: null,
            pdf_page: dq.pdf_page,
            pdf_bounding_box: null,
            verification_status: dq.uncertain ? "uncertain" : "pending",
            options: dq.options,
            accepted_answers_raw: "",
            evaluation_type:
              dq.question_type === "mcq" ? "single_option" : "exact_numeric",
            tolerance: 0,
            rounding_rule: "none",
            dropped_status: "active",
            extracted_raw_answer: "",
            ak_verification: "pending",
            warning_notes: dq.warnings.join("; "),
            solution_text: "",
            source_reference: "",
          };
        });
        setQuestions(mapped);
        setMaximumMarks(mapped.length * 4);
      }

      setExtractStatus(
        `Uploaded ${file.name} (${report.page_count} page(s), ${finalExtracted.length} question(s) extracted${extractedByAi ? " via Gemini AI" : ""}).`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "PDF extraction encountered an error."
      );
      setExtractStatus(null);
    }
  }

  async function handleParseAnswerKey(
    overrideRaw?: string,
    overrideFormat?: "csv" | "json" | "text"
  ) {
    setError(null);
    const activeRaw = overrideRaw ?? keyRawInput;
    const activeFormat = overrideFormat ?? keyFormat;
    const res = await fetch("/api/admin/parse-key", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        format: activeFormat,
        rawContent: activeRaw,
        expectedQuestions: questions.map((q) => ({
          question_number: q.question_number,
          question_type: q.question_type,
        })),
      }),
    });
    let data = await res.json();
    if (!res.ok) {
      setError(data.error || "Failed to parse answer key.");
      return;
    }

    // Automatic Gemini AI fallback when deterministic parser finds 0 entries
    if ((data.entries ?? []).length === 0 && activeRaw.trim().length > 0) {
      try {
        const aiRes = await fetch("/api/admin/ai-extract-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "answer_key",
            rawText: activeRaw,
          }),
        });
        const aiData = await aiRes.json();
        if (aiRes.ok && Array.isArray(aiData.entries) && aiData.entries.length > 0) {
          data = aiData;
        }
      } catch {
        // Keep original parse result
      }
    }

    setKeyWarnings(data.globalWarnings ?? []);
    const entryMap = new Map<number, Record<string, unknown>>();
    for (const ent of data.entries ?? []) {
      entryMap.set(Number(ent.question_number), ent);
    }

    const mappedCount = (data.entries ?? []).length;
    if (mappedCount === 0) {
      setSuccessMsg(null);
      setError(
        "Answer-key extraction failed. No valid question-answer pairs were detected."
      );
      return;
    }

    setQuestions((prev) =>
      prev.map((q) => {
        const match = entryMap.get(q.question_number);
        if (!match) return q;
        const warns = Array.isArray(match.warnings)
          ? (match.warnings as string[])
          : [];
        const ansArr = Array.isArray(match.accepted_answers)
          ? (match.accepted_answers as string[])
          : [];
        return {
          ...q,
          accepted_answers_raw: ansArr.join(" | "),
          evaluation_type:
            (match.evaluation_type as EvaluationType) ?? q.evaluation_type,
          tolerance: Number(match.tolerance ?? q.tolerance),
          dropped_status:
            (match.dropped_status as DroppedStatus) ?? q.dropped_status,
          extracted_raw_answer: String(match.extracted_raw_answer ?? ""),
          ak_verification: warns.length > 0 ? "warning" : "verified",
          warning_notes: warns.join("; "),
        };
      })
    );

    setError(null);
    const totalExpected = questions.length;
    if (totalExpected > 0 && mappedCount < totalExpected) {
      const remaining = totalExpected - mappedCount;
      setSuccessMsg(null);
      setKeyWarnings((prev) => [
        `${mappedCount} of ${totalExpected} answers mapped. ${remaining} require manual verification.`,
        ...prev,
      ]);
    } else {
      setSuccessMsg(
        `${mappedCount} of ${Math.max(totalExpected, mappedCount)} answer keys mapped successfully.`
      );
    }
  }

  function updateQuestion(
    index: number,
    updater: (q: WizardQuestionItem) => WizardQuestionItem
  ) {
    setQuestions((prev) =>
      prev.map((item, i) => (i === index ? updater(item) : item))
    );
  }

  function addManualQuestion() {
    const subj =
      subjects.find((s) => s.id === primarySubjectId) ?? subjects[0];
    setQuestions((prev) => {
      const nextNum = prev.length + 1;
      return [
        ...prev,
        {
          question_number: nextNum,
          external_question_id: `Q${nextNum}`,
          subject_id: subj.id,
          chapter_id: primaryChapterId || "",
          chapter_tag_verified: Boolean(primaryChapterId),
          section: "A",
          subtopic: "",
          concept: "",
          source_year: examYear ? Number(examYear) : null,
          source_shift: examShift,
          question_type: "mcq",
          question_text: "",
          difficulty: "moderate",
          positive_marks: 4,
          negative_marks: 1,
          image_path: null,
          pdf_page: 1,
          pdf_bounding_box: null,
          verification_status: "pending",
          options: [
            { option_label: "A", option_text: "" },
            { option_label: "B", option_text: "" },
            { option_label: "C", option_text: "" },
            { option_label: "D", option_text: "" },
          ],
          accepted_answers_raw: "",
          evaluation_type: "single_option",
          tolerance: 0,
          rounding_rule: "none",
          dropped_status: "active",
          extracted_raw_answer: "",
          ak_verification: "pending",
          warning_notes: "",
          solution_text: "",
          source_reference: "",
        },
      ];
    });
    setSelectedQuestionIdx(questions.length);
  }

  function reorderQuestion(fromIdx: number, toIdx: number) {
    if (toIdx < 0 || toIdx >= questions.length) return;
    setQuestions((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(fromIdx, 1);
      copy.splice(toIdx, 0, moved);
      return copy.map((q, idx) => ({ ...q, question_number: idx + 1 }));
    });
    setSelectedQuestionIdx(toIdx);
  }

  async function handlePublish(scheduleIso?: string | null) {
    setError(null);
    const saved = await saveDraftToServer();
    if (!saved) return;

    setSaving(true);
    try {
      const res = await fetch(`/api/admin/tests/${saved.savedTestId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "publish",
          version_id: saved.savedVersionId,
          schedule_at: scheduleIso ?? null,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Publish validation failed.");
        return;
      }
      setPublicationStatus("published");
      setSuccessMsg(
        scheduleIso
          ? "Examination scheduled and notifications dispatched."
          : "Examination published to the JEE DUO Library!"
      );
      router.push(`/tests/${saved.savedTestId}`);
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  async function handlePostPublishKeyCorrection() {
    if (!testId || !versionId) return;
    if (correctionReason.trim().length < 4) {
      setError("Enter an audit reason explaining the published answer-key revision.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      // Fetch current question IDs from server
      const getRes = await fetch(`/api/admin/tests/${testId}`);
      const serverData = await getRes.json();
      const serverQs: Array<{ id: string; question_number: number }> =
        serverData.questions ?? [];

      const updates = questions
        .map((q, idx) => {
          const sq = serverQs.find((s) => s.question_number === idx + 1);
          if (!sq) return null;
          return {
            questionId: sq.id,
            acceptedAnswers: q.accepted_answers_raw
              .split("|")
              .map((a) => a.trim())
              .filter(Boolean),
            evaluationType: q.evaluation_type,
            tolerance: q.tolerance,
            roundingRule: q.rounding_rule,
            droppedStatus: q.dropped_status,
          };
        })
        .filter(Boolean);

      const patchRes = await fetch(`/api/admin/tests/${testId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "correct_published_answer_key",
          version_id: versionId,
          reason: correctionReason.trim(),
          updates,
        }),
      });
      const patchData = await patchRes.json();
      if (!patchRes.ok) {
        setError(patchData.error || "Key correction failed.");
        return;
      }
      setSuccessMsg(
        `Applied answer-key revision v${patchData.newScoringVersion} and recalculated ${patchData.recalculatedAttempts} completed attempt(s) with full audit trail.`
      );
    } finally {
      setSaving(false);
    }
  }

  const activeQ = questions[selectedQuestionIdx];
  const verifiedQuestionsCount = questions.filter(
    (q) => q.verification_status === "verified"
  ).length;
  const verifiedKeysCount = questions.filter(
    (q) =>
      q.ak_verification === "verified" &&
      (q.dropped_status !== "active" || q.accepted_answers_raw.trim().length > 0)
  ).length;

  return (
    <div className="space-y-6">
      {/* Top Step Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="type-page-title text-foreground">
            {testId ? `Configure Examination` : "Create New Examination"}
          </h1>
          <p className="text-xs text-secondary mt-1">
            8-step verified CBT authoring, PDF mapping, and deterministic answer-key validation.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {publicationStatus === "draft" ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => void saveDraftToServer()}
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : "Save Draft"}
            </Button>
          ) : (
            <Badge variant="success">Published Version (Immutable Questions)</Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-1.5">
        {WIZARD_STEPS.map((label, idx) => (
          <button
            key={label}
            type="button"
            onClick={() => setStep(idx)}
            className={`px-2.5 py-2 rounded-lg text-xs font-medium border text-left transition-colors cursor-pointer ${
              step === idx
                ? "bg-accent text-accent-foreground border-accent"
                : "bg-surface text-secondary border-border hover:text-foreground"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div
          role="alert"
          className="p-3.5 rounded-xl border border-error/40 bg-error/10 text-error text-xs flex items-center gap-2"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {successMsg ? (
        <div className="p-3.5 rounded-xl border border-success/40 bg-success/10 text-success text-xs flex items-center gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      ) : null}

      {/* STEP 1: Examination Information */}
      {step === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 1 — Examination Information & Marking Policy</CardTitle>
            <CardDescription>
              Configure title, category defaults (Full Mock 75Q/300M/180m), subjects, and marking rules.
            </CardDescription>
          </CardHeader>
          <CardContent className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <Label htmlFor="wiz-title">Examination Title</Label>
              <Input
                id="wiz-title"
                data-testid="wizard-title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., JEE Main 2025 January Shift 2 Official Paper"
              />
            </div>

            <div>
              <Label htmlFor="wiz-cat">Examination Category</Label>
              <SelectField
                id="wiz-cat"
                value={category}
                onChange={(e) =>
                  handleCategoryChange(e.target.value as TestCategory)
                }
              >
                <option value="full_mock">
                  Full Syllabus Mock (Default: 75Q • 300 Marks • 180 Min)
                </option>
                <option value="subject_test">
                  Subject-Wise Test (Default: 25Q • 100 Marks)
                </option>
                <option value="chapter_test">Chapter-Wise Test</option>
              </SelectField>
            </div>

            <div>
              <Label htmlFor="wiz-diff">Overall Difficulty</Label>
              <SelectField
                id="wiz-diff"
                value={difficulty}
                onChange={(e) =>
                  setDifficulty(
                    e.target.value as "easy" | "moderate" | "hard" | "mixed"
                  )
                }
              >
                <option value="easy">Easy</option>
                <option value="moderate">Moderate</option>
                <option value="hard">Hard</option>
                <option value="mixed">Mixed</option>
              </SelectField>
            </div>

            {category !== "full_mock" ? (
              <>
                <div>
                  <Label htmlFor="wiz-subj">Subject</Label>
                  <SelectField
                    id="wiz-subj"
                    value={primarySubjectId}
                    onChange={(e) => {
                      setPrimarySubjectId(e.target.value);
                      setPrimaryChapterId("");
                    }}
                  >
                    {subjects.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <Label htmlFor="wiz-chap">Primary Chapter (Optional)</Label>
                  <SelectField
                    id="wiz-chap"
                    value={primaryChapterId}
                    onChange={(e) => setPrimaryChapterId(e.target.value)}
                  >
                    <option value="">All / Multiple Chapters</option>
                    {chapters
                      .filter((c) => c.subject_id === primarySubjectId)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </SelectField>
                </div>
              </>
            ) : null}

            <div>
              <Label htmlFor="wiz-dur">Duration (Minutes)</Label>
              <Input
                id="wiz-dur"
                type="number"
                min={1}
                max={360}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
              />
            </div>

            <div>
              <Label htmlFor="wiz-max">Maximum Marks</Label>
              <Input
                id="wiz-max"
                type="number"
                min={4}
                max={1000}
                value={maximumMarks}
                onChange={(e) => setMaximumMarks(Number(e.target.value))}
              />
            </div>

            <div>
              <Label htmlFor="wiz-src">Source</Label>
              <Input
                id="wiz-src"
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="NTA PYQ / Coaching Test Series"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="wiz-yr">Year</Label>
                <Input
                  id="wiz-yr"
                  type="number"
                  value={examYear}
                  onChange={(e) => setExamYear(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="wiz-sh">Shift</Label>
                <Input
                  id="wiz-sh"
                  value={examShift}
                  onChange={(e) => setExamShift(e.target.value)}
                  placeholder="Jan 27 Shift 1"
                />
              </div>
            </div>

            <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-elevated/60 border border-border">
              <div>
                <Label>MCQ Marking (+Correct / −Incorrect)</Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    value={markingPolicy.mcq.correct}
                    onChange={(e) =>
                      setMarkingPolicy((p) => ({
                        ...p,
                        mcq: { ...p.mcq, correct: Number(e.target.value) },
                      }))
                    }
                  />
                  <Input
                    type="number"
                    value={markingPolicy.mcq.incorrect}
                    onChange={(e) =>
                      setMarkingPolicy((p) => ({
                        ...p,
                        mcq: { ...p.mcq, incorrect: Number(e.target.value) },
                      }))
                    }
                  />
                </div>
              </div>

              <div>
                <Label>Numerical Marking (+Correct / −Incorrect)</Label>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    value={markingPolicy.numerical.correct}
                    onChange={(e) =>
                      setMarkingPolicy((p) => ({
                        ...p,
                        numerical: {
                          ...p.numerical,
                          correct: Number(e.target.value),
                        },
                      }))
                    }
                  />
                  <Input
                    type="number"
                    value={markingPolicy.numerical.incorrect}
                    onChange={(e) =>
                      setMarkingPolicy((p) => ({
                        ...p,
                        numerical: {
                          ...p.numerical,
                          incorrect: Number(e.target.value),
                        },
                      }))
                    }
                  />
                </div>
              </div>

              <div>
                <Label>Dropped Question Default Policy</Label>
                <SelectField
                  value={markingPolicy.dropped_policy}
                  onChange={(e) =>
                    setMarkingPolicy((p) => ({
                      ...p,
                      dropped_policy: e.target
                        .value as MarkingPolicy["dropped_policy"],
                    }))
                  }
                >
                  <option value="full_marks_to_all">Full bonus marks to all</option>
                  <option value="full_marks_if_attempted">
                    Bonus marks only if attempted
                  </option>
                  <option value="exclude_from_total">
                    Exclude from maximum marks
                  </option>
                </SelectField>
              </div>
            </div>

            <div className="md:col-span-2">
              <Label htmlFor="wiz-desc">Description</Label>
              <Textarea
                id="wiz-desc"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Syllabus coverage notes or paper origin..."
              />
            </div>

            <div className="md:col-span-2">
              <Label htmlFor="wiz-inst">Candidate Instructions</Label>
              <Textarea
                id="wiz-inst"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
              />
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 2: Upload Question Paper & Presentation Mode */}
      {step === 1 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Step 2 — Question Paper Upload & Presentation Mode
            </CardTitle>
            <CardDescription>
              Choose Mode A (Structured CBT), Mode B (Original PDF Split-Screen), or Hybrid. Mode B remains reliable even for complex scanned diagrams and organic chemistry structures.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {(
                [
                  {
                    mode: "structured",
                    title: "Mode A — Structured CBT",
                    desc: "Native NTA question cards with KaTeX mathematical equations and diagram images.",
                  },
                  {
                    mode: "original_pdf",
                    title: "Mode B — Original PDF Exam",
                    desc: "Split-screen original PDF question paper alongside native NTA answer palette & timer.",
                  },
                  {
                    mode: "hybrid",
                    title: "Hybrid (Both Modes)",
                    desc: "Students can toggle between Structured CBT and Original PDF view during the exam.",
                  },
                ] as const
              ).map((item) => (
                <button
                  key={item.mode}
                  type="button"
                  onClick={() => setPresentationMode(item.mode)}
                  className={`p-4 rounded-xl border text-left transition-colors cursor-pointer ${
                    presentationMode === item.mode
                      ? "border-accent bg-accent/10"
                      : "border-border bg-elevated/40 hover:border-border-strong"
                  }`}
                >
                  <div className="font-semibold text-sm text-foreground">
                    {item.title}
                  </div>
                  <p className="text-xs text-secondary mt-1">{item.desc}</p>
                </button>
              ))}
            </div>

            <div className="p-4 rounded-xl border border-dashed border-border-strong bg-elevated/40 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-foreground">
                    Upload Question Paper PDF (Private Bucket)
                  </div>
                  <p className="text-xs text-secondary">
                    Supports text-based, multi-column, and scanned PDFs with physics diagrams & chemical structures.
                  </p>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-secondary cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enableOcr}
                    onChange={(e) => setEnableOcr(e.target.checked)}
                    className="rounded border-border"
                  />
                  Enable Optional Local OCR (Tesseract.js) for scanned pages
                </label>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-medium cursor-pointer hover:bg-accent-hover">
                  <Upload className="h-3.5 w-3.5" />
                  Select Question Paper PDF
                  <input
                    type="file"
                    accept="application/pdf"
                    data-testid="upload-paper-pdf"
                    onChange={handlePdfUpload}
                    className="hidden"
                  />
                </label>

                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() =>
                    generateTemplateQuestions(
                      category === "full_mock"
                        ? 75
                        : category === "subject_test"
                        ? 25
                        : 15
                    )
                  }
                >
                  <Layers className="h-3.5 w-3.5" />
                  Generate{" "}
                  {category === "full_mock"
                    ? "75-Question JEE Main Grid"
                    : category === "subject_test"
                    ? "25-Question Subject Grid"
                    : "15-Question Chapter Grid"}
                </Button>
              </div>

              {extractStatus ? (
                <div className="text-xs text-secondary flex items-center gap-2">
                  <Sparkles className="h-3.5 w-3.5 text-accent" />
                  {extractStatus}
                </div>
              ) : null}

              {extractWarnings.map((w, idx) => (
                <div
                  key={idx}
                  className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2"
                >
                  {w}
                </div>
              ))}
            </div>

            {pdfSignedUrl ? (
              <div className="h-[460px]">
                <PdfPageViewer pdfUrl={pdfSignedUrl} targetPage={1} />
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {step === 2 ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ImagePlus className="h-4 w-4 text-accent" />
              Question Diagrams (Separate from Question Paper)
            </CardTitle>
            <CardDescription>
              Upload a multi-diagram PDF (e.g. Q009, Q012, Q035, Q041, Q060) or individual diagram images named by question number. Each diagram is automatically cropped and assigned to its question.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-medium cursor-pointer hover:bg-accent-hover">
                <ImagePlus className="h-3.5 w-3.5" />
                {bulkUploadingDiagrams
                  ? "Cropping & Assigning Diagrams…"
                  : "Upload Diagram PDF or Images by Q#"}
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp,image/svg+xml,application/pdf"
                  disabled={bulkUploadingDiagrams}
                  onChange={handleBulkDiagramUpload}
                  className="hidden"
                />
              </label>
              <span className="text-xs text-secondary">
                {questions.filter((q) => Boolean(q.image_path)).length} diagram(s) currently attached
              </span>
            </div>

            {questions.some((q) => Boolean(q.image_path)) ? (
              <div className="flex flex-wrap gap-2">
                {questions
                  .filter((q) => Boolean(q.image_path))
                  .map((q) => (
                    <Badge key={q.question_number} variant="success">
                      Q{q.question_number} ✓
                    </Badge>
                  ))}
              </div>
            ) : (
              <p className="text-xs text-secondary">
                No diagrams attached yet. First upload your Question Paper PDF above (so questions exist), then upload your Diagram PDF here.
              </p>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 3: PDF Extraction Review & Question Editor */}
      {step === 2 ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <Card className="lg:col-span-4">
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle>Questions ({questions.length})</CardTitle>
                <CardDescription>
                  Verified: {verifiedQuestionsCount} / {questions.length}
                </CardDescription>
              </div>
              <Button
                type="button"
                size="xs"
                data-testid="add-manual-question"
                onClick={addManualQuestion}
              >
                <Plus className="h-3.5 w-3.5" />
                Add Q
              </Button>
            </CardHeader>
            <CardContent className="space-y-2 max-h-[540px] overflow-y-auto">
              {questions.length === 0 ? (
                <p className="text-xs text-secondary py-6 text-center">
                  No questions yet. Upload a PDF or click &ldquo;Add Q&rdquo; to author manually.
                </p>
              ) : (
                questions.map((q, idx) => (
                  <div
                    key={idx}
                    className={`flex items-center justify-between gap-2 p-2.5 rounded-lg border text-xs ${
                      selectedQuestionIdx === idx
                        ? "border-accent bg-accent/10"
                        : "border-border bg-elevated/40"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedQuestionIdx(idx)}
                      className="flex-1 text-left truncate font-medium cursor-pointer"
                    >
                      Q{idx + 1} • {q.question_type.toUpperCase()} (P.{q.pdf_page ?? 1})
                    </button>
                    <Badge
                      variant={
                        q.verification_status === "verified"
                          ? "success"
                          : q.verification_status === "uncertain"
                          ? "warning"
                          : "outline"
                      }
                    >
                      {q.verification_status}
                    </Badge>
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        aria-label="Move question up"
                        onClick={() => reorderQuestion(idx, idx - 1)}
                        className="p-1 text-secondary hover:text-foreground"
                      >
                        <ArrowUp className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        aria-label="Move question down"
                        onClick={() => reorderQuestion(idx, idx + 1)}
                        className="p-1 text-secondary hover:text-foreground"
                      >
                        <ArrowDown className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))
              )}

              {questions.length > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    setQuestions((prev) =>
                      prev.map((q) => ({ ...q, verification_status: "verified" }))
                    )
                  }
                  className="w-full mt-2"
                >
                  Mark All {questions.length} Questions Verified
                </Button>
              ) : null}
            </CardContent>
          </Card>

          <Card className="lg:col-span-8">
            <CardHeader>
              <CardTitle>
                {activeQ
                  ? `Edit Question #${selectedQuestionIdx + 1}`
                  : "Select or Create a Question"}
              </CardTitle>
              <CardDescription>
                Supports LaTeX mathematical expressions ($...$ or $$...$$), cropped diagram upload, and PDF page mapping.
              </CardDescription>
            </CardHeader>
            <CardContent>
              {!activeQ ? (
                <p className="text-sm text-secondary py-8 text-center">
                  Click &ldquo;Add Q&rdquo; to create your first question.
                </p>
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div>
                      <Label>Subject</Label>
                      <SelectField
                        value={activeQ.subject_id}
                        onChange={(e) =>
                          updateQuestion(selectedQuestionIdx, (q) => ({
                            ...q,
                            subject_id: e.target.value,
                            chapter_id: "",
                          }))
                        }
                      >
                        {subjects.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </SelectField>
                    </div>

                    <div>
                      <Label>Question Type</Label>
                      <SelectField
                        value={activeQ.question_type}
                        onChange={(e) => {
                          const qt = e.target.value as QuestionType;
                          updateQuestion(selectedQuestionIdx, (q) => ({
                            ...q,
                            question_type: qt,
                            section: qt === "numerical" ? "B" : "A",
                            evaluation_type:
                              qt === "numerical"
                                ? "exact_numeric"
                                : "single_option",
                            options:
                              qt === "mcq" && q.options.length === 0
                                ? [
                                    { option_label: "A", option_text: "" },
                                    { option_label: "B", option_text: "" },
                                    { option_label: "C", option_text: "" },
                                    { option_label: "D", option_text: "" },
                                  ]
                                : q.options,
                          }));
                        }}
                      >
                        <option value="mcq">MCQ (4 Options)</option>
                        <option value="numerical">Numerical Value</option>
                      </SelectField>
                    </div>

                    <div>
                      <Label>PDF Page Reference</Label>
                      <Input
                        type="number"
                        min={1}
                        value={activeQ.pdf_page ?? 1}
                        onChange={(e) =>
                          updateQuestion(selectedQuestionIdx, (q) => ({
                            ...q,
                            pdf_page: Number(e.target.value) || 1,
                          }))
                        }
                      />
                    </div>

                    <div>
                      <Label>Verification Status</Label>
                      <SelectField
                        value={activeQ.verification_status}
                        onChange={(e) =>
                          updateQuestion(selectedQuestionIdx, (q) => ({
                            ...q,
                            verification_status: e.target
                              .value as WizardQuestionItem["verification_status"],
                          }))
                        }
                      >
                        <option value="pending">Pending</option>
                        <option value="uncertain">Uncertain</option>
                        <option value="verified">Verified</option>
                      </SelectField>
                    </div>
                  </div>

                  <div>
                    <Label>Question Stem (Text & KaTeX LaTeX)</Label>
                    <Textarea
                      data-testid="question-stem-input"
                      value={activeQ.question_text}
                      onChange={(e) =>
                        updateQuestion(selectedQuestionIdx, (q) => ({
                          ...q,
                          question_text: e.target.value,
                        }))
                      }
                      placeholder="Enter question text, e.g. Evaluate $\int_0^{\pi/2} \sin^2 x\,dx$"
                    />
                    {activeQ.question_text ? (
                      <div className="mt-2 p-3 rounded-lg bg-elevated/60 border border-border text-sm">
                        <div className="text-[11px] text-muted mb-1">
                          Live KaTeX Preview:
                        </div>
                        <MathText text={activeQ.question_text} />
                      </div>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-elevated text-xs cursor-pointer hover:border-border-strong">
                      <Upload className="h-3.5 w-3.5" />
                      Upload Question Diagram / Crop Image
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={async (ev) => {
                          const img = ev.target.files?.[0];
                          if (!img) return;
                          const fd = new FormData();
                          fd.append("file", img);
                          fd.append("bucket", "question-assets");
                          const r = await fetch("/api/storage/upload", {
                            method: "POST",
                            body: fd,
                          });
                          const d = await r.json();
                          if (r.ok) {
                            updateQuestion(selectedQuestionIdx, (q) => ({
                              ...q,
                              image_path: d.storagePath,
                            }));
                          }
                        }}
                      />
                    </label>

                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setQuestions((prev) =>
                          prev
                            .filter((_, i) => i !== selectedQuestionIdx)
                            .map((q, idx) => ({ ...q, question_number: idx + 1 }))
                        );
                        setSelectedQuestionIdx((idx) => Math.max(0, idx - 1));
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-error" />
                      Remove Question
                    </Button>
                  </div>

                  {activeQ.question_type === "mcq" ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {activeQ.options.map((opt, oIdx) => (
                        <div key={opt.option_label}>
                          <Label>Option ({opt.option_label})</Label>
                          <Input
                            data-testid={`option-input-${opt.option_label}`}
                            value={opt.option_text}
                            onChange={(e) =>
                              updateQuestion(selectedQuestionIdx, (q) => ({
                                ...q,
                                options: q.options.map((item, k) =>
                                  k === oIdx
                                    ? { ...item, option_text: e.target.value }
                                    : item
                                ),
                              }))
                            }
                            placeholder={`Option ${opt.option_label} text or LaTeX`}
                          />
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* STEP 4: Answer Key Upload & Verification Table */}
      {step === 3 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Step 4 — Answer Key Upload & Verification Table ({verifiedKeysCount} /{" "}
              {questions.length} Verified)
            </CardTitle>
            <CardDescription>
              Import answer keys via CSV, JSON, or PDF text, or enter answers directly. Missing, duplicate, or type-mismatched answers are flagged automatically.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {publicationStatus === "draft" ? (
              <div className="p-4 rounded-xl bg-elevated/50 border border-border space-y-3">
                <div className="flex flex-wrap items-center gap-3">
                  <SelectField
                    value={keyFormat}
                    onChange={(e) =>
                      setKeyFormat(e.target.value as "csv" | "json" | "text")
                    }
                    className="w-44"
                  >
                    <option value="csv">CSV (q_no,answer)</option>
                    <option value="json">JSON</option>
                    <option value="text">Extracted PDF / Free Text</option>
                  </SelectField>

                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-border bg-surface text-xs cursor-pointer">
                    <FileText className="h-3.5 w-3.5" />
                    Load CSV / JSON / PDF File
                    <input
                      type="file"
                      accept=".csv,.json,.txt,application/pdf"
                      className="hidden"
                      onChange={async (ev) => {
                        const f = ev.target.files?.[0];
                        if (!f) return;
                        if (
                          f.type === "application/pdf" ||
                          f.name.toLowerCase().endsWith(".pdf")
                        ) {
                          const rep = await extractQuestionsFromPdfFile({ file: f });
                          const extractedText = rep.raw_page_texts
                            .map((p) => p.text)
                            .join("\n");
                          setKeyFormat("text");
                          setKeyRawInput(extractedText);
                          await handleParseAnswerKey(extractedText, "text");
                        } else {
                          const fmt = f.name.toLowerCase().endsWith(".json")
                            ? "json"
                            : f.name.toLowerCase().endsWith(".csv")
                            ? "csv"
                            : "text";
                          const txt = await f.text();
                          setKeyFormat(fmt);
                          setKeyRawInput(txt);
                          await handleParseAnswerKey(txt, fmt);
                        }
                      }}
                    />
                  </label>

                  <Button
                    type="button"
                    size="sm"
                    onClick={() => void handleParseAnswerKey()}
                  >
                    Parse & Validate Key
                  </Button>

                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={aiEnriching || questions.length === 0}
                    onClick={() => void handleAiAutoFillRemaining()}
                  >
                    {aiEnriching
                      ? "AI Filling Solutions & Tags…"
                      : "Auto-Fill Solutions & Tags with AI"}
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="verify-all-keys"
                    onClick={() =>
                      setQuestions((prev) =>
                        prev.map((q) => ({
                          ...q,
                          ak_verification:
                            q.dropped_status !== "active" ||
                            q.accepted_answers_raw.trim().length > 0
                              ? "verified"
                              : "warning",
                        }))
                      )
                    }
                  >
                    Mark Populated Keys Verified
                  </Button>
                </div>

                <Textarea
                  value={keyRawInput}
                  onChange={(e) => setKeyRawInput(e.target.value)}
                  placeholder={
                    keyFormat === "csv"
                      ? "1,B\n2,A|C\n3,DROP\n21,9.8"
                      : keyFormat === "json"
                      ? '[{"question_number":1,"answer":"B"},{"question_number":21,"answer":"9.8","tolerance":0.05}]'
                      : "1. (B)  2. (C)  21. 9.8"
                  }
                />

                {keyWarnings.map((w, idx) => (
                  <div
                    key={idx}
                    className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-lg px-3 py-2"
                  >
                    {w}
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 rounded-xl border border-warning/40 bg-warning/10 space-y-3">
                <div className="text-xs font-semibold text-warning">
                  Auditable Post-Publication Answer Key Correction Workflow
                </div>
                <p className="text-xs text-secondary">
                  Editing answers below and applying a correction preserves original responses, snapshots original results, logs an audit record, recalculates finalised attempts, and notifies affected students.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Input
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder="Official NTA key challenge / correction reason..."
                    className="max-w-md"
                  />
                  <Button
                    type="button"
                    variant="warning"
                    size="sm"
                    disabled={saving}
                    onClick={() => void handlePostPublishKeyCorrection()}
                  >
                    Apply Versioned Key Correction & Recalculate
                  </Button>
                </div>
              </div>
            )}

            <div className="overflow-x-auto rounded-xl border border-border">
              <table className="w-full text-xs">
                <thead className="bg-elevated text-secondary border-b border-border">
                  <tr>
                    <th className="p-2.5 text-left">Q#</th>
                    <th className="p-2.5 text-left">Subject</th>
                    <th className="p-2.5 text-left">Type</th>
                    <th className="p-2.5 text-left">Extracted</th>
                    <th className="p-2.5 text-left">
                      Accepted Answer(s) (pipe | for multi)
                    </th>
                    <th className="p-2.5 text-left">Evaluation / Dropped</th>
                    <th className="p-2.5 text-left">Tolerance</th>
                    <th className="p-2.5 text-left">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {questions.map((q, idx) => {
                    const subjName =
                      subjects.find((s) => s.id === q.subject_id)?.name ?? "—";
                    return (
                      <tr key={idx} className="hover:bg-elevated/30">
                        <td className="p-2.5 font-semibold tabular-nums">
                          #{idx + 1}
                        </td>
                        <td className="p-2.5">{subjName}</td>
                        <td className="p-2.5 uppercase">{q.question_type}</td>
                        <td className="p-2.5 text-secondary tabular-nums">
                          {q.extracted_raw_answer || "—"}
                        </td>
                        <td className="p-2.5">
                          <Input
                            data-testid={`answer-key-input-${idx + 1}`}
                            value={q.accepted_answers_raw}
                            onChange={(e) =>
                              updateQuestion(idx, (cur) => ({
                                ...cur,
                                accepted_answers_raw: e.target.value,
                                ak_verification:
                                  e.target.value.trim().length > 0
                                    ? "verified"
                                    : "pending",
                              }))
                            }
                            placeholder={
                              q.question_type === "mcq" ? "A / B / A|C" : "9.8"
                            }
                            className="h-8 text-xs w-32"
                          />
                        </td>
                        <td className="p-2.5">
                          <SelectField
                            value={
                              q.dropped_status !== "active"
                                ? q.dropped_status
                                : q.evaluation_type
                            }
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val.startsWith("dropped_")) {
                                updateQuestion(idx, (cur) => ({
                                  ...cur,
                                  dropped_status: val as DroppedStatus,
                                  evaluation_type: "dropped",
                                  ak_verification: "verified",
                                }));
                              } else {
                                updateQuestion(idx, (cur) => ({
                                  ...cur,
                                  dropped_status: "active",
                                  evaluation_type: val as EvaluationType,
                                }));
                              }
                            }}
                            className="h-8 text-xs w-44"
                          >
                            {q.question_type === "mcq" ? (
                              <>
                                <option value="single_option">Single MCQ Option</option>
                                <option value="multi_accepted_option">
                                  Multiple Accepted Options
                                </option>
                              </>
                            ) : (
                              <>
                                <option value="exact_numeric">Exact Numeric</option>
                                <option value="rounded_numeric">
                                  Rounded (2 Decimals)
                                </option>
                                <option value="tolerance_numeric">
                                  Explicit Tolerance (±)
                                </option>
                              </>
                            )}
                            <option value="dropped_bonus_all">
                              Dropped (Bonus to All)
                            </option>
                            <option value="dropped_bonus_attempted">
                              Dropped (Bonus if Attempted)
                            </option>
                            <option value="dropped_exclude">
                              Dropped (Exclude from Max)
                            </option>
                          </SelectField>
                        </td>
                        <td className="p-2.5">
                          {q.question_type === "numerical" ? (
                            <Input
                              type="number"
                              step="0.01"
                              min={0}
                              value={q.tolerance}
                              onChange={(e) =>
                                updateQuestion(idx, (cur) => ({
                                  ...cur,
                                  tolerance: Number(e.target.value) || 0,
                                }))
                              }
                              className="h-8 text-xs w-20"
                            />
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="p-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateQuestion(idx, (cur) => ({
                                ...cur,
                                ak_verification:
                                  cur.ak_verification === "verified"
                                    ? "pending"
                                    : "verified",
                              }))
                            }
                            className="cursor-pointer"
                          >
                            <Badge
                              variant={
                                q.ak_verification === "verified"
                                  ? "success"
                                  : q.ak_verification === "warning"
                                  ? "warning"
                                  : "outline"
                              }
                            >
                              {q.ak_verification}
                            </Badge>
                          </button>
                          {q.warning_notes ? (
                            <div className="text-[11px] text-warning mt-1 max-w-44">
                              {q.warning_notes}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 5: Detailed Solutions */}
      {step === 4 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 5 — Detailed Solutions (Optional)</CardTitle>
            <CardDescription>
              Upload a Solution PDF (auto-maps Q001–Q075 solutions and stores the PDF in Supabase Storage) or author step-by-step LaTeX explanations below.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center gap-3 p-3.5 rounded-xl border border-border bg-elevated/40">
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-accent text-accent-foreground text-xs font-medium cursor-pointer hover:bg-accent-hover">
                <Upload className="h-3.5 w-3.5" />
                {uploadingSolutionPdf
                  ? "Uploading & Extracting Solutions…"
                  : "Upload Solution PDF"}
                <input
                  type="file"
                  accept="application/pdf"
                  disabled={uploadingSolutionPdf}
                  onChange={handleSolutionPdfUpload}
                  className="hidden"
                />
              </label>
              <span className="text-xs text-secondary">
                {questions.filter((q) => Boolean(q.solution_text.trim())).length} /{" "}
                {questions.length} questions have detailed solutions
              </span>
            </div>

            {questions.length === 0 ? (
              <p className="text-xs text-secondary">Add questions first.</p>
            ) : (
              questions.slice(0, 30).map((q, idx) => (
                <div
                  key={idx}
                  className="p-3.5 rounded-xl border border-border bg-elevated/30 space-y-2"
                >
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>
                      Question #{idx + 1} (Key:{" "}
                      {q.accepted_answers_raw || q.dropped_status})
                    </span>
                    <Input
                      value={q.source_reference}
                      onChange={(e) =>
                        updateQuestion(idx, (cur) => ({
                          ...cur,
                          source_reference: e.target.value,
                        }))
                      }
                      placeholder="Source reference (optional)"
                      className="h-7 text-xs w-56"
                    />
                  </div>
                  <Textarea
                    value={q.solution_text}
                    onChange={(e) =>
                      updateQuestion(idx, (cur) => ({
                        ...cur,
                        solution_text: e.target.value,
                      }))
                    }
                    placeholder="Step-by-step derivation with LaTeX ($...$). Leave blank if unavailable."
                    className="min-h-[64px]"
                  />
                </div>
              ))
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 6: Question Tagging */}
      {step === 5 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 6 — Verified Syllabus & Chapter Tagging</CardTitle>
            <CardDescription>
              Chapter-level analytics strictly use verified chapter tags. Untagged questions are grouped under &ldquo;Unclassified&rdquo;.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-elevated text-secondary border-b border-border">
                <tr>
                  <th className="p-2 text-left">Q#</th>
                  <th className="p-2 text-left">Subject</th>
                  <th className="p-2 text-left">Chapter</th>
                  <th className="p-2 text-left">Verified Tag</th>
                  <th className="p-2 text-left">Subtopic / Concept</th>
                  <th className="p-2 text-left">Difficulty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {questions.map((q, idx) => (
                  <tr key={idx}>
                    <td className="p-2 font-semibold tabular-nums">#{idx + 1}</td>
                    <td className="p-2">
                      <SelectField
                        value={q.subject_id}
                        onChange={(e) =>
                          updateQuestion(idx, (cur) => ({
                            ...cur,
                            subject_id: e.target.value,
                            chapter_id: "",
                          }))
                        }
                        className="h-8 text-xs w-36"
                      >
                        {subjects.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </SelectField>
                    </td>
                    <td className="p-2">
                      <SelectField
                        value={q.chapter_id}
                        onChange={(e) =>
                          updateQuestion(idx, (cur) => ({
                            ...cur,
                            chapter_id: e.target.value,
                            chapter_tag_verified: Boolean(e.target.value),
                          }))
                        }
                        className="h-8 text-xs w-56"
                      >
                        <option value="">Unclassified</option>
                        {chapters
                          .filter((c) => c.subject_id === q.subject_id)
                          .map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                      </SelectField>
                    </td>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={Boolean(q.chapter_id && q.chapter_tag_verified)}
                        disabled={!q.chapter_id}
                        onChange={(e) =>
                          updateQuestion(idx, (cur) => ({
                            ...cur,
                            chapter_tag_verified: e.target.checked,
                          }))
                        }
                      />
                    </td>
                    <td className="p-2">
                      <Input
                        value={q.concept}
                        onChange={(e) =>
                          updateQuestion(idx, (cur) => ({
                            ...cur,
                            concept: e.target.value,
                          }))
                        }
                        placeholder="Concept tag"
                        className="h-8 text-xs w-44"
                      />
                    </td>
                    <td className="p-2">
                      <SelectField
                        value={q.difficulty}
                        onChange={(e) =>
                          updateQuestion(idx, (cur) => ({
                            ...cur,
                            difficulty: e.target.value as DifficultyLevel,
                          }))
                        }
                        className="h-8 text-xs w-28"
                      >
                        <option value="easy">Easy</option>
                        <option value="moderate">Moderate</option>
                        <option value="hard">Hard</option>
                      </SelectField>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 7: Student-View Examination Preview & Validation */}
      {step === 6 ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div>
              <CardTitle>Step 7 — Complete Student-View Preview</CardTitle>
              <CardDescription>
                Inspect question rendering, KaTeX math, marking indicators, and layout responsiveness.
              </CardDescription>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant={previewViewport === "desktop" ? "default" : "outline"}
                size="xs"
                onClick={() => setPreviewViewport("desktop")}
              >
                <Eye className="h-3.5 w-3.5" />
                Desktop
              </Button>
              <Button
                type="button"
                variant={previewViewport === "mobile" ? "default" : "outline"}
                size="xs"
                onClick={() => setPreviewViewport("mobile")}
              >
                Mobile (390px)
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="p-3 rounded-lg bg-elevated border border-border">
                <div className="text-xs text-secondary">Total Questions</div>
                <div className="text-lg font-semibold tabular-nums">
                  {questions.length}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated border border-border">
                <div className="text-xs text-secondary">Verified Questions</div>
                <div className="text-lg font-semibold tabular-nums">
                  {verifiedQuestionsCount} / {questions.length}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated border border-border">
                <div className="text-xs text-secondary">Verified Keys</div>
                <div className="text-lg font-semibold tabular-nums">
                  {verifiedKeysCount} / {questions.length}
                </div>
              </div>
              <div className="p-3 rounded-lg bg-elevated border border-border">
                <div className="text-xs text-secondary">Marks / Duration</div>
                <div className="text-lg font-semibold tabular-nums">
                  {maximumMarks}M • {durationMinutes}m
                </div>
              </div>
            </div>

            <div
              className={`mx-auto rounded-xl border border-border-strong bg-background p-4 space-y-4 ${
                previewViewport === "mobile" ? "max-w-[390px]" : "w-full"
              }`}
            >
              {activeQ ? (
                <>
                  <div className="flex items-center justify-between border-b border-border pb-2.5 text-xs">
                    <span className="font-semibold">
                      Question {selectedQuestionIdx + 1} ({activeQ.question_type.toUpperCase()})
                    </span>
                    <Badge variant="outline">
                      +{activeQ.positive_marks} / −{activeQ.negative_marks}
                    </Badge>
                  </div>
                  <MathText text={activeQ.question_text || "(Empty question stem)"} />
                  {activeQ.question_type === "mcq" ? (
                    <div className="space-y-2">
                      {activeQ.options.map((o) => (
                        <div
                          key={o.option_label}
                          className="p-2.5 rounded-lg border border-border bg-surface text-sm flex items-start gap-2.5"
                        >
                          <span className="font-semibold text-secondary">
                            ({o.option_label})
                          </span>
                          <MathText text={o.option_text} />
                        </div>
                      ))}
                    </div>
                  ) : (
                    <Input
                      disabled
                      placeholder="Student numerical value input"
                      className="max-w-xs"
                    />
                  )}
                </>
              ) : (
                <p className="text-xs text-secondary">No questions to preview.</p>
              )}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* STEP 8: Publish / Schedule / Version Controls */}
      {step === 7 ? (
        <Card>
          <CardHeader>
            <CardTitle>Step 8 — Verification Gate & Publication</CardTitle>
            <CardDescription>
              Examinations cannot be published until every question and answer key is verified. Published versions are immutable to protect historical attempts.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="p-4 rounded-xl bg-elevated/60 border border-border space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span>Title configured</span>
                <Badge variant={title.trim().length >= 2 ? "success" : "error"}>
                  {title.trim().length >= 2 ? "Ready" : "Missing"}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span>Questions verified</span>
                <Badge
                  variant={
                    questions.length > 0 &&
                    verifiedQuestionsCount === questions.length
                      ? "success"
                      : "warning"
                  }
                >
                  {verifiedQuestionsCount} / {questions.length}
                </Badge>
              </div>
              <div className="flex items-center justify-between">
                <span>Answer key completeness & verification</span>
                <Badge
                  variant={
                    questions.length > 0 && verifiedKeysCount === questions.length
                      ? "success"
                      : "warning"
                  }
                >
                  {verifiedKeysCount} / {questions.length}
                </Badge>
              </div>
            </div>

            {publicationStatus === "draft" ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border border-border bg-surface space-y-3">
                  <div className="font-semibold text-sm">Publish Immediately</div>
                  <p className="text-xs text-secondary">
                    Makes this examination available in the Library for both Kunal and Vaishnavi and sends an in-app notification.
                  </p>
                  <Button
                    type="button"
                    data-testid="publish-exam-now"
                    disabled={saving}
                    onClick={() => void handlePublish(null)}
                  >
                    <Send className="h-4 w-4" />
                    {saving ? "Publishing..." : "Validate & Publish Now"}
                  </Button>
                </div>

                <div className="p-4 rounded-xl border border-border bg-surface space-y-3">
                  <div className="font-semibold text-sm">
                    Schedule Availability Window
                  </div>
                  <Input
                    type="datetime-local"
                    value={availableFrom}
                    onChange={(e) => setAvailableFrom(e.target.value)}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={saving || !availableFrom}
                    onClick={() =>
                      void handlePublish(new Date(availableFrom).toISOString())
                    }
                  >
                    Validate & Schedule Examination
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={async () => {
                    if (!testId) return;
                    const res = await fetch(`/api/admin/tests/${testId}`, {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "create_revised_version" }),
                    });
                    if (res.ok) {
                      window.location.reload();
                    }
                  }}
                >
                  Create New Draft Version (Preserve Current Attempts)
                </Button>

                <Button
                  type="button"
                  variant="outline"
                  onClick={async () => {
                    if (!testId) return;
                    const res = await fetch(`/api/admin/tests/${testId}`, {
                      method: "PATCH",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ action: "duplicate" }),
                    });
                    const d = await res.json();
                    if (res.ok && d.duplicatedTestId) {
                      router.push(`/admin/tests/${d.duplicatedTestId}/edit`);
                    }
                  }}
                >
                  Duplicate Examination
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      ) : null}

      {/* Step Footer Navigation */}
      <div className="flex items-center justify-between pt-2">
        <Button
          type="button"
          variant="outline"
          disabled={step === 0}
          onClick={() => setStep((s) => Math.max(0, s - 1))}
        >
          Previous Step
        </Button>
        <Button
          type="button"
          variant="secondary"
          disabled={step === WIZARD_STEPS.length - 1}
          onClick={() => setStep((s) => Math.min(WIZARD_STEPS.length - 1, s + 1))}
        >
          Next Step
        </Button>
      </div>
    </div>
  );
}
