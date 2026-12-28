# JEE DUO — Standardised PDF Format Specification

## Question Paper Layout (`question_paper.pdf`)

- **Page Size**: A4 Portrait (`595.28 × 841.89 pt`), single-column layout.
- **Headers & Footers**: Consistent examination title header and automatic `Page X of Y` footer.
- **Zero Answer Leakage**: Correct answers and solutions are strictly excluded from `question_paper.pdf` and exported into separate `answer_key.pdf`, `answer_key.csv`, and `detailed_solutions.pdf` files.
- **Standard Question Delimiters**:

```text
[Q001] [MCQ]
Question text...
(A) Option A
(B) Option B
(C) Option C
(D) Option D
[END_Q001]

[Q021] [NUM]
Numerical question text...
[END_Q021]
```

## Full Mock Numbering Standard (75 Questions, 300 Marks, 180 Minutes)

- `Q001`–`Q020`: Physics Section A (MCQ)
- `Q021`–`Q025`: Physics Section B (Numerical)
- `Q026`–`Q045`: Chemistry Section A (MCQ)
- `Q046`–`Q050`: Chemistry Section B (Numerical)
- `Q051`–`Q070`: Mathematics Section A (MCQ)
- `Q071`–`Q075`: Mathematics Section B (Numerical)
