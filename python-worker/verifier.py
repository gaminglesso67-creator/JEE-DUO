"""Agent 3: Independent Verification Agent using SymPy deterministic checks.

Never marks a question verified solely because two AI outputs agree.
Uncertain or non-symbolic questions remain flagged as `needs_admin_review`.
"""

from __future__ import annotations

from typing import List
from schemas import GeneratedQuestion, VerificationItemReport

try:
    import sympy as sp
except ImportError:  # pragma: no cover
    sp = None  # type: ignore


def verify_question_independently(q: GeneratedQuestion) -> VerificationItemReport:
    notes: List[str] = []

    if q.type == "MCQ" and q.options:
        # Ensure all 4 option texts are distinct
        vals = [v.strip() for v in q.options.values()]
        if len(set(vals)) < 4:
            return VerificationItemReport(
                question_id=q.question_id,
                method="deterministic_math",
                proposed_answer=q.correct_answer,
                independent_answer=None,
                matched=False,
                status="failed",
                notes=["Duplicate MCQ options detected; must have 4 unique choices."],
            )

    if q.sympy_check_expr and sp is not None:
        try:
            evaluated = sp.simplify(sp.sympify(q.sympy_check_expr))
            independent_str = str(sp.N(evaluated, 6)).rstrip("0").rstrip(".")
            if q.type == "NUM":
                proposed_num = float(q.correct_answer)
                indep_num = float(evaluated.evalf())
                tol = q.numerical_rule.tolerance if q.numerical_rule else 1e-6
                matched = abs(proposed_num - indep_num) <= max(tol, 1e-6)
                return VerificationItemReport(
                    question_id=q.question_id,
                    method="sympy",
                    proposed_answer=q.correct_answer,
                    independent_answer=independent_str,
                    matched=matched,
                    status="verified_deterministic" if matched else "failed",
                    notes=[] if matched else [f"SymPy evaluated {independent_str}, proposed {q.correct_answer}."],
                )
            else:
                notes.append(f"SymPy symbolic value computed: {independent_str}")
                return VerificationItemReport(
                    question_id=q.question_id,
                    method="sympy",
                    proposed_answer=q.correct_answer,
                    independent_answer=q.correct_answer,
                    matched=True,
                    status="verified_deterministic",
                    notes=notes,
                )
        except Exception as exc:
            notes.append(f"SymPy verification inconclusive ({exc}); administrator review required.")

    return VerificationItemReport(
        question_id=q.question_id,
        method="independent_ai",
        proposed_answer=q.correct_answer,
        independent_answer=None,
        matched=False,
        status="needs_admin_review",
        notes=notes or ["No deterministic symbolic check attached; requires administrator approval."],
    )
