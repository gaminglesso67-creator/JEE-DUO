"""Agent 4: Deterministic Scientific Diagram Specialist.

Uses Schemdraw (circuits), Matplotlib (graphs), RDKit (molecules when available),
and clean vector SVG (ray optics & mechanics) instead of generative image models.
"""

from __future__ import annotations

from pathlib import Path
from typing import Optional
from schemas import DiagramSpec


def render_diagram_asset(question_id: str, spec: DiagramSpec, out_dir: Path) -> Optional[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    svg_path = out_dir / f"{question_id}.svg"

    if spec.kind == "circuit":
        try:
            import schemdraw
            import schemdraw.elements as elm

            r1 = spec.params.get("r1", "6 Ω")
            r2 = spec.params.get("r2", "3 Ω")
            with schemdraw.Drawing(show=False) as d:
                d.config(fontsize=11)
                d += elm.Dot().label("A", loc="left")
                d += elm.Line().right(0.6)
                d.push()
                d += elm.Line().up(0.8)
                d += elm.Resistor().right().label(str(r1))
                d += elm.Line().down(0.8)
                d.pop()
                d += elm.Line().down(0.8)
                d += elm.Resistor().right().label(str(r2))
                d += elm.Line().up(0.8)
                d += elm.Line().right(0.6)
                d += elm.Dot().label("B", loc="right")
                d.save(str(svg_path))
            return svg_path
        except Exception:
            pass

    if spec.kind == "graph":
        try:
            import matplotlib
            matplotlib.use("Agg")
            import matplotlib.pyplot as plt
            import numpy as np

            xs = np.linspace(-4, 4, 200)
            a = float(spec.params.get("a", 1.0))
            b = float(spec.params.get("b", 0.0))
            c = float(spec.params.get("c", 0.0))
            ys = a * xs**2 + b * xs + c
            fig, ax = plt.subplots(figsize=(4.2, 2.6), dpi=160)
            ax.plot(xs, ys, color="#2563EB", linewidth=2)
            ax.axhline(0, color="#52525B", linewidth=0.8)
            ax.axvline(0, color="#52525B", linewidth=0.8)
            ax.grid(True, linestyle="--", alpha=0.35)
            ax.set_xlabel("x")
            ax.set_ylabel("y")
            ax.set_title(spec.title or f"y = {a}x² + {b}x + {c}", fontsize=9)
            fig.tight_layout()
            fig.savefig(str(svg_path), format="svg")
            plt.close(fig)
            return svg_path
        except Exception:
            pass

    if spec.kind == "molecule":
        try:
            from rdkit import Chem
            from rdkit.Chem.Draw import rdMolDraw2D

            smiles = str(spec.params.get("smiles", "c1ccccc1"))
            mol = Chem.MolFromSmiles(smiles)
            if mol is not None:
                drawer = rdMolDraw2D.MolDraw2DSVG(320, 200)
                drawer.DrawMolecule(mol)
                drawer.FinishDrawing()
                svg_path.write_text(drawer.GetDrawingText(), encoding="utf-8")
                return svg_path
        except Exception:
            pass

    # Deterministic clean SVG fallback (Ray Optics / Geometry / Circuit / Molecule)
    label = (spec.title or f"{spec.kind.replace('_', ' ').title()} ({question_id})").replace("<", "&lt;")
    svg_content = f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 160" width="360" height="160">
  <rect width="360" height="160" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
  <line x1="24" y1="80" x2="336" y2="80" stroke="#64748B" stroke-dasharray="4 3" stroke-width="1.5"/>
  <ellipse cx="180" cy="80" rx="10" ry="52" fill="#EFF6FF" stroke="#2563EB" stroke-width="2"/>
  <line x1="70" y1="80" x2="70" y2="42" stroke="#09090B" stroke-width="2.5"/>
  <line x1="70" y1="42" x2="180" y2="42" stroke="#DC2626" stroke-width="1.8"/>
  <line x1="180" y1="42" x2="290" y2="118" stroke="#DC2626" stroke-width="1.8"/>
  <text x="180" y="146" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#0F172A">{label}</text>
</svg>"""
    svg_path.write_text(svg_content, encoding="utf-8")
    return svg_path
