import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Eye,
  EyeOff,
  Grid,
  Loader2,
  Maximize2,
  Minimize2,
  Monitor,
  Presentation,
  RefreshCw,
  SkipBack,
  SkipForward,
} from "lucide-react";
import {
  buildGoogleSlidesEmbedUrl,
  buildGoogleSlidesViewUrl,
  extractGoogleSlidesId,
} from "@repo/shared";
import { useWebRtcHost } from "../context/WebRtcHostContext";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface GoogleSlidesViewerProps {
  url: string;
  title?: string;
  hideTitle?: boolean;
  onLoadUrl?: (url: string, title?: string) => void;
  className?: string;
}

export function GoogleSlidesViewer({
  url,
  title = "Google Slides",
  hideTitle = false,
  onLoadUrl,
  className = "",
}: GoogleSlidesViewerProps) {
  const { registerSlidesController, notifySlidesStateChanged } = useWebRtcHost();
  const presentationId = useMemo(() => extractGoogleSlidesId(url), [url]);

  const [mode, setMode] = useState<"pdf" | "embed">("pdf");
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [totalSlides, setTotalSlides] = useState(0);
  const [currentSlide, setCurrentSlide] = useState(1);
  const [loading, setLoading] = useState(true);
  const [rendering, setRendering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [blackout, setBlackout] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showGrid, setShowGrid] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);
  const [stageWidth, setStageWidth] = useState(960);

  // Track stage container width for crisp canvas scaling (rAF-throttled)
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect?.width ?? 0);
      if (width <= 100) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        setStageWidth(width);
      });
    });
    observer.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  // Fetch & parse PDF from backend proxy
  useEffect(() => {
    if (!presentationId || mode !== "pdf") {
      setLoading(false);
      setPdfDoc(null);
      return;
    }

    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    (async () => {
      try {
        setLoading(true);
        setError(null);
        setTotalSlides(0);
        setCurrentSlide(1);
        const pdfUrl = `/api/slides/${encodeURIComponent(presentationId)}/pdf${
          reloadNonce > 0 ? `?refresh=1&t=${reloadNonce}` : ""
        }`;
        const res = await fetch(pdfUrl, { cache: "no-store" });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(body.error || `Failed to load slides (${res.status})`);
        }
        const data = await res.arrayBuffer();
        if (cancelled) return;

        loadingTask = pdfjsLib.getDocument({ data });
        const loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }

        setPdfDoc(loadedDoc);
        setTotalSlides(loadedDoc.numPages);
        setCurrentSlide((prev) => Math.min(Math.max(1, prev), loadedDoc.numPages));
      } catch (err) {
        if (!cancelled) {
          setPdfDoc(null);
          setTotalSlides(0);
          setError(err instanceof Error ? err.message : "Could not load Google Slides presentation");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      if (loadingTask) void loadingTask.destroy();
    };
  }, [presentationId, mode, reloadNonce]);

  // Render current slide onto canvas (via offscreen buffer to prevent black flashes and concurrent-canvas errors)
  useEffect(() => {
    if (!pdfDoc || loading || mode !== "pdf" || !canvasRef.current) return;
    let cancelled = false;

    const cancelActiveRender = async () => {
      const active = renderTaskRef.current;
      if (!active) return;
      renderTaskRef.current = null;
      try { active.cancel(); } catch { /* ignore */ }
      try { await active.promise; } catch { /* ignore cancellation rejection */ }
    };

    (async () => {
      try {
        setRendering(true);
        await cancelActiveRender();
        if (cancelled || !canvasRef.current) return;

        const page = await pdfDoc.getPage(currentSlide);
        if (cancelled || !canvasRef.current) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const targetWidth = Math.max(320, stageWidth);
        const cssScale = targetWidth / baseViewport.width;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale: cssScale * dpr });

        const offscreen = document.createElement("canvas");
        offscreen.width = Math.floor(viewport.width);
        offscreen.height = Math.floor(viewport.height);
        const offCtx = offscreen.getContext("2d");
        if (!offCtx) return;

        const task = page.render({ canvasContext: offCtx, viewport, canvas: offscreen });
        renderTaskRef.current = task;
        await task.promise;
        if (renderTaskRef.current === task) renderTaskRef.current = null;
        if (cancelled || !canvasRef.current) return;

        const canvas = canvasRef.current;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        canvas.width = offscreen.width;
        canvas.height = offscreen.height;
        canvas.style.width = `${Math.floor(baseViewport.width * cssScale)}px`;
        canvas.style.height = `${Math.floor(baseViewport.height * cssScale)}px`;
        ctx.drawImage(offscreen, 0, 0);
      } catch (err) {
        if (!cancelled && !(err instanceof Error && err.name === "RenderingCancelledException")) {
          console.error("Slide render error:", err);
        }
      } finally {
        if (!cancelled) setRendering(false);
      }
    })();

    return () => {
      cancelled = true;
      void cancelActiveRender();
    };
  }, [pdfDoc, loading, currentSlide, stageWidth, mode]);

  const goNext = useCallback(() => {
    setCurrentSlide((prev) =>
      totalSlides > 0 ? Math.min(totalSlides, prev + 1) : prev
    );
  }, [totalSlides]);

  const goPrev = useCallback(() => {
    setCurrentSlide((prev) => Math.max(1, prev - 1));
  }, []);

  const goToSlide = useCallback(
    (slide: number) => {
      setCurrentSlide(() => {
        if (totalSlides <= 0) return 1;
        return Math.min(totalSlides, Math.max(1, slide));
      });
    },
    [totalSlides]
  );

  const goFirst = useCallback(() => setCurrentSlide(1), []);
  const goLast = useCallback(() => {
    if (totalSlides > 0) setCurrentSlide(totalSlides);
  }, [totalSlides]);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.();
    } else {
      void el.requestFullscreen?.();
    }
  }, []);

  // Keyboard navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "Home") {
        e.preventDefault();
        goFirst();
      } else if (e.key === "End") {
        e.preventDefault();
        goLast();
      } else if (e.key === "b" || e.key === "B") {
        e.preventDefault();
        setBlackout((prev) => !prev);
      } else if (e.key === "f" || e.key === "F") {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goNext, goPrev, goFirst, goLast, toggleFullscreen]);

  // Register live controller with WebRTC Host Context
  const stateRef = useRef({
    presentationId,
    title,
    currentSlide,
    totalSlides,
    blackout,
    mode,
  });
  stateRef.current = {
    presentationId,
    title,
    currentSlide,
    totalSlides,
    blackout,
    mode,
  };

  useEffect(() => {
    registerSlidesController({
      getState: () => ({
        active: true,
        presentationId: stateRef.current.presentationId,
        title: stateRef.current.title,
        currentSlide: stateRef.current.currentSlide,
        totalSlides: stateRef.current.totalSlides,
        blackout: stateRef.current.blackout,
        mode: stateRef.current.mode,
      }),
      next: goNext,
      prev: goPrev,
      goto: goToSlide,
      first: goFirst,
      last: goLast,
      setBlackout: (enabled) =>
        setBlackout((prev) => (enabled === undefined ? !prev : enabled)),
      toggleFullscreen,
      setPointer: (x, y) => {
        if (x === null || y === null) setPointer(null);
        else setPointer({ x, y });
      },
      loadUrl: onLoadUrl,
    });

    return () => {
      registerSlidesController(null);
    };
  }, [
    registerSlidesController,
    goNext,
    goPrev,
    goToSlide,
    goFirst,
    goLast,
    toggleFullscreen,
    onLoadUrl,
  ]);

  useEffect(() => {
    notifySlidesStateChanged();
  }, [
    presentationId,
    title,
    currentSlide,
    totalSlides,
    blackout,
    mode,
    notifySlidesStateChanged,
  ]);

  if (!presentationId) {
    return (
      <div className="rounded-2xl border border-amber-900/60 bg-amber-950/30 p-6 text-sm text-amber-200">
        Invalid Google Slides URL. Expected a link like{" "}
        <code className="rounded bg-black/40 px-1.5 py-0.5 text-xs">
          https://docs.google.com/presentation/d/&lt;id&gt;/edit
        </code>
        .
      </div>
    );
  }

  const embedUrl = buildGoogleSlidesEmbedUrl(presentationId);
  const externalUrl = buildGoogleSlidesViewUrl(presentationId);

  return (
    <div
      className={`overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 ${className}`}
    >
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/90 px-3 py-1.5 sm:px-3.5">
        <div className="flex min-w-0 items-center gap-2">
          {!hideTitle && (
            <>
              <Presentation className="h-4 w-4 shrink-0 text-amber-400" />
              <span className="truncate text-xs font-semibold text-zinc-200 sm:text-sm">
                {title}
              </span>
            </>
          )}
          {mode === "pdf" && totalSlides > 0 && (
            <span className="shrink-0 rounded-full border border-zinc-700 bg-zinc-800 px-2 py-0.5 font-mono text-[11px] font-medium text-emerald-300">
              {currentSlide} / {totalSlides}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Renderer mode toggle */}
          <div className="inline-flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setMode("pdf")}
              className={`rounded-md px-2 py-0.5 font-medium transition ${
                mode === "pdf"
                  ? "bg-emerald-700 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
              title="Native canvas renderer with instant WebRTC remote control"
            >
              Native
            </button>
            <button
              type="button"
              onClick={() => setMode("embed")}
              className={`rounded-md px-2 py-0.5 font-medium transition ${
                mode === "embed"
                  ? "bg-emerald-700 text-white"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
              title="Google Slides iframe embed"
            >
              Embed
            </button>
          </div>

          {mode === "pdf" && totalSlides > 1 && (
            <button
              type="button"
              onClick={() => setShowGrid((prev) => !prev)}
              title="Toggle slide jump grid"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition ${
                showGrid
                  ? "border-emerald-700 bg-emerald-950/70 text-emerald-300"
                  : "border-zinc-700 bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700"
              }`}
            >
              <Grid className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Slides</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setBlackout((prev) => !prev)}
            title="Blackout screen (B)"
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition ${
              blackout
                ? "border-amber-600 bg-amber-950/70 text-amber-200"
                : "border-zinc-700 bg-zinc-800/80 text-zinc-300 hover:bg-zinc-700"
            }`}
          >
            {blackout ? (
              <Eye className="h-3.5 w-3.5" />
            ) : (
              <EyeOff className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {blackout ? "Resume" : "Blackout"}
            </span>
          </button>

          {mode === "pdf" && (
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              title="Refresh presentation from Google Slides"
              className="rounded-lg border border-zinc-700 bg-zinc-800/80 p-1.5 text-zinc-300 transition hover:bg-zinc-700 hover:text-white"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            title="Toggle fullscreen (F)"
            className="rounded-lg border border-zinc-700 bg-zinc-800/80 p-1.5 text-zinc-300 transition hover:bg-zinc-700 hover:text-white"
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" />
            )}
          </button>

          <a
            href={externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            title="Open in Google Slides"
            className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2 py-1 text-xs font-medium text-zinc-300 transition hover:bg-zinc-700 hover:text-white"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="hidden md:inline">Google Slides</span>
          </a>
        </div>
      </div>

      {/* Slide Stage */}
      <div
        ref={stageRef}
        className="relative flex aspect-video max-h-[62vh] w-full items-center justify-center bg-black select-none"
      >
        {mode === "pdf" ? (
          <>
            {loading ? (
              <div className="flex flex-col items-center gap-3 py-12 text-zinc-400">
                <Loader2 className="h-7 w-7 animate-spin text-emerald-400" />
                <span className="text-xs">
                  Loading Google Slides deck...
                </span>
              </div>
            ) : error ? (
              <div className="max-w-md space-y-3 p-6 text-center">
                <p className="text-sm font-medium text-red-300">{error}</p>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setMode("embed")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    <Monitor className="h-3.5 w-3.5" />
                    Try Google Embed Mode
                  </button>
                  <a
                    href={externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open in Google Slides
                  </a>
                </div>
              </div>
            ) : (
              <div className="relative flex h-full w-full items-center justify-center">
                <canvas
                  ref={canvasRef}
                  onClick={goNext}
                  className="max-h-full max-w-full cursor-pointer object-contain"
                />
                {rendering && (
                  <div className="pointer-events-none absolute top-3 right-3 rounded-full bg-zinc-950/80 px-2.5 py-1 text-[11px] text-zinc-400">
                    Rendering...
                  </div>
                )}
                {pointer && (
                  <div
                    className="pointer-events-none absolute h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-red-500 shadow-[0_0_16px_4px_rgba(239,68,68,0.85)] ring-2 ring-white/80 transition-all duration-75"
                    style={{
                      left: `${pointer.x * 100}%`,
                      top: `${pointer.y * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <iframe
            src={embedUrl}
            title={title}
            allowFullScreen
            className="aspect-video w-full border-0 bg-black"
            {...({ credentialless: "true" } as Record<string, string>)}
          />
        )}

        {/* Blackout Curtain */}
        {blackout && (
          <button
            type="button"
            onClick={() => setBlackout(false)}
            className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black text-zinc-500 transition hover:text-zinc-300"
          >
            <EyeOff className="mb-2 h-8 w-8 opacity-60" />
            <span className="text-xs font-medium">
              Screen blacked out — click or press B to resume
            </span>
          </button>
        )}
      </div>

      {/* Bottom Playback Bar (Native mode) */}
      {mode === "pdf" && totalSlides > 0 && (
        <div className="border-t border-zinc-800 bg-zinc-900/90 px-3 py-2.5 sm:px-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={goFirst}
                disabled={currentSlide <= 1}
                title="First slide (Home)"
                className="rounded-lg border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-35"
              >
                <SkipBack className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={goPrev}
                disabled={currentSlide <= 1}
                title="Previous slide (←)"
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 transition hover:bg-zinc-700 disabled:opacity-35"
              >
                <ChevronLeft className="h-4 w-4" />
                Prev
              </button>
              <button
                type="button"
                onClick={goNext}
                disabled={currentSlide >= totalSlides}
                title="Next slide (→ or Space)"
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-35"
              >
                Next
                <ChevronRight className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={goLast}
                disabled={currentSlide >= totalSlides}
                title="Last slide (End)"
                className="rounded-lg border border-zinc-700 bg-zinc-800 p-1.5 text-zinc-200 transition hover:bg-zinc-700 disabled:opacity-35"
              >
                <SkipForward className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-1 items-center gap-2 sm:max-w-xs">
              <input
                type="range"
                min={1}
                max={totalSlides}
                value={currentSlide}
                onChange={(e) => goToSlide(Number(e.target.value))}
                aria-label="Slide position"
                className="h-1.5 w-full cursor-pointer accent-emerald-500"
              />
              <span className="shrink-0 font-mono text-xs text-zinc-400">
                {currentSlide}/{totalSlides}
              </span>
            </div>
          </div>

          {showGrid && (
            <div className="mt-3 flex flex-wrap gap-1.5 border-t border-zinc-800 pt-2.5">
              {Array.from({ length: totalSlides }, (_, idx) => {
                const n = idx + 1;
                const active = n === currentSlide;
                return (
                  <button
                    key={n}
                    type="button"
                    onClick={() => goToSlide(n)}
                    className={`h-8 w-10 rounded-lg border font-mono text-xs font-medium transition ${
                      active
                        ? "border-emerald-500 bg-emerald-600 text-white"
                        : "border-zinc-700 bg-zinc-950 text-zinc-300 hover:border-zinc-500 hover:text-white"
                    }`}
                  >
                    {n}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
