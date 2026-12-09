/**
 * components/chat/PdfViewer.tsx
 * v1.14.0 — in-app PDF viewer, mobile and PC.
 *
 * Tapping a PDF in chat used to open it in a new browser tab. Now it
 * opens here, inside Sparks: full-screen black backdrop (same as the
 * image viewer), the page rendered on a canvas, page X of N, prev/next,
 * zoom, and a real Download — all 44px targets, all real actions.
 *
 * Rendering: pdf.js (pdfjs-dist 4.10.38, Apache-2.0), loaded lazily
 * with a dynamic import so it is only in the bundle when a PDF is
 * actually opened. The worker is a verbatim copy of pdfjs-dist's
 * worker kept in public/pdf.worker.min.mjs and served as-is (no CDN,
 * works offline). Native `<iframe>` rendering was considered first and
 * rejected: it cannot honestly report the total page count or drive
 * in-app prev/next — the browser's own toolbar would be the only
 * control, and on some phones it does not appear at all.
 *
 * Safety: the viewer only ever receives the already-signed URL from
 * getMediaUrl() — the storage path is never exposed, nothing is
 * fetched without auth, no new public route. The signed URL is the
 * same one the old new-tab link used.
 *
 * If the PDF will not open, the viewer says so plainly and offers
 * Try again plus Save — never a dead button, never a silent failure,
 * and never an "Open in browser" link: that would open the raw
 * signed URL in a tab, the leak this viewer exists to remove.
 */
"use client";

import { useState, useRef, useEffect, useCallback } from "react";
import { X, Download, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Loader2, Check, RotateCcw } from "lucide-react";
import { downloadSignedFile } from "@/components/chat/fileDownload";

interface PdfViewerProps {
  /** Already-resolved signed URL for the PDF. */
  url: string;
  fileName: string;
  senderName: string;
  timestamp: string;
  onClose: () => void;
}

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3];
const SWIPE_THRESHOLD = 80;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PdfDoc = any;

export function PdfViewer({ url, fileName, senderName, timestamp, onClose }: PdfViewerProps) {
  const [visible, setVisible] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [zoomIndex, setZoomIndex] = useState(2); // 1x = fit width
  const [loading, setLoading] = useState(true);
  const [pageLoading, setPageLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [savedNote, setSavedNote] = useState("");

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pdfRef = useRef<PdfDoc | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  const fitScaleRef = useRef(1);
  const touchStartXRef = useRef<number | null>(null);

  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  useEffect(() => {
    requestAnimationFrame(() => setVisible(true));
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const handleClose = useCallback(() => {
    setVisible(false);
    setTimeout(onClose, 180);
  }, [onClose]);

  // Load the document once (again on retry).
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setTotalPages(0);
    setPage(1);

    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        // The worker is a verbatim copy of pdfjs-dist's worker, kept
        // in public/ so Next serves it as-is. Do NOT bundle it with
        // `new URL(..., import.meta.url)`: Next 14's Terser step
        // tries to minify the emitted worker as a module and the
        // build fails ("import/export cannot be used outside of
        // module code"). No CDN either — this file works offline.
        // When pdfjs-dist is upgraded, copy the worker again from
        // node_modules/pdfjs-dist/build/pdf.worker.min.mjs.
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
        const loadingTask = pdfjs.getDocument({ url });
        const pdf = await loadingTask.promise;
        if (cancelled) {
          pdf.destroy();
          return;
        }
        pdfRef.current = pdf;
        setTotalPages(pdf.numPages);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setLoading(false);
          setError("Couldn't open this PDF.");
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
      pdfRef.current?.destroy();
      pdfRef.current = null;
    };
  }, [url, reloadKey]);

  // Render the current page whenever it, the zoom, or the document changes.
  useEffect(() => {
    if (loading || error || !pdfRef.current || totalPages === 0) return;
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let cancelled = false;
    setPageLoading(true);
    (async () => {
      try {
        const pdf = pdfRef.current;
        const pdfPage = await pdf.getPage(page);
        if (cancelled) return;
        // Fit the page to the container width at 1x, then apply zoom.
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const containerWidth = container.clientWidth - 32; // px-4 padding
        fitScaleRef.current = Math.min(1.5, containerWidth / baseViewport.width);
        const scale = fitScaleRef.current * zoom;
        const viewport = pdfPage.getViewport({ scale });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        const renderTask = pdfPage.render({
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTaskRef.current = renderTask;
        await renderTask.promise;
        if (!cancelled) setPageLoading(false);
      } catch {
        if (!cancelled) {
          setPageLoading(false);
          setError("Couldn't open this PDF.");
        }
      }
    })();

    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel();
      renderTaskRef.current = null;
    };
  }, [page, zoom, loading, error, totalPages]);

  const goTo = useCallback(
    (next: number) => {
      if (totalPages === 0) return;
      const clamped = Math.max(1, Math.min(totalPages, next));
      if (clamped === page) return;
      setPage(clamped);
      containerRef.current?.scrollTo({ top: 0 });
    },
    [page, totalPages]
  );

  const zoomIn = () => setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1));
  const zoomOut = () => setZoomIndex((i) => Math.max(0, i - 1));

  // PC: Esc closes, arrow keys turn pages, +/- zooms.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleClose();
      if (e.key === "ArrowLeft") goTo(page - 1);
      if (e.key === "ArrowRight") goTo(page + 1);
      if (e.key === "+" || e.key === "=") zoomIn();
      if (e.key === "-") zoomOut();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleClose, goTo, page]);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      // Blob download only — never window.open(url): opening the
      // signed URL in a tab is the leak Mustapha complained about
      // (a raw Supabase URL in the address bar). If the download
      // fails, say so in the viewer instead of opening the URL.
      const ok = await downloadSignedFile(url, fileName || "document.pdf");
      if (ok) {
        setSavedNote("Saved");
        setTimeout(() => setSavedNote(""), 2000);
      } else {
        setSavedNote("Couldn't save — try again");
        setTimeout(() => setSavedNote(""), 3000);
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleRetry = () => {
    setReloadKey((k) => k + 1);
  };

  return (
    <div
      className="fixed inset-0 z-[200] flex flex-col"
      style={{
        background: "rgba(0,0,0,0.96)",
        opacity: visible ? 1 : 0,
        transition: "opacity 180ms ease-out",
      }}
      role="dialog"
      aria-label={fileName || "PDF document"}
    >
      {/* Top bar: file name + sender/time, close. */}
      <div className="flex items-center justify-between gap-3 px-4 pt-5 pb-3 relative z-10">
        <div className="text-white min-w-0">
          <div className="text-body font-semibold truncate">{fileName || "PDF document"}</div>
          <div className="text-caption text-white/60 truncate">
            {senderName} · {timestamp}
          </div>
        </div>
        <button
          onClick={handleClose}
          className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 active:scale-95 transition-transform"
          style={{ background: "rgba(255,255,255,0.15)" }}
          aria-label="Close PDF viewer"
        >
          <X size={20} color="white" strokeWidth={2} />
        </button>
      </div>

      {/* Centre: the page. */}
      <div
        ref={containerRef}
        className="flex-1 overflow-auto relative min-h-0 px-4"
        onTouchStart={(e) => {
          touchStartXRef.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          const startX = touchStartXRef.current;
          touchStartXRef.current = null;
          if (startX === null || zoom > 1) return;
          const endX = e.changedTouches[0]?.clientX ?? startX;
          const dx = endX - startX;
          if (Math.abs(dx) > SWIPE_THRESHOLD) goTo(page + (dx < 0 ? 1 : -1));
        }}
      >
        {loading && (
          <div className="flex flex-col items-center justify-center h-full gap-4">
            {/* Skeleton page while the PDF loads. */}
            <div
              className="rounded-[16px] animate-pulse"
              style={{ background: "rgba(255,255,255,0.12)", width: "min(80vw, 420px)", height: "min(60vh, 560px)" }}
            />
            <div className="flex items-center gap-2 text-white/70">
              <Loader2 size={18} className="animate-spin" />
              <span className="text-body">Opening PDF…</span>
            </div>
          </div>
        )}

        {error && !loading && (
          <div className="flex flex-col items-center justify-center h-full gap-3 px-6 text-center">
            <p className="text-white text-body font-semibold">Couldn&apos;t open this PDF</p>
            <p className="text-white/60 text-body">
              The file may be damaged, or your connection dropped while loading it.
            </p>
            <div className="flex items-center gap-3 mt-2">
              <button
                onClick={handleRetry}
                className="min-h-11 px-5 rounded-full flex items-center gap-2 active:scale-95 transition-transform"
                style={{ background: "var(--color-blue)" }}
              >
                <RotateCcw size={18} color="white" strokeWidth={2} />
                <span className="text-white text-body font-semibold">Try again</span>
              </button>
              {/* No "Open in browser" here: that opened the raw signed
                  URL in a tab, the leak this viewer exists to remove.
                  Saving downloads the same file without showing a URL. */}
              <button
                onClick={handleDownload}
                disabled={downloading}
                className="min-h-11 px-5 rounded-full flex items-center gap-2 active:scale-95 transition-transform disabled:opacity-50"
                style={{ background: "rgba(255,255,255,0.15)" }}
              >
                <Download size={18} color="white" strokeWidth={2} />
                <span className="text-white text-body font-semibold">{savedNote || "Save"}</span>
              </button>
            </div>
          </div>
        )}

        {!loading && !error && totalPages > 0 && (
          <div className="flex justify-center pb-4 relative">
            {pageLoading && (
              <div className="absolute inset-0 flex items-start justify-center pt-10">
                <Loader2 size={28} color="white" className="animate-spin" />
              </div>
            )}
            <canvas
              ref={canvasRef}
              className="rounded-[8px] shadow-lg"
              style={{ opacity: pageLoading ? 0.25 : 1, transition: "opacity 200ms ease-out", background: "white" }}
              aria-label={`Page ${page} of ${totalPages}`}
            />
          </div>
        )}
      </div>

      {/* Bottom bar: prev/next, page count, zoom, download. */}
      {!loading && !error && totalPages > 0 && (
        <div className="px-4 pb-7 pt-3 relative z-10">
          <div className="flex items-center justify-between gap-2">
            <button
              onClick={() => goTo(page - 1)}
              disabled={page <= 1}
              aria-label="Previous page"
              className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 disabled:opacity-30 active:scale-95 transition-all"
              style={{ background: "rgba(255,255,255,0.15)" }}
            >
              <ChevronLeft size={22} color="white" strokeWidth={2} />
            </button>

            <span className="text-white text-body font-medium tabular-nums" aria-live="polite">
              Page {page} of {totalPages}
            </span>

            <button
              onClick={() => goTo(page + 1)}
              disabled={page >= totalPages}
              aria-label="Next page"
              className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0 disabled:opacity-30 active:scale-95 transition-all"
              style={{ background: "rgba(255,255,255,0.15)" }}
            >
              <ChevronRight size={22} color="white" strokeWidth={2} />
            </button>
          </div>

          <div className="flex items-center justify-center gap-6 mt-3">
            <button
              onClick={zoomOut}
              disabled={zoomIndex <= 0}
              aria-label="Zoom out"
              className="w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-30 active:scale-95 transition-all"
              style={{ background: "rgba(255,255,255,0.15)" }}
            >
              <ZoomOut size={20} color="white" strokeWidth={2} />
            </button>
            <span className="text-white/80 text-body tabular-nums w-12 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              onClick={zoomIn}
              disabled={zoomIndex >= ZOOM_STEPS.length - 1}
              aria-label="Zoom in"
              className="w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-30 active:scale-95 transition-all"
              style={{ background: "rgba(255,255,255,0.15)" }}
            >
              <ZoomIn size={20} color="white" strokeWidth={2} />
            </button>
            <button
              onClick={handleDownload}
              disabled={downloading}
              aria-label="Download PDF"
              className="flex flex-col items-center gap-1 active:scale-95 transition-transform disabled:opacity-50 min-w-11"
            >
              {savedNote ? (
                <Check size={22} color="white" strokeWidth={2} />
              ) : (
                <Download size={22} color="white" strokeWidth={2} />
              )}
              <span className="text-caption text-white/80">{savedNote || "Save"}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
