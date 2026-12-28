"""JEE DUO Local Python Worker (FastAPI + CLI).

Runs independently on the administrator's machine for heavy SymPy verification,
Schemdraw/Matplotlib/RDKit diagram generation, and ReportLab A4 PDF rendering.
The deployed JEE DUO web app continues operating seamlessly when this worker is offline.
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import List
from fastapi import FastAPI
from pydantic import BaseModel

from diagrams import render_diagram_asset
from pdf_renderer import build_examination_package
from schemas import ExamBlueprint, GeneratedQuestion
from verifier import verify_question_independently

app = FastAPI(title="JEE DUO Local Python Worker", version="1.0.0")
OUT_ROOT = Path(os.environ.get("JEE_DUO_WORKER_OUT", "./generated_packages"))


class RenderPackageRequest(BaseModel):
    blueprint: ExamBlueprint
    questions: List[GeneratedQuestion]


@app.get("/health")
def health():
    return {"status": "online", "worker_kind": "python_local", "engine": "reportlab+sympy"}


@app.post("/render-package")
def render_package(req: RenderPackageRequest):
    pkg_diagrams = OUT_ROOT / req.blueprint.exam_id / "diagrams"
    verifications = []
    for q in req.questions:
        if q.diagram is not None:
            asset = render_diagram_asset(q.question_id, q.diagram, pkg_diagrams)
            if asset is not None:
                q.diagram.file = f"diagrams/{asset.name}"
        ver = verify_question_independently(q)
        q.verification_status = ver.status
        verifications.append(ver)

    zip_path = build_examination_package(req.blueprint, req.questions, verifications, OUT_ROOT)
    return {
        "exam_id": req.blueprint.exam_id,
        "zip_path": str(zip_path),
        "verified_count": sum(1 for v in verifications if v.status == "verified_deterministic"),
        "needs_review_count": sum(1 for v in verifications if v.status == "needs_admin_review"),
        "failed_count": sum(1 for v in verifications if v.status == "failed"),
    }
