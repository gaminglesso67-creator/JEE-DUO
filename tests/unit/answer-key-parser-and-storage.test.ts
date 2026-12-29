import { describe, expect, it } from "vitest";
import { parseAnswerKeyInput } from "@/lib/services/admin-service";
import { parseQuestionsFromPageTexts } from "@/lib/pdf/pdf-client";

describe("JEE DUO — Multi-Format Answer Key Parser (Production Regression Suite)", () => {
  it("parses JEE DUO structured PDF table rows (single-line and multi-line cells)", () => {
    const raw = `
      JEE DUO
      ANSWER KEY — MOCK 001
      Paper ID: JEE-DUO-001 · Version: 1
      Physics
      Question ID Type Answer Marks Negative
      Q001 MCQ A 4 -1
      Q002
      MCQ
      B
      4
      -1
      Q021 NUM 24 4 -1
      Q022 NUM −5.25 4 -1
    `;
    const res = parseAnswerKeyInput({ format: "text", rawContent: raw });
    expect(res.entries).toHaveLength(4);
    expect(res.entries[0]).toMatchObject({
      question_number: 1,
      external_question_id: "Q001",
      accepted_answers: ["A"],
    });
    expect(res.entries[1]).toMatchObject({
      question_number: 2,
      external_question_id: "Q002",
      accepted_answers: ["B"],
    });
    expect(res.entries[2]).toMatchObject({
      question_number: 21,
      accepted_answers: ["24"],
    });
    expect(res.entries[3]).toMatchObject({
      question_number: 22,
      accepted_answers: ["-5.25"],
    });
  });

  it("parses 5-column JEE DUO CSV and JSON with question_id", () => {
    const csv = `question_id,type,correct_answer,marks,negative_marks
Q001,MCQ,A,4,-1
Q021,NUM,24,4,-1`;
    const csvRes = parseAnswerKeyInput({ format: "csv", rawContent: csv });
    expect(csvRes.entries).toHaveLength(2);
    expect(csvRes.entries[0].accepted_answers).toEqual(["A"]);
    expect(csvRes.entries[1].accepted_answers).toEqual(["24"]);

    const json = JSON.stringify([
      { question_id: "Q001", type: "MCQ", correct_answer: "C" },
      { question_id: "Q021", type: "NUM", correct_answer: "-0.25" },
    ]);
    const jsonRes = parseAnswerKeyInput({ format: "json", rawContent: json });
    expect(jsonRes.entries).toHaveLength(2);
    expect(jsonRes.entries[0].accepted_answers).toEqual(["C"]);
    expect(jsonRes.entries[1].accepted_answers).toEqual(["-0.25"]);
  });

  it("handles subject-separated numbering resets without overwriting answers", () => {
    const raw = `
      Physics
      1. A
      2. B

      Chemistry
      1. C
      2. D

      Mathematics
      1. B
      2. A
    `;
    const res = parseAnswerKeyInput({ format: "text", rawContent: raw });
    expect(res.entries.map((e) => [e.question_number, e.accepted_answers[0]])).toEqual([
      [1, "A"],
      [2, "B"],
      [26, "C"],
      [27, "D"],
      [51, "B"],
      [52, "A"],
    ]);
  });

  it("maps a full 75-question structured answer key with zero missing entries", () => {
    const lines = Array.from({ length: 75 }, (_, i) => {
      const n = i + 1;
      const qid = `Q${String(n).padStart(3, "0")}`;
      const isNum = n % 25 === 0 || n % 25 > 20;
      return isNum ? `${qid} NUM ${n}` : `${qid} MCQ ${["A", "B", "C", "D"][i % 4]}`;
    });
    const expected = Array.from({ length: 75 }, (_, i) => ({
      question_number: i + 1,
      question_type: (i + 1) % 25 === 0 || (i + 1) % 25 > 20 ? ("numerical" as const) : ("mcq" as const),
    }));
    const res = parseAnswerKeyInput({
      format: "text",
      rawContent: lines.join("\n"),
      expectedQuestions: expected,
    });
    expect(res.entries).toHaveLength(75);
    expect(res.globalWarnings).toHaveLength(0);
  });

  it("extracts JEE DUO Practice A PDF format (Q001, A) B) C) D) with ideographic spaces, diagrams after options, and Section B numericals)", () => {
    const pages = [
      {
        page: 1,
        text: `JEE DUO · Practice A — Question Paper
Physics · Section A — Choose one option
Q001 A particle moving along x has acceleration a = 6t - 12 in SI units. Find the distance covered in the first 4 s.
A) 20 m\u3000 B) 12 m\u3000 C) 16 m\u3000 D) 24 m`,
      },
      {
        page: 2,
        text: `Q009 An ideal gas is taken along the clockwise cycle shown. Find the net work by the gas.
A) 4\u3000 B) 6\u3000 C) 2\u3000 D) 3
P
3P0 B
 | \\
P0 A <--- C
 V0 4V0 V
2 / 9`,
      },
      {
        page: 3,
        text: `Section B — Numerical answers
Round the final result to the nearest integer. Round exact halves away from zero.
Q021 An ideal gas initially at 8 bar and 140 C occupies 0.15 m3. Find the work done by the gas in kJ.
3 / 9`,
      },
    ];

    const extracted = parseQuestionsFromPageTexts(pages);
    expect(extracted).toHaveLength(3);
    expect(extracted[0]).toMatchObject({
      question_number: 1,
      subject_code: "physics",
      question_type: "mcq",
    });
    expect(extracted[0].options.map((o) => o.option_text)).toEqual([
      "20 m",
      "12 m",
      "16 m",
      "24 m",
    ]);
    // Q009 diagram must be preserved in stem, NOT glued to Option D
    expect(extracted[1].options[3].option_text).toBe("3");
    expect(extracted[1].question_text).toContain("3P0 B");
    expect(extracted[1].question_text).not.toContain("2 / 9");
    // Q021 numerical must be detected cleanly without Section B header leakage
    expect(extracted[2]).toMatchObject({
      question_number: 21,
      question_type: "numerical",
      section: "B",
    });
  });
});
