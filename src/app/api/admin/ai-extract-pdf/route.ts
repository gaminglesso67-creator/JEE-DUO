import { NextResponse, type NextRequest } from "next/server";
import { getAuthenticatedUser } from "@/lib/auth/session";
import { callGeminiPdfWithFailover } from "@/lib/paper-generator/ai-keys";
import type { QuestionType, SubjectCode } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  const user = await getAuthenticatedUser();
  if (!user || !user.isAdmin) {
    return NextResponse.json(
      { error: "FORBIDDEN: Administrator privileges required." },
      { status: 403 }
    );
  }

  try {
    const contentType = request.headers.get("content-type") ?? "";
    let mode: "questions" | "answer_key" | "enrich_remaining" | "detect_diagrams" = "questions";
    let pdfBase64: string | undefined;
    let imageBase64: string | undefined;
    let rawText = "";
    let enrichItems: Array<{
      question_number: number;
      subject: string;
      question_type: string;
      question_text: string;
      answer: string;
    }> = [];
    let availableChapters: string[] = [];

    if (contentType.includes("multipart/form-data")) {
      const formData = await request.formData();
      mode =
        formData.get("mode") === "answer_key" ? "answer_key" : "questions";
      const file = formData.get("file");
      if (file instanceof File) {
        if (file.size > 18 * 1024 * 1024) {
          return NextResponse.json(
            { error: "PDF exceeds 18 MB limit for direct AI extraction." },
            { status: 400 }
          );
        }
        const buf = Buffer.from(await file.arrayBuffer());
        pdfBase64 = buf.toString("base64");
      }
      const txt = formData.get("rawText");
      if (typeof txt === "string") rawText = txt;
    } else {
      const body = (await request.json().catch(() => null)) as {
        mode?: "questions" | "answer_key" | "enrich_remaining" | "detect_diagrams";
        rawText?: string;
        imageBase64?: string;
        items?: typeof enrichItems;
        chapters?: string[];
      } | null;
      mode =
        body?.mode === "answer_key"
          ? "answer_key"
          : body?.mode === "enrich_remaining"
          ? "enrich_remaining"
          : body?.mode === "detect_diagrams"
          ? "detect_diagrams"
          : "questions";
      rawText = body?.rawText ?? "";
      imageBase64 = body?.imageBase64;
      if (Array.isArray(body?.items)) enrichItems = body.items;
      if (Array.isArray(body?.chapters)) availableChapters = body.chapters;
    }

    if (mode === "detect_diagrams") {
      if (!imageBase64) {
        return NextResponse.json(
          { error: "Provide imageBase64 for diagram detection." },
          { status: 400 }
        );
      }
      const detectPrompt = `Inspect this JEE Main diagram sheet page. Identify every question diagram on the page (labeled like Q009, Q012, Q035, Q041, Q060, etc.) and return its vertical bounding range as percentages of page height (0 to 100).
Return STRICT JSON:
{
  "diagrams": [
    { "question_number": 9, "y_start_pct": 12, "y_end_pct": 49 }
  ]
}`;
      const aiRes = await callGeminiPdfWithFailover({
        prompt: detectPrompt,
        pdfBase64: imageBase64,
        mimeType: "image/png",
        model: "gemini-2.5-flash",
      });
      if (!aiRes.ok || !aiRes.text) {
        return NextResponse.json(
          { error: aiRes.error || "Gemini diagram detection failed." },
          { status: 502 }
        );
      }
      const cleaned = aiRes.text
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const parsed = JSON.parse(cleaned) as { diagrams?: unknown[] };
      return NextResponse.json({
        diagrams: Array.isArray(parsed.diagrams) ? parsed.diagrams : [],
      });
    }

    if (mode === "enrich_remaining") {
      if (enrichItems.length === 0) {
        return NextResponse.json(
          { error: "Provide at least one question to enrich." },
          { status: 400 }
        );
      }
      const enrichPrompt = `You are a JEE Main academic expert. For each question below (with its verified answer), provide:
1. "chapter_name": choose the closest matching chapter from this official list: ${availableChapters.slice(0, 120).join(", ")}
2. "subtopic": concise 2-5 word subtopic
3. "concept": concise key formula or concept tested
4. "difficulty": one of "easy", "moderate", or "hard"
5. "solution_text": clear, concise step-by-step JEE Main solution arriving at the verified answer (use $...$ for math).

Return STRICT JSON:
{
  "enriched": [
    {
      "question_number": 1,
      "chapter_name": "...",
      "subtopic": "...",
      "concept": "...",
      "difficulty": "moderate",
      "solution_text": "..."
    }
  ]
}

Questions:
${JSON.stringify(enrichItems)}`;

      const aiRes = await callGeminiPdfWithFailover({
        prompt: enrichPrompt,
        model: "gemini-2.5-flash",
      });
      if (!aiRes.ok || !aiRes.text) {
        return NextResponse.json(
          { error: aiRes.error || "Gemini AI enrichment failed." },
          { status: 502 }
        );
      }
      const cleaned = aiRes.text
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/\s*```$/i, "")
        .trim();
      const parsed = JSON.parse(cleaned) as { enriched?: unknown[] };
      return NextResponse.json({
        enriched: Array.isArray(parsed.enriched) ? parsed.enriched : [],
        usedKeySlot: aiRes.usedKeySlot,
      });
    }

    if (!pdfBase64 && !rawText.trim()) {
      return NextResponse.json(
        { error: "Provide a PDF file or rawText for AI extraction." },
        { status: 400 }
      );
    }

    const prompt =
      mode === "answer_key"
        ? `Extract every question-answer pair from this JEE Main answer key document.
Return STRICT JSON with this exact shape:
{
  "entries": [
    {
      "question_number": 1,
      "external_question_id": "Q001",
      "accepted_answers": ["A"],
      "evaluation_type": "single_option"
    }
  ]
}
Rules:
- For MCQ answers, normalize to uppercase letters "A", "B", "C", or "D" and use evaluation_type "single_option" (or "multi_accepted_option" if multiple letters).
- For numerical answers, keep exact numeric string (including negative signs and decimals) and use evaluation_type "exact_numeric".
- If a question is dropped/bonus, set accepted_answers to [] and evaluation_type to "dropped".
- If numbering restarts for Chemistry or Mathematics (1..25), map Physics to 1..25, Chemistry to 26..50, Mathematics to 51..75.
- Ignore document headers, page numbers, and marking-scheme columns (+4 / -1).
- Never invent answers that are not in the document.${rawText ? `\n\nRaw text:\n${rawText.slice(0, 60000)}` : ""}`
        : `Read this JEE Main question paper and extract EVERY question accurately.
Return STRICT JSON with this exact shape:
{
  "questions": [
    {
      "question_number": 1,
      "subject_code": "physics",
      "question_type": "mcq",
      "section": "A",
      "question_text": "Full question text with LaTeX math wrapped in $...$",
      "options": [
        { "option_label": "A", "option_text": "..." },
        { "option_label": "B", "option_text": "..." },
        { "option_label": "C", "option_text": "..." },
        { "option_label": "D", "option_text": "..." }
      ],
      "pdf_page": 1
    }
  ]
}
Rules:
- subject_code must be one of "physics", "chemistry", or "mathematics".
- question_type must be "mcq" (4 options A-D, section "A") or "numerical" (empty options [], section "B").
- Preserve mathematical equations using standard LaTeX ($...$).
- If numbering restarts per subject (1..25), assign canonical question_number (Physics 1..25, Chemistry 26..50, Mathematics 51..75).
- Do NOT invent questions or answers. Extract only questions actually present in the PDF.${rawText ? `\n\nRaw text:\n${rawText.slice(0, 60000)}` : ""}`;

    const aiRes = await callGeminiPdfWithFailover({
      prompt,
      pdfBase64,
      model: "gemini-2.5-flash",
    });

    if (!aiRes.ok || !aiRes.text) {
      return NextResponse.json(
        { error: aiRes.error || "Gemini AI extraction failed." },
        { status: 502 }
      );
    }

    const cleanedJson = aiRes.text
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    const parsed = JSON.parse(cleanedJson) as Record<string, unknown>;

    if (mode === "answer_key") {
      const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];
      const entries = rawEntries
        .map((e: Record<string, unknown>) => ({
          question_number: Number(e.question_number),
          external_question_id: e.external_question_id
            ? String(e.external_question_id)
            : `Q${String(Number(e.question_number)).padStart(3, "0")}`,
          accepted_answers: Array.isArray(e.accepted_answers)
            ? e.accepted_answers.map(String)
            : [],
          evaluation_type: String(e.evaluation_type ?? "single_option"),
          tolerance: 0,
          rounding_rule: "none",
          dropped_status:
            e.evaluation_type === "dropped" ? "dropped_bonus_all" : "active",
          extracted_raw_answer: Array.isArray(e.accepted_answers)
            ? e.accepted_answers.join(" | ")
            : "",
          warnings: [] as string[],
        }))
        .filter((e) => Number.isInteger(e.question_number) && e.question_number >= 1);

      return NextResponse.json({
        entries,
        globalWarnings: [],
        usedKeySlot: aiRes.usedKeySlot,
      });
    }

    const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
    const questions = rawQuestions
      .map((q: Record<string, unknown>, idx: number) => {
        const qNum = Number(q.question_number) || idx + 1;
        const subjRaw = String(q.subject_code ?? "physics").toLowerCase();
        const subject_code: SubjectCode =
          subjRaw === "chemistry"
            ? "chemistry"
            : subjRaw === "mathematics"
            ? "mathematics"
            : "physics";
        const qType: QuestionType =
          String(q.question_type ?? "mcq").toLowerCase() === "numerical"
            ? "numerical"
            : "mcq";
        const rawOpts = Array.isArray(q.options) ? q.options : [];
        const options =
          qType === "mcq"
            ? (["A", "B", "C", "D"] as const).map((lbl) => {
                const found = rawOpts.find(
                  (o: Record<string, unknown>) =>
                    String(o.option_label ?? "").toUpperCase() === lbl
                );
                return {
                  option_label: lbl,
                  option_text: found ? String(found.option_text ?? "") : "",
                };
              })
            : [];

        return {
          question_number: qNum,
          subject_code,
          question_type: qType,
          section: qType === "numerical" ? ("B" as const) : ("A" as const),
          question_text: String(q.question_text ?? "").trim(),
          options,
          pdf_page: Number(q.pdf_page) || 1,
          extraction_confidence: 0.92,
          uncertain: false,
          warnings: [] as string[],
        };
      })
      .filter((q) => q.question_text.length > 0);

    return NextResponse.json({
      questions,
      usedKeySlot: aiRes.usedKeySlot,
    });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `AI PDF extraction failed: ${err.message}`
            : "AI PDF extraction failed.",
      },
      { status: 500 }
    );
  }
}
