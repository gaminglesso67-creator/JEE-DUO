"""Pydantic v2 schemas for JEE DUO standardized examination packages."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from pydantic import BaseModel, Field, model_validator


class DiagramSpec(BaseModel):
    kind: Literal["circuit", "ray_optics", "molecule", "graph", "geometry", "svg_custom"]
    file: Optional[str] = None
    title: str = ""
    params: Dict[str, Any] = Field(default_factory=dict)


class NumericalRule(BaseModel):
    evaluation_type: Literal["exact_numeric", "rounded_numeric", "tolerance_numeric"] = "exact_numeric"
    tolerance: float = 0.0
    rounding_rule: Literal["none", "nearest_integer", "1_decimal", "2_decimals", "3_decimals"] = "none"


class GeneratedQuestion(BaseModel):
    question_id: str = Field(..., pattern=r"^Q\d{3}$")
    question_number: int = Field(..., ge=1)
    subject: Literal["Physics", "Chemistry", "Mathematics"]
    chapter: str = Field(..., min_length=2)
    topic: str = ""
    difficulty: Literal["Easy", "Moderate", "Hard"] = "Moderate"
    type: Literal["MCQ", "NUM"]
    section: Literal["A", "B"] = "A"
    question: str = Field(..., min_length=5)
    diagram: Optional[DiagramSpec] = None
    options: Optional[Dict[Literal["A", "B", "C", "D"], str]] = None
    correct_answer: str = Field(..., min_length=1)
    numerical_rule: Optional[NumericalRule] = None
    positive_marks: float = 4.0
    negative_marks: float = -1.0
    solution: str = Field(..., min_length=5)
    source_type: Literal["pyq", "original", "hybrid_adapted"] = "original"
    source_metadata: Optional[Dict[str, Any]] = None
    verification_status: Literal[
        "pending", "verified_deterministic", "needs_admin_review", "approved", "failed"
    ] = "pending"
    sympy_check_expr: Optional[str] = None

    @model_validator(mode="after")
    def validate_type_consistency(self) -> "GeneratedQuestion":
        if self.type == "MCQ":
            if not self.options or set(self.options.keys()) != {"A", "B", "C", "D"}:
                raise ValueError(f"{self.question_id}: MCQ must define options A, B, C, and D.")
            if self.correct_answer.upper() not in {"A", "B", "C", "D"}:
                raise ValueError(f"{self.question_id}: MCQ correct_answer must be A, B, C, or D.")
        else:
            if self.options is not None:
                self.options = None
        return self


class ExamBlueprint(BaseModel):
    exam_id: str
    title: str
    category: Literal["full_mock", "subject_test", "chapter_test"] = "full_mock"
    generation_mode: Literal["pyq_conversion", "original", "hybrid", "weakness_targeted"] = "original"
    total_questions: int = Field(75, ge=1, le=150)
    duration_minutes: int = Field(180, ge=5, le=360)
    maximum_marks: float = 300.0
    subject_distribution: Dict[str, Dict[str, int]]
    difficulty_distribution: Dict[str, int]


class VerificationItemReport(BaseModel):
    question_id: str
    method: Literal["sympy", "deterministic_math", "independent_ai", "manual_admin"]
    proposed_answer: str
    independent_answer: Optional[str] = None
    matched: bool
    status: Literal["verified_deterministic", "needs_admin_review", "failed"]
    notes: List[str] = Field(default_factory=list)


class ExamManifest(BaseModel):
    schema_version: str = "1.0.0"
    exam_id: str
    version: int = 1
    title: str
    category: str
    question_count: int
    subject_distribution: Dict[str, int]
    marking_policy: Dict[str, Any]
    duration_minutes: int
    maximum_marks: float
    files: Dict[str, Any]
    checksums_sha256: Dict[str, str] = Field(default_factory=dict)
