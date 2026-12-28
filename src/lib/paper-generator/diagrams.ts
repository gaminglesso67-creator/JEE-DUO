import { sanitizeSvgContent } from "@/lib/security/sanitize";

export type DiagramKind = "circuit" | "ray_optics" | "molecule" | "graph";

export interface DiagramSpecInput {
  kind: DiagramKind;
  title: string;
  params?: Record<string, string | number>;
}

function esc(val: string | number): string {
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Deterministic Scientific SVG Diagram Generator (Section 33).
 * Produces clean, high-contrast vector illustrations with preserved units & labels,
 * sanitized to prevent any script or external reference injection.
 */
export function generateDeterministicSvgDiagram(
  questionIdCode: string,
  spec: DiagramSpecInput
): string {
  let raw = "";
  const title = esc(spec.title || questionIdCode);

  if (spec.kind === "circuit") {
    const r1 = esc(spec.params?.r1 ?? "6 Ω");
    const r2 = esc(spec.params?.r2 ?? "3 Ω");
    raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 170" width="380" height="170">
  <rect width="380" height="170" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
  <circle cx="46" cy="82" r="4.5" fill="#1E3A8A"/>
  <text x="30" y="86" font-family="sans-serif" font-size="12" font-weight="bold" fill="#0F172A">A</text>
  <line x1="50" y1="82" x2="105" y2="82" stroke="#0F172A" stroke-width="2"/>
  <line x1="105" y1="42" x2="105" y2="122" stroke="#0F172A" stroke-width="2"/>
  <line x1="105" y1="42" x2="145" y2="42" stroke="#0F172A" stroke-width="2"/>
  <rect x="145" y="31" width="90" height="22" rx="3" fill="#EFF6FF" stroke="#2563EB" stroke-width="2"/>
  <text x="190" y="46" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="bold" fill="#1E3A8A">${r1}</text>
  <line x1="235" y1="42" x2="275" y2="42" stroke="#0F172A" stroke-width="2"/>
  <line x1="105" y1="122" x2="145" y2="122" stroke="#0F172A" stroke-width="2"/>
  <rect x="145" y="111" width="90" height="22" rx="3" fill="#EFF6FF" stroke="#2563EB" stroke-width="2"/>
  <text x="190" y="126" text-anchor="middle" font-family="sans-serif" font-size="11" font-weight="bold" fill="#1E3A8A">${r2}</text>
  <line x1="235" y1="122" x2="275" y2="122" stroke="#0F172A" stroke-width="2"/>
  <line x1="275" y1="42" x2="275" y2="122" stroke="#0F172A" stroke-width="2"/>
  <line x1="275" y1="82" x2="330" y2="82" stroke="#0F172A" stroke-width="2"/>
  <circle cx="334" cy="82" r="4.5" fill="#1E3A8A"/>
  <text x="344" y="86" font-family="sans-serif" font-size="12" font-weight="bold" fill="#0F172A">B</text>
  <text x="190" y="156" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="#475569">${title}</text>
</svg>`;
  } else if (spec.kind === "ray_optics") {
    const f = esc(spec.params?.focal ?? "f = 15 cm");
    const u = esc(spec.params?.u ?? "u = 30 cm");
    raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 170" width="380" height="170">
  <rect width="380" height="170" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
  <line x1="24" y1="84" x2="356" y2="84" stroke="#64748B" stroke-dasharray="4 3" stroke-width="1.5"/>
  <ellipse cx="190" cy="84" rx="11" ry="52" fill="#EFF6FF" stroke="#2563EB" stroke-width="2"/>
  <line x1="80" y1="84" x2="80" y2="42" stroke="#0F172A" stroke-width="2.5"/>
  <polygon points="80,36 75,46 85,46" fill="#0F172A"/>
  <line x1="80" y1="42" x2="190" y2="42" stroke="#DC2626" stroke-width="1.8"/>
  <line x1="190" y1="42" x2="300" y2="126" stroke="#DC2626" stroke-width="1.8"/>
  <line x1="80" y1="42" x2="300" y2="126" stroke="#16A34A" stroke-width="1.5" stroke-dasharray="3 2"/>
  <circle cx="245" cy="84" r="3" fill="#2563EB"/>
  <text x="245" y="75" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#1E3A8A">F (${f})</text>
  <text x="80" y="102" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#0F172A">Object (${u})</text>
  <text x="190" y="156" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="#475569">${title}</text>
</svg>`;
  } else if (spec.kind === "molecule") {
    const formula = esc(spec.params?.formula ?? "XeF4 (Square Planar, sp3d2)");
    raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 170" width="380" height="170">
  <rect width="380" height="170" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
  <line x1="190" y1="82" x2="132" y2="46" stroke="#0F172A" stroke-width="2.2"/>
  <line x1="190" y1="82" x2="248" y2="46" stroke="#0F172A" stroke-width="2.2"/>
  <line x1="190" y1="82" x2="132" y2="118" stroke="#0F172A" stroke-width="2.2"/>
  <line x1="190" y1="82" x2="248" y2="118" stroke="#0F172A" stroke-width="2.2"/>
  <circle cx="190" cy="82" r="16" fill="#EFF6FF" stroke="#2563EB" stroke-width="2"/>
  <text x="190" y="86" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#1E3A8A">Xe</text>
  <text x="122" y="44" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#16A34A">F</text>
  <text x="258" y="44" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#16A34A">F</text>
  <text x="122" y="128" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#16A34A">F</text>
  <text x="258" y="128" text-anchor="middle" font-family="sans-serif" font-size="12" font-weight="bold" fill="#16A34A">F</text>
  <text x="190" y="156" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="#475569">${formula}</text>
</svg>`;
  } else {
    // Coordinate geometry / calculus graph
    const eq = esc(spec.params?.equation ?? "y = x² - 6x + 14");
    raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 170" width="380" height="170">
  <rect width="380" height="170" rx="8" fill="#FFFFFF" stroke="#CBD5E1"/>
  <line x1="40" y1="126" x2="345" y2="126" stroke="#334155" stroke-width="1.6"/>
  <line x1="90" y1="20" x2="90" y2="142" stroke="#334155" stroke-width="1.6"/>
  <path d="M 110 34 Q 195 142 280 34" fill="none" stroke="#2563EB" stroke-width="2.4"/>
  <circle cx="195" cy="88" r="4" fill="#DC2626"/>
  <text x="204" y="92" font-family="sans-serif" font-size="10" fill="#DC2626">Vertex (3, 5)</text>
  <text x="348" y="130" font-family="sans-serif" font-size="10" fill="#334155">x</text>
  <text x="82" y="24" font-family="sans-serif" font-size="10" fill="#334155">y</text>
  <text x="190" y="158" text-anchor="middle" font-family="sans-serif" font-size="10.5" fill="#475569">${eq}</text>
</svg>`;
  }

  const sanitized = sanitizeSvgContent(raw);
  return sanitized.safeSvg;
}
