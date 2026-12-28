"use client";

import * as React from "react";
import {
  ChevronLeft,
  ChevronRight,
  Maximize2,
  Minimize2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

/**
 * On-demand single-page PDF.js Canvas Viewer supporting:
 * - Lazy page rendering (never loads/renders all pages at once!)
 * - Zoom in / Zoom out
 * - Question-to-page jump & automatic vertical scroll to mapped bounding box
 * - Fullscreen PDF view toggle
 */
export function PdfPageViewer({
  pdfUrl,
  targetPage = 1,
  highlightBox,
  onPageChange,
  className,
}: {
  pdfUrl: string;
  targetPage?: number | null;
  highlightBox?: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null;
  onPageChange?: (page: number) => void;
  className?: string;
}) {
  const canvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const scrollContainerRef = React.useRef<HTMLDivElement | null>(null);
  const pdfDocRef = React.useRef<unknown>(null);

  const [numPages, setNumPages] = React.useState<number>(1);
  const [pageNumber, setPageNumber] = React.useState<number>(targetPage || 1);
  const [scale, setScale] = React.useState<number>(1.2);
  const [fullscreen, setFullscreen] = React.useState<boolean>(false);
  const [loading, setLoading] = React.useState<boolean>(true);
  const [error, setError] = React.useState<string | null>(null);

  const [prevTargetPage, setPrevTargetPage] = React.useState(targetPage);
  if (
    targetPage !== prevTargetPage &&
    targetPage &&
    targetPage >= 1 &&
    targetPage <= numPages
  ) {
    setPrevTargetPage(targetPage);
    setPageNumber(targetPage);
  }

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
        setPageNumber((prev) => Math.min(Math.max(1, prev), doc.numPages));
        setError(null);
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Could not render PDF document."
          );
          setLoading(false);
        }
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
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: ctx, viewport, canvas }).promise;

        // Auto-scroll to mapped question bounding box when provided
        if (!cancelled && highlightBox && scrollContainerRef.current) {
          const targetTop = Math.max(0, highlightBox.y * viewport.height - 36);
          scrollContainerRef.current.scrollTo({
            top: targetTop,
            behavior: "smooth",
          });
        }
      } catch {
        // Ignore transient render cancellation on rapid page flips
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pageNumber, scale, loading, highlightBox]);

  const changePage = (next: number) => {
    const clamped = Math.min(Math.max(1, next), numPages);
    setPageNumber(clamped);
    onPageChange?.(clamped);
  };

  return (
    <div
      className={cn(
        "flex flex-col rounded-xl border border-border bg-surface overflow-hidden",
        fullscreen ? "fixed inset-3 z-50 shadow-2xl" : "h-full",
        className
      )}
    >
      <div className="h-11 px-3 border-b border-border bg-elevated flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pageNumber <= 1}
            onClick={() => changePage(pageNumber - 1)}
            aria-label="Previous PDF page"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs font-medium tabular-nums px-1.5">
            Page {pageNumber} / {numPages}
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pageNumber >= numPages}
            onClick={() => changePage(pageNumber + 1)}
            aria-label="Next PDF page"
          >
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setScale((s) => Math.max(0.7, Number((s - 0.2).toFixed(2))))}
            aria-label="Zoom out PDF"
          >
            <ZoomOut className="h-3.5 w-3.5" />
          </Button>
          <span className="text-xs tabular-nums text-secondary w-11 text-center">
            {Math.round(scale * 100)}%
          </span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setScale((s) => Math.min(2.6, Number((s + 0.2).toFixed(2))))}
            aria-label="Zoom in PDF"
          >
            <ZoomIn className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setFullscreen((f) => !f)}
            aria-label={fullscreen ? "Exit fullscreen PDF" : "Fullscreen PDF"}
          >
            {fullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </Button>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        className="flex-1 overflow-auto p-3 flex justify-center bg-zinc-900/40 relative min-h-[360px]"
      >
        {loading ? (
          <div className="self-center text-xs text-secondary">
            Rendering question paper PDF...
          </div>
        ) : error ? (
          <div className="self-center text-center space-y-2 p-4">
            <p className="text-xs text-error">{error}</p>
            <iframe
              src={pdfUrl}
              title="Question Paper PDF Fallback"
              className="w-full h-[500px] rounded border border-border bg-white"
            />
          </div>
        ) : (
          <div className="relative inline-block">
            <canvas
              ref={canvasRef}
              className="rounded shadow-md bg-white max-w-none"
            />
            {highlightBox ? (
              <div
                aria-hidden="true"
                style={{
                  left: `${highlightBox.x * 100}%`,
                  top: `${highlightBox.y * 100}%`,
                  width: `${highlightBox.width * 100}%`,
                  height: `${highlightBox.height * 100}%`,
                }}
                className="pointer-events-none absolute border-2 border-accent bg-accent/10 rounded"
              />
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
