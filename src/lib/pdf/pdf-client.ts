"use client";

import type { QuestionType, SubjectCode } from "@/lib/types";

export interface ExtractedPdfQuestionDraft {
  question_number: number;
  subject_code: SubjectCode;
  question_type: QuestionType;
  section: "A" | "B";
  question_text: string;
  options: Array<{ option_label: "A" | "B" | "C" | "D"; option_text: string }>;
  pdf_page: number;
  extraction_confidence: number;
  uncertain: boolean;
  warnings: string[];
}

export interface PdfExtractionReport {
  page_count: number;
  is_likely_scanned: boolean;
  questions: ExtractedPdfQuestionDraft[];
  raw_page_texts: Array<{ page: number; text: string }>;
  warnings: string[];
}

async function loadPdfJs() {
  const pdfjs = await import("pdfjs-dist");
  if (typeof window !== "undefined") {
    pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  }
  return pdfjs;
}

/**
 * Best-effort PDF.js text extractor + optional Tesseract.js client OCR fallback for scanned pages.
 * Strictly marks uncertain or incomplete extractions as `uncertain: true` and NEVER fabricates
 * missing questions or options (Section 8 Step 3).
 */
export async function extractQuestionsFromPdfFile(params: {
  file: File;
  enableOcrOnScannedPages?: boolean;
  onProgress?: (message: string) => void;
}): Promise<PdfExtractionReport> {
  const pdfjs = await loadPdfJs();
  const arrayBuffer = await params.file.arrayBuffer();

  let doc;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(arrayBuffer),
      useWorkerFetch: false,
      disableFontFace: true,
    }).promise;
  } catch {
    // Fallback without external worker if offline/CSP restricted
    pdfjs.GlobalWorkerOptions.workerSrc = "";
    doc = await pdfjs.getDocument({
      data: new Uint8Array(arrayBuffer),
    }).promise;
  }

  const pageCount = doc.numPages;
  const rawPageTexts: Array<{ page: number; text: string }> = [];
  const warnings: string[] = [];
  let totalNativeChars = 0;

  for (let p = 1; p <= pageCount; p++) {
    params.onProgress?.(`Extracting text from page ${p} of ${pageCount}...`);
    const page = await doc.getPage(p);
    const content = await page.getTextContent();

    // Sort items roughly top-to-bottom, left-to-right while detecting multi-column jumps
    const items = (content.items as Array<{ str?: string; transform?: number[] }>)
      .filter((it) => typeof it.str === "string")
      .map((it) => ({
        str: it.str ?? "",
        x: it.transform?.[4] ?? 0,
        y: it.transform?.[5] ?? 0,
      }));

    let assembled = "";
    let prevY: number | null = null;
    for (const item of items) {
      if (prevY !== null && Math.abs(item.y - prevY) > 6) {
        assembled += "\n";
      } else if (assembled && !assembled.endsWith(" ") && !assembled.endsWith("\n")) {
        assembled += " ";
      }
      assembled += item.str;
      prevY = item.y;
    }

    let finalPageText = assembled.trim();
    totalNativeChars += finalPageText.length;

    // Optional Tesseract.js local OCR if page has almost no native selectable text
    if (finalPageText.length < 30 && params.enableOcrOnScannedPages) {
      params.onProgress?.(`Running local OCR on scanned page ${p} of ${pageCount}...`);
      try {
        const viewport = page.getViewport({ scale: 1.75 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          const Tesseract = await import("tesseract.js");
          const ocrResult = await Tesseract.recognize(canvas, "eng");
          finalPageText = ocrResult.data.text.trim();
        }
      } catch (err) {
        warnings.push(
          `OCR could not complete on page ${p}: ${
            err instanceof Error ? err.message : "OCR error"
          }`
        );
      }
    }

    rawPageTexts.push({ page: p, text: finalPageText });
  }

  const isLikelyScanned = totalNativeChars < pageCount * 40;
  if (isLikelyScanned && !params.enableOcrOnScannedPages) {
    warnings.push(
      "This PDF appears to be scanned or image-based. Enable Optional Local OCR or use Mode B (Original PDF Examination) with page mapping."
    );
  }

  // Parse question boundaries across pages without inventing missing options
  const questions = parseQuestionsFromPageTexts(rawPageTexts, warnings);

  return {
    page_count: pageCount,
    is_likely_scanned: isLikelyScanned,
    questions,
    raw_page_texts: rawPageTexts,
    warnings,
  };
}

export function parseQuestionsFromPageTexts(
  pages: Array<{ page: number; text: string }>,
  warnings: string[] = []
): ExtractedPdfQuestionDraft[] {
  // Level 1: Standard JEE DUO Structured PDF Format ([Q001] [MCQ] ... [END_Q001] / [Q021] [NUM] ... [END_Q021])
  const structuredResults: ExtractedPdfQuestionDraft[] = [];
  const fullJoined = pages
    .map((p) => `\n[[PAGE_${p.page}]]\n${p.text}`)
    .join("\n");
  const structuredBlockRegex =
    /\[Q(\d{1,3})\]\s*\[(MCQ|NUM)\]([\s\S]*?)\[END_Q\1\]/gi;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = structuredBlockRegex.exec(fullJoined)) !== null) {
    const qNum = Number(sMatch[1]);
    const qType: QuestionType =
      sMatch[2].toUpperCase() === "NUM" ? "numerical" : "mcq";
    const body = sMatch[3].trim();
    const prefix = fullJoined.slice(0, sMatch.index);
    const pageMatches = [...prefix.matchAll(/\[\[PAGE_(\d+)\]\]/g)];
    const pageNum =
      pageMatches.length > 0
        ? Number(pageMatches[pageMatches.length - 1][1])
        : 1;

    const subjectCode: SubjectCode =
      qNum <= 25 ? "physics" : qNum <= 50 ? "chemistry" : "mathematics";

    const optRegex =
      /(?:^|\n)\(([A-D])\)\s*([^\n]+)/g;
    const opts: Array<{ option_label: "A" | "B" | "C" | "D"; option_text: string }> = [];
    let firstOpt = -1;
    let om: RegExpExecArray | null;
    while ((om = optRegex.exec(body)) !== null) {
      if (firstOpt === -1) firstOpt = om.index;
      opts.push({
        option_label: om[1] as "A" | "B" | "C" | "D",
        option_text: om[2].trim(),
      });
    }

    const stem = (firstOpt >= 0 ? body.slice(0, firstOpt) : body)
      .replace(/\[\[PAGE_\d+\]\]/g, "")
      .trim();

    structuredResults.push({
      question_number: qNum,
      subject_code: subjectCode,
      question_type: qType,
      section: qType === "numerical" ? "B" : "A",
      question_text: stem,
      options:
        qType === "mcq"
          ? (["A", "B", "C", "D"] as const).map((lbl) => ({
              option_label: lbl,
              option_text:
                opts.find((o) => o.option_label === lbl)?.option_text ?? "",
            }))
          : [],
      pdf_page: pageNum,
      extraction_confidence: 0.98,
      uncertain: qType === "mcq" && opts.length < 4,
      warnings:
        qType === "mcq" && opts.length < 4
          ? [`Structured block Q${qNum} has ${opts.length}/4 options.`]
          : [],
    });
  }

  if (structuredResults.length > 0) {
    return structuredResults.sort((a, b) => a.question_number - b.question_number);
  }

  // Level 2: Ordinary & JEE DUO PDF boundary detection (supports multi-page questions & all numbering formats)
  const results: ExtractedPdfQuestionDraft[] = [];
  let currentSubject: SubjectCode = "physics";
  let subjectOffset = 0;
  const seenNumbers = new Set<number>();
  const seenInCurrentSubject = new Set<number>();

  let activeDraft: {
    num: number;
    subject: SubjectCode;
    explicitType?: QuestionType;
    page: number;
    buffer: string[];
  } | null = null;

  const flushDraft = () => {
    if (!activeDraft) return;
    // Clean page footers ("2 / 9") and ideographic spaces (\u3000) while preserving ASCII diagram lines
    const rawLines = activeDraft.buffer.filter(
      (l) => !/^\d+\s*\/\s*\d+$/.test(l.trim())
    );
    const block = rawLines
      .join("\n")
      .replace(/\[END_Q\d+\]/gi, "")
      .trim();
    if (!block) {
      activeDraft = null;
      return;
    }
    const qWarnings: string[] = [];

    if (seenNumbers.has(activeDraft.num)) {
      qWarnings.push(`Duplicate Question #${activeDraft.num} detected in PDF`);
    }
    seenNumbers.add(activeDraft.num);

    // Check if there is a dedicated options line like: "A) 20 m　 B) 12 m　 C) 16 m　 D) 24 m"
    // so any diagram appearing AFTER the options line is preserved cleanly in the question stem (not glued to Option D!)
    const foundOpts: Array<{
      option_label: "A" | "B" | "C" | "D";
      option_text: string;
    }> = [];
    let stem = block;

    const optionLineIdx = rawLines.findIndex(
      (l) =>
        /(?:^|\s)(?:\(?A\)|A\.)\s+/.test(l) &&
        /(?:\s|\u3000)(?:\(?B\)|B\.)\s+/.test(l)
    );

    if (optionLineIdx >= 0) {
      const optLine = rawLines[optionLineIdx].replace(/\u3000/g, "  ");
      const inlineOptRegex =
        /(?:^|\s{1,})(?:\(([A-D])\)|([A-D])[.)])\s+([\s\S]*?)(?=(?:\s{1,})(?:\([A-D]\)|[A-D][.)])\s+|$)/g;
      let im: RegExpExecArray | null;
      while ((im = inlineOptRegex.exec(optLine)) !== null) {
        const lbl = (im[1] ?? im[2] ?? "").toUpperCase() as "A" | "B" | "C" | "D";
        if (lbl && !foundOpts.some((o) => o.option_label === lbl)) {
          foundOpts.push({
            option_label: lbl,
            option_text: (im[3] ?? "").trim(),
          });
        }
      }
      const beforeLines = rawLines.slice(0, optionLineIdx);
      const afterLines = rawLines.slice(optionLineIdx + 1);
      const stemParts = [beforeLines.join("\n").trim()];
      if (afterLines.length > 0) {
        // Preserve schematic/ASCII diagram cleanly in a fenced code block
        stemParts.push("```\n" + afterLines.join("\n") + "\n```");
      }
      stem = stemParts.filter(Boolean).join("\n\n");
    } else {
      // Fallback multi-line options (A)/(B)/(C)/(D), A)/B)/C)/D), A./B./C./D., or (1)/(2)/(3)/(4)
      const normalizedBlock = block.replace(/\u3000/g, "  ");
      const optRegex =
        /(?:^|\n|\s{2,})(?:\(([A-D1-4])\)|([A-D])[.)])\s+([\s\S]*?)(?=(?:\n|\s{2,})(?:\([A-D1-4]\)|[A-D][.)])\s+|$)/g;
      let firstOptIdx = -1;
      let match: RegExpExecArray | null;

      while ((match = optRegex.exec(normalizedBlock)) !== null) {
        if (firstOptIdx === -1) firstOptIdx = match.index;
        const rawLabel = (match[1] ?? match[2] ?? "").toUpperCase();
        const label = (
          ["1", "2", "3", "4"].includes(rawLabel)
            ? ["A", "B", "C", "D"][Number(rawLabel) - 1]
            : rawLabel
        ) as "A" | "B" | "C" | "D";

        if (!foundOpts.some((o) => o.option_label === label)) {
          foundOpts.push({
            option_label: label,
            option_text: (match[3] ?? "").replace(/\s+/g, " ").trim(),
          });
        }
      }

      stem =
        firstOptIdx >= 0
          ? normalizedBlock.slice(0, firstOptIdx).trim()
          : normalizedBlock.trim();
    }

    const isNumericalHint =
      activeDraft.explicitType === "numerical" ||
      /numerical|integer|nearest integer|fill in the blank/i.test(block) ||
      foundOpts.length === 0;

    const qType: QuestionType =
      activeDraft.explicitType ??
      (foundOpts.length >= 2 ? "mcq" : isNumericalHint ? "numerical" : "mcq");

    if (qType === "mcq" && foundOpts.length !== 4) {
      qWarnings.push(
        `Only ${foundOpts.length} of 4 MCQ options recognized; manual verification required.`
      );
    }
    if (stem.length < 10) {
      qWarnings.push("Question stem is very short or contains unextracted diagram/equation.");
    }

    const uncertain = qWarnings.length > 0 || stem.length < 15;

    results.push({
      question_number: activeDraft.num,
      subject_code: activeDraft.subject,
      question_type: qType,
      section: qType === "numerical" ? "B" : "A",
      question_text: stem,
      options:
        qType === "mcq"
          ? (["A", "B", "C", "D"] as const).map((lbl) => ({
              option_label: lbl,
              option_text:
                foundOpts.find((o) => o.option_label === lbl)?.option_text ?? "",
            }))
          : [],
      pdf_page: activeDraft.page,
      extraction_confidence: uncertain ? 0.55 : 0.88,
      uncertain,
      warnings: qWarnings,
    });

    activeDraft = null;
  };

  for (const { page, text } of pages) {
    if (!text) continue;
    const lines = text.split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      // Skip page footers ("2 / 9") and Section B boilerplate headers so they never leak into questions
      if (
        /^\d+\s*\/\s*\d+$/.test(line) ||
        /^Section\s+[AB]\s*[—–\-]/i.test(line) ||
        /^Round the final result to the nearest integer/i.test(line)
      ) {
        continue;
      }

      if (/\bPHYSICS\b/i.test(line) && line.length < 55) {
        flushDraft();
        currentSubject = "physics";
        subjectOffset = 0;
        seenInCurrentSubject.clear();
        continue;
      } else if (/\bCHEMISTRY\b/i.test(line) && line.length < 55) {
        flushDraft();
        currentSubject = "chemistry";
        subjectOffset = 25;
        seenInCurrentSubject.clear();
        continue;
      } else if (/\bMATHEMATICS\b|\bMATHS\b/i.test(line) && line.length < 55) {
        flushDraft();
        currentSubject = "mathematics";
        subjectOffset = 50;
        seenInCurrentSubject.clear();
        continue;
      }

      // Match: [Q001] [MCQ], [Q001], Q001, Q.1, Q1:, Question 1, Question No. 1, 1., 1), (1)
      const qStart =
        line.match(
          /^\[?Q\.?\s*0*(\d{1,3})\]?(?:\s*\[(MCQ|NUM|NUMERICAL|INTEGER)\])?(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i
        ) ??
        line.match(
          /^Question\s+(?:No\.?\s*)?0*(\d{1,3})(?:\s*\[(MCQ|NUM|NUMERICAL|INTEGER)\])?(?:\s*[:.)\-–—]\s*|\s+|$)(.*)$/i
        ) ??
        line.match(/^\(?(\d{1,3})[.)]\s+(.+)$/);

      if (qStart) {
        const rawNum = Number(qStart[1]);
        const typeTag = qStart.length >= 4 ? qStart[2]?.toUpperCase() : undefined;
        const remainder = (qStart.length >= 4 ? qStart[3] : qStart[2]) ?? "";
        if (rawNum >= 1 && rawNum <= 150) {
          flushDraft();
          const canonicalNum =
            currentSubject !== "physics" &&
            rawNum <= 25 &&
            !seenInCurrentSubject.has(rawNum) &&
            seenNumbers.has(rawNum)
              ? subjectOffset + rawNum
              : rawNum;
          seenInCurrentSubject.add(rawNum);
          activeDraft = {
            num: canonicalNum,
            subject: currentSubject,
            explicitType:
              typeTag === "NUM" || typeTag === "NUMERICAL" || typeTag === "INTEGER"
                ? "numerical"
                : typeTag === "MCQ"
                ? "mcq"
                : undefined,
            page,
            buffer: remainder.trim() ? [remainder.trim()] : [],
          };
          continue;
        }
      }

      if (activeDraft) {
        activeDraft.buffer.push(line);
      }
    }
  }

  flushDraft();

  if (results.length === 0) {
    warnings.push(
      "Automatic question segmentation found 0 structured questions. You can add questions manually or use Original PDF Examination mode."
    );
  }

  return results;
}

/**
 * Renders a Diagram PDF and automatically crops EACH individual question diagram
 * (even when 2+ diagrams like Q009 & Q012 share the same page) using the exact
 * vertical Y-coordinate of each Qxxx heading on the page!
 */
export async function renderDiagramPdfPages(file: File): Promise<
  Array<{ page: number; detectedQuestionNumber: number | null; pngBlob: Blob }>
> {
  const pdfjs = await loadPdfJs();
  const arrayBuffer = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(arrayBuffer),
    useWorkerFetch: false,
    disableFontFace: true,
  }).promise;

  const out: Array<{
    page: number;
    detectedQuestionNumber: number | null;
    pngBlob: Blob;
  }> = [];

  const scale = 2.0;

  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const viewport = page.getViewport({ scale });
    const pdfHeight = viewport.height / scale;

    const content = await page.getTextContent();
    const items = content.items as Array<{ str?: string; transform?: number[] }>;

    // Group PDF.js text glyphs by horizontal line (handles split glyphs like "Q" + "009")
    const sortedItems = items
      .filter((it) => typeof it.str === "string" && it.str.trim().length > 0 && it.transform)
      .map((it) => ({
        str: it.str ?? "",
        x: it.transform![4] ?? 0,
        y: it.transform![5] ?? 0,
      }))
      .sort((a, b) => b.y - a.y || a.x - b.x);

    const groupedLines: Array<{ y: number; text: string }> = [];
    for (const it of sortedItems) {
      const existing = groupedLines.find((gl) => Math.abs(gl.y - it.y) <= 6);
      if (existing) {
        existing.text += (existing.text.endsWith(" ") ? "" : " ") + it.str;
      } else {
        groupedLines.push({ y: it.y, text: it.str });
      }
    }

    // Locate all Qxxx headings on this page with their top-down canvas Y coordinate
    let markers: Array<{ qNum: number; canvasY: number; endCanvasY?: number }> = [];
    for (const gl of groupedLines) {
      const compact = gl.text.replace(/\s+/g, " ").trim();
      const m =
        compact.match(/\bQ\s*0*(\d{1,3})\b/i) ??
        compact.match(/\bQuestion\s+(?:No\.?\s*)?0*(\d{1,3})\b/i);
      if (m) {
        const qNum = Number(m[1]);
        const canvasY = Math.max(0, (pdfHeight - gl.y) * scale - 28);
        if (qNum >= 1 && qNum <= 150 && !markers.some((mk) => mk.qNum === qNum)) {
          markers.push({ qNum, canvasY });
        }
      }
    }
    markers.sort((a, b) => a.canvasY - b.canvasY);

    // Render full page once at 2x resolution
    const fullCanvas = document.createElement("canvas");
    fullCanvas.width = viewport.width;
    fullCanvas.height = viewport.height;
    const fullCtx = fullCanvas.getContext("2d");
    if (!fullCtx) continue;
    await page.render({ canvasContext: fullCtx, viewport, canvas: fullCanvas }).promise;

    const footerCutoffY = Math.round(viewport.height * 0.93);

    // Automatic Gemini AI vision fallback if PDF text layer has no detectable Qxxx headings
    if (markers.length === 0) {
      try {
        const dataUrl = fullCanvas.toDataURL("image/png");
        const base64Png = dataUrl.split(",")[1] ?? "";
        const aiRes = await fetch("/api/admin/ai-extract-pdf", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode: "detect_diagrams",
            imageBase64: base64Png,
          }),
        });
        const aiData = await aiRes.json();
        if (aiRes.ok && Array.isArray(aiData.diagrams) && aiData.diagrams.length > 0) {
          markers = aiData.diagrams
            .map((d: { question_number: number; y_start_pct: number; y_end_pct: number }) => ({
              qNum: Number(d.question_number),
              canvasY: Math.max(0, Math.round((Number(d.y_start_pct) / 100) * viewport.height)),
              endCanvasY: Math.min(
                viewport.height,
                Math.round((Number(d.y_end_pct) / 100) * viewport.height)
              ),
            }))
            .filter((mk: { qNum: number }) => Number.isInteger(mk.qNum) && mk.qNum >= 1 && mk.qNum <= 150)
            .sort((a: { canvasY: number }, b: { canvasY: number }) => a.canvasY - b.canvasY);
        }
      } catch {
        // Fall through to whole-page fallback
      }
    }

    if (markers.length === 0) {
      // Fallback: whole page with no detected Qxxx marker
      const pngBlob = await new Promise<Blob | null>((resolve) =>
        fullCanvas.toBlob((b) => resolve(b), "image/png")
      );
      if (pngBlob) {
        out.push({ page: p, detectedQuestionNumber: null, pngBlob });
      }
      continue;
    }

    // Crop each diagram slice from its Qxxx heading down to just above the next Qyyy heading (or footer)
    for (let i = 0; i < markers.length; i++) {
      const startY = Math.max(0, Math.round(markers[i].canvasY));
      const endY =
        markers[i].endCanvasY ??
        (i + 1 < markers.length
          ? Math.max(startY + 60, Math.round(markers[i + 1].canvasY - 12))
          : Math.max(startY + 60, footerCutoffY));
      const sliceHeight = Math.min(viewport.height - startY, endY - startY);
      if (sliceHeight <= 20) continue;

      const cropCanvas = document.createElement("canvas");
      cropCanvas.width = viewport.width;
      cropCanvas.height = sliceHeight;
      const cropCtx = cropCanvas.getContext("2d");
      if (!cropCtx) continue;

      cropCtx.drawImage(
        fullCanvas,
        0,
        startY,
        viewport.width,
        sliceHeight,
        0,
        0,
        viewport.width,
        sliceHeight
      );

      const pngBlob = await new Promise<Blob | null>((resolve) =>
        cropCanvas.toBlob((b) => resolve(b), "image/png")
      );
      if (pngBlob) {
        out.push({
          page: p,
          detectedQuestionNumber: markers[i].qNum,
          pngBlob,
        });
      }
    }
  }

  return out;
}
