"""Agent 6: Deterministic ReportLab A4 Portrait PDF & ZIP Examination Package Builder.

Produces:
- question_paper.pdf (zero answer leakage, [Q001] [MCQ] ... [END_Q001] tags, KeepTogether)
- answer_key.pdf
- answer_key.csv
- detailed_solutions.pdf
- questions.json
- exam_manifest.json
- verification_report.json
- diagrams/
- <exam_id>.zip
"""

from __future__ import annotations

import csv
import hashlib
import json
import zipfile
from pathlib import Path
from typing import List
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle
from reportlab.lib import colors

from schemas import ExamBlueprint, ExamManifest, GeneratedQuestion, VerificationItemReport


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _draw_header_footer(canvas, doc, header_title: str) -> None:
    canvas.saveState()
    canvas.setFont("Helvetica-Bold", 9)
    canvas.setFillColor(colors.HexColor("#18181B"))
    canvas.drawString(18 * mm, A4[1] - 12 * mm, f"JEE DUO — {header_title}")
    canvas.setFont("Helvetica", 8.5)
    canvas.setFillColor(colors.HexColor("#52525B"))
    canvas.drawRightString(A4[0] - 18 * mm, 12 * mm, f"Page {doc.page}")
    canvas.drawString(18 * mm, 12 * mm, "Two minds. One mission. • Standardised A4 Single-Column Format")
    canvas.restoreState()


def build_examination_package(
    blueprint: ExamBlueprint,
    questions: List[GeneratedQuestion],
    verifications: List[VerificationItemReport],
    output_root: Path,
) -> Path:
    pkg_dir = output_root / blueprint.exam_id
    pkg_dir.mkdir(parents=True, exist_ok=True)
    diagrams_dir = pkg_dir / "diagrams"
    diagrams_dir.mkdir(exist_ok=True)

    styles = getSampleStyleSheet()
    q_header_style = ParagraphStyle(
        "QHeader", parent=styles["Heading4"], fontSize=10, leading=13, spaceBefore=6, spaceAfter=2, textColor=colors.HexColor("#1E3A8A")
    )
    body_style = ParagraphStyle("QBody", parent=styles["Normal"], fontSize=9.5, leading=13.5, spaceAfter=4)
    opt_style = ParagraphStyle("QOpt", parent=styles["Normal"], fontSize=9.5, leading=13, leftIndent=14, spaceAfter=2)
    meta_style = ParagraphStyle("QMeta", parent=styles["Normal"], fontSize=8, leading=11, textColor=colors.HexColor("#52525B"))

    # 1. question_paper.pdf (ZERO answer leakage!)
    qp_path = pkg_dir / "question_paper.pdf"
    qp_doc = SimpleDocTemplate(
        str(qp_path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=20 * mm, bottomMargin=20 * mm
    )
    qp_story = [
        Paragraph(f"<b>{blueprint.title}</b>", styles["Title"]),
        Paragraph(
            f"Questions: {len(questions)} | Maximum Marks: {int(blueprint.maximum_marks)} | Duration: {blueprint.duration_minutes} Minutes | Marking: +4 / -1 / 0",
            meta_style,
        ),
        Spacer(1, 8),
    ]

    for q in questions:
        block = [
            Paragraph(f"[{q.question_id}] [{q.type}] — {q.subject} (Section {q.section})", q_header_style),
            Paragraph(q.question.replace("&", "&amp;").replace("<", "&lt;"), body_style),
        ]
        if q.type == "MCQ" and q.options:
            for lbl in ("A", "B", "C", "D"):
                opt_txt = q.options[lbl].replace("&", "&amp;").replace("<", "&lt;")
                block.append(Paragraph(f"({lbl}) {opt_txt}", opt_style))
        else:
            block.append(Paragraph("[Numerical Value Answer]", meta_style))
        block.append(Paragraph(f"[END_{q.question_id}]", meta_style))
        block.append(Spacer(1, 6))
        qp_story.append(KeepTogether(block))

    qp_doc.build(
        qp_story,
        onFirstPage=lambda c, d: _draw_header_footer(c, d, blueprint.title),
        onLaterPages=lambda c, d: _draw_header_footer(c, d, blueprint.title),
    )

    # 2. answer_key.pdf & answer_key.csv
    ak_pdf_path = pkg_dir / "answer_key.pdf"
    ak_csv_path = pkg_dir / "answer_key.csv"
    with ak_csv_path.open("w", newline="", encoding="utf-8") as cf:
        writer = csv.writer(cf)
        writer.writerow(["question_id", "question_number", "type", "correct_answer", "positive_marks", "negative_marks"])
        for q in questions:
            writer.writerow([q.question_id, q.question_number, q.type, q.correct_answer, q.positive_marks, q.negative_marks])

    ak_doc = SimpleDocTemplate(str(ak_pdf_path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=20 * mm, bottomMargin=20 * mm)
    table_data = [["Q. ID", "Subject", "Type", "Answer", "+Marks", "-Marks", "Status"]]
    for q in questions:
        table_data.append([q.question_id, q.subject, q.type, q.correct_answer, str(q.positive_marks), str(q.negative_marks), q.verification_status])
    t = Table(table_data, repeatRows=1)
    t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#18181B")), ("TEXTCOLOR", (0, 0), (-1, 0), colors.white), ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")), ("FONTSIZE", (0, 0), (-1, -1), 8.5)]))
    ak_doc.build(
        [Paragraph(f"<b>Answer Key — {blueprint.title}</b>", styles["Title"]), Spacer(1, 8), t],
        onFirstPage=lambda c, d: _draw_header_footer(c, d, f"Answer Key — {blueprint.title}"),
        onLaterPages=lambda c, d: _draw_header_footer(c, d, f"Answer Key — {blueprint.title}"),
    )

    # 3. detailed_solutions.pdf
    sol_path = pkg_dir / "detailed_solutions.pdf"
    sol_doc = SimpleDocTemplate(str(sol_path), pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=20 * mm, bottomMargin=20 * mm)
    sol_story = [Paragraph(f"<b>Detailed Solutions — {blueprint.title}</b>", styles["Title"]), Spacer(1, 8)]
    for q in questions:
        sol_story.append(
            KeepTogether([
                Paragraph(f"[{q.question_id}] Answer: <b>{q.correct_answer}</b> ({q.subject} • {q.chapter})", q_header_style),
                Paragraph(q.solution.replace("&", "&amp;").replace("<", "&lt;"), body_style),
                Spacer(1, 5),
            ])
        )
    sol_doc.build(
        sol_story,
        onFirstPage=lambda c, d: _draw_header_footer(c, d, f"Solutions — {blueprint.title}"),
        onLaterPages=lambda c, d: _draw_header_footer(c, d, f"Solutions — {blueprint.title}"),
    )

    # 4. questions.json, verification_report.json, exam_manifest.json
    questions_json_path = pkg_dir / "questions.json"
    questions_json_path.write_text(json.dumps([q.model_dump() for q in questions], indent=2), encoding="utf-8")

    ver_report_path = pkg_dir / "verification_report.json"
    ver_report_path.write_text(json.dumps([v.model_dump() for v in verifications], indent=2), encoding="utf-8")

    subj_counts: dict[str, int] = {}
    for q in questions:
        subj_counts[q.subject] = subj_counts.get(q.subject, 0) + 1

    manifest = ExamManifest(
        exam_id=blueprint.exam_id,
        title=blueprint.title,
        category=blueprint.category,
        question_count=len(questions),
        subject_distribution=subj_counts,
        marking_policy={"mcq": {"correct": 4, "incorrect": -1, "unattempted": 0}, "numerical": {"correct": 4, "incorrect": -1, "unattempted": 0}},
        duration_minutes=blueprint.duration_minutes,
        maximum_marks=blueprint.maximum_marks,
        files={
            "question_paper_pdf": "question_paper.pdf",
            "answer_key_pdf": "answer_key.pdf",
            "answer_key_csv": "answer_key.csv",
            "detailed_solutions_pdf": "detailed_solutions.pdf",
            "questions_json": "questions.json",
            "verification_report_json": "verification_report.json",
            "diagrams_dir": "diagrams/",
        },
        checksums_sha256={
            "question_paper.pdf": _sha256_file(qp_path),
            "answer_key.pdf": _sha256_file(ak_pdf_path),
            "answer_key.csv": _sha256_file(ak_csv_path),
            "detailed_solutions.pdf": _sha256_file(sol_path),
            "questions.json": _sha256_file(questions_json_path),
        },
    )
    manifest_path = pkg_dir / "exam_manifest.json"
    manifest_path.write_text(manifest.model_dump_json(indent=2), encoding="utf-8")

    # 5. Complete ZIP Archive
    zip_path = output_root / f"{blueprint.exam_id}.zip"
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file_path in pkg_dir.rglob("*"):
            if file_path.is_file():
                zf.write(file_path, arcname=f"{blueprint.exam_id}/{file_path.relative_to(pkg_dir)}")

    return zip_path
