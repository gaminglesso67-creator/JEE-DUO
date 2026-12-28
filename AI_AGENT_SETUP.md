# JEE DUO — AI Paper Generator & Local Python Worker Setup

## Built-In vs Local Python Worker

- **Built-In Next.js Engine**: Always available on `/admin/paper-generator` even when the local Python worker is offline. Generates blueprints, deterministic verified questions, sanitized SVG diagrams (circuits, ray optics, molecules, graphs), standardized A4 PDFs, complete ZIP packages, and direct JEE DUO draft imports.
- **Local Python Worker (`python-worker/`)**: Optional local service for heavy SymPy symbolic verification, Schemdraw electrical circuits, Matplotlib plots, RDKit 2D molecular structures, and ReportLab A4 typesetting.

## Starting the Local Python Worker (Python 3.11+)

```bash
cd python-worker
python -m venv .venv
.venv\Scripts\activate      # Windows
pip install -r requirements.txt
uvicorn worker:app --host 127.0.0.1 --port 8090
```

## Independent Verification Policy

- Every generated question is verified independently via deterministic calculations / SymPy before marking `verified_deterministic`.
- Agreement between two AI responses is **never** treated as sufficient proof of correctness; non-deterministic questions remain flagged `needs_admin_review` and require explicit administrator approval before publishing.
