"use client";

import * as React from "react";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crop,
  Trash2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Badge, Button } from "@/components/ui/primitives";

export interface VisualRegionBox {
  id: string;
  question_number: number;
  page_number: number;
  bbox: { x: number; y: number; width: number; height: number };
  verified: boolean;
}

/**
 * Interactive Visual PDF Region Selection & Cropping Editor (Part B — Section 23).
 * Allows administrators to draw, select, delete, verify, and visually crop high-resolution
 * question regions directly from the original PDF canvas when automatic extraction is unreliable.
 */
export function VisualRegionEditor({
  pdfUrl,
  regions,
  onChangeRegions,
  onCropCaptured,
}: {
  pdfUrl: string;
  regions: VisualRegionBox[];
  onChangeRegions: (next: VisualRegionBox[]) => void;
  onCropCaptured?: (questionNumber: number, pngBlob: Blob) => Promise<void>;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const overlayRef = React.useRef<HTMLDivElement | null>(null);
  const pdfDocRef = React.useRef<unknown>(null);

  const [numPages, setNumPages] = React.useState(1);
  const [pageNumber, setPageNumber] = React.useState(1);
  const [scale, setScale] = React.useState(1.25);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [drawingStart, setDrawingStart] = React.useState<{
    x: number;
    y: number;
  } | null>(null);
  const [draftBox, setDraftBox] = React.useState<{
    x: number;
    y: number;
    width: number;
    height: number;
  } | null>(null);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        if (!pdfjs.GlobalWorkerOptions.workerSrc) {
          pdfjs.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${pdfjs.version}/build/pdf.worker.min.mjs`;
        }
        const doc = await pdfjs.getDocument({
          url: pdfUrl,
          withCredentials: true,
        }).promise;
        if (cancelled) return;
        pdfDocRef.current = doc;
        setNumPages(doc.numPages);
      } catch {
        setStatusMsg("Unable to load PDF for visual region editor.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfUrl]);

  React.useEffect(() => {
    let cancelled = false;
    const doc = pdfDocRef.current as {
      getPage: (n: number) => Promise<{
        getViewport: (o: { scale: number }) => { width: number; height: number };
        render: (o: unknown) => { promise: Promise<void> };
      }>;
    } | null;
    if (!doc || !canvasRef.current) return;

    (async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled || !canvasRef.current) return;
      const viewport = page.getViewport({ scale });
      const canvas = canvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    })();
    return () => {
      cancelled = true;
    };
  }, [pageNumber, scale, numPages]);

  // Keyboard shortcuts for faster verification (Section 23)
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === "ArrowLeft") setPageNumber((p) => Math.max(1, p - 1));
      if (e.key === "ArrowRight") setPageNumber((p) => Math.min(numPages, p + 1));
      if (e.key === "Delete" && selectedId) {
        onChangeRegions(regions.filter((r) => r.id !== selectedId));
        setSelectedId(null);
      }
      if (e.key.toLowerCase() === "v" && selectedId) {
        onChangeRegions(
          regions.map((r) =>
            r.id === selectedId ? { ...r, verified: !r.verified } : r
          )
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [numPages, regions, selectedId, onChangeRegions]);

  const getRelativeCoords = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return { x: 0, y: 0 };
    return {
      x: Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const pt = getRelativeCoords(e);
    setDrawingStart(pt);
    setDraftBox({ x: pt.x, y: pt.y, width: 0, height: 0 });
  };

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!drawingStart) return;
    const pt = getRelativeCoords(e);
    setDraftBox({
      x: Math.min(drawingStart.x, pt.x),
      y: Math.min(drawingStart.y, pt.y),
      width: Math.abs(pt.x - drawingStart.x),
      height: Math.abs(pt.y - drawingStart.y),
    });
  };

  const handleMouseUp = () => {
    if (!drawingStart || !draftBox) return;
    setDrawingStart(null);
    if (draftBox.width < 0.03 || draftBox.height < 0.02) {
      setDraftBox(null);
      return;
    }
    const nextNum =
      regions.length > 0
        ? Math.max(...regions.map((r) => r.question_number)) + 1
        : 1;
    const newRegion: VisualRegionBox = {
      id: `reg-${Date.now()}`,
      question_number: nextNum,
      page_number: pageNumber,
      bbox: draftBox,
      verified: false,
    };
    onChangeRegions([...regions, newRegion]);
    setSelectedId(newRegion.id);
    setDraftBox(null);
  };

  async function captureSelectedCrop() {
    const region = regions.find((r) => r.id === selectedId);
    if (!region || !canvasRef.current || !onCropCaptured) return;
    const src = canvasRef.current;
    const sx = Math.floor(region.bbox.x * src.width);
    const sy = Math.floor(region.bbox.y * src.height);
    const sw = Math.max(20, Math.floor(region.bbox.width * src.width));
    const sh = Math.max(20, Math.floor(region.bbox.height * src.height));

    const out = document.createElement("canvas");
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, sw, sh);

    out.toBlob(async (blob) => {
      if (!blob) return;
      await onCropCaptured(region.question_number, blob);
      setStatusMsg(
        `Captured lossless PNG crop for Q${String(region.question_number).padStart(3, "0")}.`
      );
    }, "image/png");
  }

  const pageRegions = regions.filter((r) => r.page_number === pageNumber);

  return (
    <div className="rounded-xl border border-border bg-surface overflow-hidden">
      <div className="px-3 py-2 border-b border-border bg-elevated flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pageNumber <= 1}
            onClick={() => setPageNumber((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="tabular-nums font-medium">
            Page {pageNumber} / {numPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pageNumber >= numPages}
            onClick={() => setPageNumber((p) => Math.min(numPages, p + 1))}
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setScale((s) => Math.max(0.8, s - 0.2))}
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setScale((s) => Math.min(2.2, s + 0.2))}
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-secondary hidden sm:inline">
            Drag on PDF to draw question region • Keys: ←/→ page, V verify, Del remove
          </span>
          {selectedId && onCropCaptured ? (
            <Button
              type="button"
              size="xs"
              onClick={() => void captureSelectedCrop()}
            >
              <Crop className="h-3.5 w-3.5" />
              Save Region Crop
            </Button>
          ) : null}
          {selectedId ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => {
                onChangeRegions(regions.filter((r) => r.id !== selectedId));
                setSelectedId(null);
              }}
            >
              <Trash2 className="h-3.5 w-3.5 text-error" />
            </Button>
          ) : null}
        </div>
      </div>

      {statusMsg ? (
        <div className="px-3 py-1.5 bg-success/10 border-b border-success/30 text-success text-xs">
          {statusMsg}
        </div>
      ) : null}

      <div className="p-3 overflow-auto max-h-[520px] bg-zinc-900/40 flex justify-center">
        <div
          ref={overlayRef}
          onMouseDown={handleMouseDown}
          onMouseMove={handleMouseMove}
          onMouseUp={handleMouseUp}
          className="relative inline-block select-none cursor-crosshair"
        >
          <canvas ref={canvasRef} className="bg-white rounded shadow-md" />
          {pageRegions.map((reg) => (
            <div
              key={reg.id}
              onClick={(ev) => {
                ev.stopPropagation();
                setSelectedId(reg.id);
              }}
              style={{
                left: `${reg.bbox.x * 100}%`,
                top: `${reg.bbox.y * 100}%`,
                width: `${reg.bbox.width * 100}%`,
                height: `${reg.bbox.height * 100}%`,
              }}
              className={`absolute border-2 rounded cursor-pointer ${
                selectedId === reg.id
                  ? "border-accent bg-accent/20"
                  : reg.verified
                  ? "border-success bg-success/10"
                  : "border-warning bg-warning/10"
              }`}
            >
              <Badge
                variant={reg.verified ? "success" : "warning"}
                className="text-[10px] px-1.5 py-0 -mt-5"
              >
                {reg.verified ? <CheckCircle2 className="h-2.5 w-2.5" /> : null}
                Q{String(reg.question_number).padStart(3, "0")}
              </Badge>
            </div>
          ))}
          {draftBox ? (
            <div
              style={{
                left: `${draftBox.x * 100}%`,
                top: `${draftBox.y * 100}%`,
                width: `${draftBox.width * 100}%`,
                height: `${draftBox.height * 100}%`,
              }}
              className="absolute border-2 border-dashed border-accent bg-accent/15 pointer-events-none"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}
