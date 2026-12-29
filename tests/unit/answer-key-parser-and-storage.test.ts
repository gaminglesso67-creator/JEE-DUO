import { describe, expect, it } from "vitest";
import { parseAnswerKeyInput } from "@/lib/services/admin-service";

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
});
