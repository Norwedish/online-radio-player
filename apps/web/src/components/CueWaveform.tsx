/**
 * Visual cue editor: a high-resolution waveform (per-pixel min/max envelope built from
 * the S9 peaks API, up to 16 000 points) with draggable cue-in/cue-out handles, intro
 * and outro markers, fade ramps, whole-region moves, wheel/button zoom and a playhead
 * that follows the preview player. Edits go through applyEdit so the numeric fields
 * never see invalid values; dragged handles snap to the other markers when close.
 * The automatic detection's points can be passed as `autoCue`: they render as dashed
 * ghost markers with their time values whenever they differ from the current points.
 */
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";
import { get } from "../lib/api";
import { mmss } from "../lib/format";
import {
  type AutoCueSnapshot,
  type CueEdit,
  applyEdit,
  autoCueDiffers,
  clamp,
  cueTimeLabel,
  effectiveCues,
  MIN_VIEW_SPAN,
  pixelPeaks,
  roundCue,
  snapTime,
  tickStep,
  timeToX,
  xToTime,
  zoomView,
  type WaveView,
} from "../lib/cue-waveform";
import { Button, Spinner, cx } from "./ui";

/** Peaks requested for the editor — far above AzuraCast's low-res waveforms. */
const WAVE_POINTS = 16_000;
const RULER_H = 22;
const WAVE_H = 148;
const TOTAL_H = RULER_H + WAVE_H;
const GRAB_PX = 9;
/** Fades at or below this are treated as "none": no ramp, no handle. */
const FADE_MIN = 0.05;
/** Height of the overview pan bar under the waveform. */
const BAR_H = 14;

const COLORS = {
  bg: "#191c22",
  wave: "#4c5361",
  waveSel: "#8b93a3",
  selTint: "rgba(255, 176, 32, 0.08)",
  edge: "#ffb020",
  edgeText: "#16181c",
  fade: "#7aa7ff",
  marker: "#5fd08a",
  playhead: "#f5f2ea",
  rulerText: "#9a9890",
  rulerTick: "rgba(230, 227, 220, 0.25)",
  hover: "rgba(230, 227, 220, 0.25)",
  divider: "#2c3038",
};

const CURSOR: Record<DragMode, string> = {
  "cue-in": "col-resize",
  "cue-out": "col-resize",
  "fade-in": "ew-resize",
  "fade-out": "ew-resize",
  intro: "col-resize",
  outro: "col-resize",
  move: "grab",
  scrub: "crosshair",
};

type DragMode =
  "cue-in" | "cue-out" | "fade-in" | "fade-out" | "intro" | "outro" | "move" | "scrub";

interface Drag {
  mode: DragMode;
  /** Seconds between the pointer-down time and cue in (region moves only). */
  grabOffset: number;
  pointerId: number;
}

interface WavePeaksResponse {
  mediaId: number;
  points: number;
  rate: number;
  duration: number;
  /** Interleaved int8 min/max pairs, `2 × points` values in -127…127. */
  peaks: number[];
}

export function CueWaveform({
  mediaId,
  /** File hash (or a stand-in): part of the query key so a replaced file refetches. */
  cacheKey,
  /** Tag duration, used until the peaks arrive (and if they fail). */
  fallbackDuration,
  cueIn,
  cueOut,
  fadeIn,
  fadeOut,
  introEnd,
  outroStart,
  /** False when the user may not manage media: draw, ignore interaction. */
  disabled = false,
  /** Cue and fade handles are locked (automatic cue points); intro/outro stay draggable. */
  cuesLocked = false,
  /**
   * The cue points the automatic detection produced. Drawn as dashed ghost
   * reference markers (with their time values) whenever they differ from the
   * current points — e.g. after switching to manual editing.
   */
  autoCue = null,
  /** Replaces the built-in instructions (e.g. why the editor is disabled). */
  hint,
  /** The preview <audio> the playhead follows and seeks target. */
  audioRef,
  onSeek,
  onChange,
}: {
  mediaId: number;
  cacheKey: string | null;
  fallbackDuration: number;
  cueIn: number | null;
  cueOut: number | null;
  fadeIn: number | null;
  fadeOut: number | null;
  introEnd: number | null;
  outroStart: number | null;
  disabled?: boolean;
  cuesLocked?: boolean;
  autoCue?: AutoCueSnapshot | null;
  hint?: string;
  audioRef: RefObject<HTMLAudioElement | null>;
  onSeek: (t: number) => void;
  onChange: (edit: CueEdit) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const barCanvasRef = useRef<HTMLCanvasElement>(null);
  // Drag state for the pan bar: pointer offset (seconds) from the view start.
  const barDragRef = useRef<{ offset: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState<WaveView | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const needsDraw = useRef(true);

  const wave = useQuery({
    queryKey: ["cue-waveform", mediaId, cacheKey, WAVE_POINTS],
    queryFn: () => get<WavePeaksResponse>(`/api/media/${mediaId}/waveform?points=${WAVE_POINTS}`),
    staleTime: Number.POSITIVE_INFINITY,
  });
  const peaks = wave.data?.peaks ?? null;
  const pointCount = wave.data?.points ?? 0;
  const duration =
    wave.data && wave.data.duration > 0 ? wave.data.duration : Math.max(0, fallbackDuration);

  const current = effectiveCues({ cueIn, cueOut, fadeIn, fadeOut, introEnd, outroStart }, duration);
  // Ghost reference for the automatic detection: only drawn when it disagrees
  // with the current points — in automatic mode the real handles already show
  // the detected values, so ghosting them would just add noise.
  const ghost = autoCue !== null && autoCueDiffers(autoCue, current) ? autoCue : null;
  const v: WaveView = view
    ? (() => {
        const span = Math.min(view.end - view.start, duration);
        const start = clamp(view.start, 0, Math.max(0, duration - span));
        return { start, end: start + span };
      })()
    : { start: 0, end: duration };
  const vRef = useRef(v);

  // Measure the wrapper; the canvas fills it.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      setWidth(Math.floor(entries[0]?.contentRect.width ?? 0));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep the draw closure and the view ref fresh; mark one repaint per render.
  const drawRef = useRef<(playheadT: number) => void>(() => {});
  useEffect(() => {
    drawRef.current = draw;
    vRef.current = v;
    needsDraw.current = true;
  });

  // Overview pan bar: mini waveform of the whole track plus a window for the
  // visible part. Repainted when the view, size or peaks change.
  useEffect(() => {
    const canvas = barCanvasRef.current;
    if (!canvas || width <= 0 || duration <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const bw = Math.round(width * dpr);
    const bh = Math.round(BAR_H * dpr);
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, BAR_H);
    if (peaks && pointCount > 0) {
      const px = pixelPeaks(peaks, pointCount, duration, { start: 0, end: duration }, width);
      const mid = BAR_H / 2;
      ctx.fillStyle = "#3c414c";
      for (let x = 0; x < width; x++) {
        const min = px[x * 2]!;
        const max = px[x * 2 + 1]!;
        const y0 = mid - (max / 127) * (BAR_H / 2 - 1);
        const y1 = mid - (min / 127) * (BAR_H / 2 - 1);
        ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
    }
    // Dim everything outside the visible window and frame the window itself.
    const x0 = (v.start / duration) * width;
    const x1 = (v.end / duration) * width;
    ctx.fillStyle = "rgba(10, 11, 13, 0.6)";
    ctx.fillRect(0, 0, x0, BAR_H);
    ctx.fillRect(x1, 0, width - x1, BAR_H);
    ctx.strokeStyle = COLORS.edge;
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, 0.5, Math.max(2, x1 - x0 - 1), BAR_H - 1);
  }, [peaks, pointCount, duration, width, v.start, v.end]);

  // Paint loop: repaint when something changed, or every frame while the playhead moves.
  useEffect(() => {
    let raf = 0;
    let lastT = Number.NaN;
    const loop = () => {
      const t = audioRef.current?.currentTime ?? 0;
      if (needsDraw.current || t !== lastT) {
        lastT = t;
        needsDraw.current = false;
        drawRef.current(t);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [audioRef]);

  // Wheel zoom around the cursor (non-passive so we can keep the page still).
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (width <= 0 || duration <= 0) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const anchor = xToTime(e.clientX - rect.left, vRef.current, width);
      setView(zoomView(vRef.current, anchor, Math.exp(e.deltaY * 0.0018), duration));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [width, duration]);

  const hitTest = (x: number): DragMode | null => {
    const xi = timeToX(current.cueIn, v, width);
    const xo = timeToX(current.cueOut, v, width);
    if (!cuesLocked) {
      if (Math.abs(x - xi) <= GRAB_PX) return "cue-in";
      if (Math.abs(x - xo) <= GRAB_PX) return "cue-out";
      if (current.fadeIn > FADE_MIN) {
        if (Math.abs(x - timeToX(current.cueIn + current.fadeIn, v, width)) <= GRAB_PX)
          return "fade-in";
      }
      if (current.fadeOut > FADE_MIN) {
        if (Math.abs(x - timeToX(current.cueOut - current.fadeOut, v, width)) <= GRAB_PX)
          return "fade-out";
      }
    }
    // Intro/outro markers stay draggable even when the cue points are locked.
    if (current.introEnd !== null && Math.abs(x - timeToX(current.introEnd, v, width)) <= GRAB_PX)
      return "intro";
    if (
      current.outroStart !== null &&
      Math.abs(x - timeToX(current.outroStart, v, width)) <= GRAB_PX
    )
      return "outro";
    if (!cuesLocked && x > xi && x < xo) return "move";
    return null;
  };

  const localX = (e: PointerEvent<HTMLCanvasElement>) =>
    e.clientX - e.currentTarget.getBoundingClientRect().left;

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (disabled || width <= 0 || duration <= 0) return;
    const x = localX(e);
    const t = clamp(xToTime(x, v, width), 0, duration);
    const mode = hitTest(x) ?? "scrub";
    if (mode === "scrub") onSeek(t);
    dragRef.current = {
      mode,
      grabOffset: mode === "move" ? t - current.cueIn : 0,
      pointerId: e.pointerId,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.style.cursor = mode === "move" ? "grabbing" : CURSOR[mode];
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (width <= 0 || duration <= 0) return;
    const x = localX(e);
    setHoverX(x);
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) {
      if (!disabled) e.currentTarget.style.cursor = hitTest(x) ? CURSOR[hitTest(x)!] : "default";
      return;
    }
    const t = clamp(xToTime(x, v, width), 0, duration);
    if (drag.mode === "scrub") {
      onSeek(t);
      return;
    }
    // Single-edge drags snap to the other markers when within a few pixels.
    const tol = Math.min((GRAB_PX / width) * (v.end - v.start), 2);
    const snapTo = (raw: number, exclude: number | null) =>
      roundCue(
        snapTime(
          raw,
          [current.cueIn, current.cueOut, current.introEnd, current.outroStart].filter(
            (c): c is number => c !== null && c !== exclude,
          ),
          tol,
        ),
      );
    let raw: CueEdit;
    switch (drag.mode) {
      case "cue-in":
        raw = { cue_in: snapTo(t, current.cueIn) };
        break;
      case "cue-out":
        raw = { cue_out: snapTo(t, current.cueOut) };
        break;
      case "fade-in":
        raw = { fade_in: roundCue(t - current.cueIn) };
        break;
      case "fade-out":
        raw = { fade_out: roundCue(current.cueOut - t) };
        break;
      case "intro":
        raw = { intro_end: snapTo(t, current.introEnd) };
        break;
      case "outro":
        raw = { outro_start: snapTo(t, current.outroStart) };
        break;
      case "move": {
        const len = current.cueOut - current.cueIn;
        const start = roundCue(t - drag.grabOffset);
        raw = { cue_in: start, cue_out: roundCue(start + len) };
        break;
      }
    }
    // Clamp here so the numeric fields never see invalid values.
    const next = applyEdit(current, raw, duration);
    onChange({
      cue_in: next.cueIn,
      cue_out: next.cueOut,
      fade_in: next.fadeIn,
      fade_out: next.fadeOut,
      intro_end: next.introEnd ?? undefined,
      outro_start: next.outroStart ?? undefined,
    });
  };

  const endDrag = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
      e.currentTarget.style.cursor = "default";
    }
  };

  // Pan-bar interactions: drag the window to move the view, click elsewhere to
  // centre the view on that spot.
  const barTimeAt = (clientX: number): number => {
    const el = barRef.current;
    if (!el || duration <= 0) return 0;
    const rect = el.getBoundingClientRect();
    return clamp(((clientX - rect.left) / rect.width) * duration, 0, duration);
  };

  const onBarDown = (e: PointerEvent<HTMLDivElement>) => {
    if (duration <= 0) return;
    const span = v.end - v.start;
    const t = barTimeAt(e.clientX);
    let start: number;
    if (t >= v.start && t <= v.end) {
      // Grabbed inside the window: keep the grab point under the pointer.
      start = v.start;
      barDragRef.current = { offset: t - v.start };
    } else {
      // Jump: centre the window on the clicked point, then keep dragging it.
      start = clamp(t - span / 2, 0, Math.max(0, duration - span));
      barDragRef.current = { offset: span / 2 };
    }
    setView({ start, end: start + span });
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onBarMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = barDragRef.current;
    if (!drag || duration <= 0) return;
    const span = v.end - v.start;
    const start = clamp(barTimeAt(e.clientX) - drag.offset, 0, Math.max(0, duration - span));
    setView({ start, end: start + span });
  };

  const onBarUp = (e: PointerEvent<HTMLDivElement>) => {
    if (barDragRef.current) {
      barDragRef.current = null;
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLCanvasElement>) => {
    if (disabled || cuesLocked || duration <= 0) return;
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = (e.shiftKey ? 1 : 0.1) * (e.key === "ArrowRight" ? 1 : -1);
    // Nudge whichever cue edge is closer to the playhead.
    const t = audioRef.current?.currentTime ?? current.cueIn;
    if (Math.abs(t - current.cueIn) <= Math.abs(t - current.cueOut)) {
      onChange({ cue_in: roundCue(current.cueIn + step) });
    } else {
      onChange({ cue_out: roundCue(current.cueOut + step) });
    }
  };

  const zoomBy = (factor: number) => {
    if (duration <= 0) return;
    setView(zoomView(v, (v.start + v.end) / 2, factor, duration));
  };

  const zoomedIn = view !== null;
  const atMinZoom = view !== null && v.end - v.start <= MIN_VIEW_SPAN + 1e-9;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-faint">
          {wave.isPending
            ? "Loading waveform…"
            : (hint ??
              (disabled
                ? "Read-only waveform."
                : "Drag the amber handles for cue in/out, the green I/O markers for intro/outro, the blue dots for fades, the region to move it. Click to place the playhead, scroll to zoom, drag the overview bar below to pan. Dashed ghost markers show where the automatic detection places the cues."))}
        </span>
        <div className="flex shrink-0 gap-1">
          <Button
            size="sm"
            tone="ghost"
            className="h-7 px-2"
            title="Zoom out"
            aria-label="Zoom out"
            disabled={!zoomedIn}
            onClick={() => zoomBy(1.6)}
          >
            <ZoomOut className="size-3.5" />
          </Button>
          <Button
            size="sm"
            tone="ghost"
            className="h-7 px-2"
            title="Zoom in"
            aria-label="Zoom in"
            disabled={atMinZoom}
            onClick={() => zoomBy(1 / 1.6)}
          >
            <ZoomIn className="size-3.5" />
          </Button>
          <Button
            size="sm"
            tone="ghost"
            className="h-7 px-2"
            title="Fit the whole track"
            aria-label="Fit the whole track"
            disabled={!zoomedIn}
            onClick={() => setView(null)}
          >
            <Maximize2 className="size-3.5" />
          </Button>
        </div>
      </div>
      <div
        ref={wrapRef}
        className={cx(
          "relative overflow-hidden rounded-md border border-line",
          disabled && "opacity-80",
        )}
      >
        <canvas
          ref={canvasRef}
          style={{ width: "100%", height: TOTAL_H, display: "block", touchAction: "none" }}
          tabIndex={disabled ? -1 : 0}
          aria-label="Waveform cue editor. Drag the handles to set cue points, the green I/O markers for intro and outro, and the blue dots for fades; dashed ghost markers show the automatic detection; arrow keys nudge the nearest cue by 0.1 seconds (Shift for 1 second)."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={() => setHoverX(null)}
          onKeyDown={onKeyDown}
        />
        {wave.isPending ? (
          <div className="absolute inset-0 flex items-center justify-center bg-panel/60">
            <Spinner label="Decoding waveform" />
          </div>
        ) : null}
        {wave.isError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-panel/80 text-sm text-muted">
            <span>Waveform unavailable</span>
            <Button size="sm" onClick={() => void wave.refetch()}>
              Retry
            </Button>
          </div>
        ) : null}
      </div>
      {view !== null && duration > 0 ? (
        <div
          ref={barRef}
          className="relative touch-none rounded border border-line bg-desk"
          style={{ height: BAR_H, cursor: "pointer" }}
          onPointerDown={onBarDown}
          onPointerMove={onBarMove}
          onPointerUp={onBarUp}
          onPointerCancel={onBarUp}
        >
          <canvas
            ref={barCanvasRef}
            aria-label="Waveform overview: drag the amber window to pan the zoomed view"
            style={{ width: "100%", height: BAR_H, display: "block" }}
          />
        </div>
      ) : null}
    </div>
  );

  /** Full repaint at the given playhead time. */
  function draw(playheadT: number) {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0 || duration <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    const pw = Math.round(width * dpr);
    const ph = Math.round(TOTAL_H * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, width, TOTAL_H);

    const c = current;
    const xi = timeToX(c.cueIn, v, width);
    const xo = timeToX(c.cueOut, v, width);
    const midY = RULER_H + WAVE_H / 2;
    const halfH = WAVE_H / 2 - 4;
    const selL = Math.max(0, Math.min(xi, xo));
    const selR = Math.min(width, Math.max(xi, xo));

    // Selection tint.
    if (selR > selL) {
      ctx.fillStyle = COLORS.selTint;
      ctx.fillRect(selL, RULER_H, selR - selL, WAVE_H);
    }

    // Ruler.
    const step = tickStep(v.end - v.start, width);
    ctx.font = "10px Barlow, sans-serif";
    ctx.textBaseline = "middle";
    const first = Math.ceil(v.start / step) * step;
    for (let t = first; t <= v.end + 1e-9; t += step) {
      const x = timeToX(t, v, width);
      if (x < -1 || x > width + 1) continue;
      ctx.strokeStyle = COLORS.rulerTick;
      ctx.beginPath();
      ctx.moveTo(x, RULER_H - 5);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      ctx.fillStyle = COLORS.rulerText;
      ctx.textAlign = "center";
      const label = step >= 1 ? mmss(Math.round(t)) : cueTimeLabel(t);
      ctx.fillText(label, clamp(x, 20, width - 20), RULER_H / 2 - 1);
    }
    ctx.fillStyle = COLORS.divider;
    ctx.fillRect(0, RULER_H, width, 1);

    // Waveform body: one min/max column per pixel.
    if (peaks && pointCount > 0) {
      const px = pixelPeaks(peaks, pointCount, duration, v, width);
      for (let x = 0; x < width; x++) {
        const min = px[x * 2]!;
        const max = px[x * 2 + 1]!;
        const y0 = midY - (max / 127) * halfH;
        const y1 = midY - (min / 127) * halfH;
        ctx.fillStyle = x >= selL && x < selR ? COLORS.waveSel : COLORS.wave;
        ctx.fillRect(x, y0, 1, Math.max(1, y1 - y0));
      }
      ctx.fillStyle = "rgba(230, 227, 220, 0.10)";
      ctx.fillRect(0, midY, width, 1);
    }

    // Fade envelope + grab dots.
    const yTop = midY - halfH;
    const yBot = midY + halfH;
    if (c.fadeIn > FADE_MIN || c.fadeOut > FADE_MIN) {
      const xfi = timeToX(c.cueIn + c.fadeIn, v, width);
      const xfo = timeToX(c.cueOut - c.fadeOut, v, width);
      ctx.strokeStyle = COLORS.fade;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(xi, c.fadeIn > FADE_MIN ? yBot : yTop);
      ctx.lineTo(xfi, yTop);
      ctx.lineTo(xfo, yTop);
      ctx.lineTo(xo, c.fadeOut > FADE_MIN ? yBot : yTop);
      ctx.stroke();
      ctx.lineWidth = 1;
      if (c.fadeIn > FADE_MIN) drawDot(ctx, xfi, yTop);
      if (c.fadeOut > FADE_MIN) drawDot(ctx, xfo, yTop);
    }

    // Detected (automatic) points as ghost reference: dashed lines with hollow
    // time flags on a third row under the real flags, plus hollow fade dots.
    if (ghost) {
      // Only the edges that actually moved get a ghost, so an unchanged point
      // never draws a duplicate on top of its real handle.
      const moved = (a: number, b: number) => Math.abs(a - b) > 0.05;
      if (moved(ghost.cueIn, c.cueIn))
        drawGhostEdge(ctx, timeToX(ghost.cueIn, v, width), cueTimeLabel(ghost.cueIn));
      if (moved(ghost.cueOut, c.cueOut))
        drawGhostEdge(ctx, timeToX(ghost.cueOut, v, width), cueTimeLabel(ghost.cueOut));
      if (ghost.fadeIn > FADE_MIN && moved(ghost.fadeIn, c.fadeIn))
        drawGhostDot(ctx, timeToX(ghost.cueIn + ghost.fadeIn, v, width), yTop);
      if (ghost.fadeOut > FADE_MIN && moved(ghost.fadeOut, c.fadeOut))
        drawGhostDot(ctx, timeToX(ghost.cueOut - ghost.fadeOut, v, width), yTop);
    }

    // Intro/outro markers: dashed line + letter flag at the bottom of the wave
    // (the cue flags and fade dots live at the top).
    if (c.introEnd !== null) drawMarker(ctx, timeToX(c.introEnd, v, width), "I");
    if (c.outroStart !== null) drawMarker(ctx, timeToX(c.outroStart, v, width), "O");

    // Cue edges + time flags.
    drawEdge(ctx, xi, cueTimeLabel(c.cueIn), "left");
    drawEdge(ctx, xo, cueTimeLabel(c.cueOut), "right");

    // Hover guide + time chip.
    if (hoverX !== null && dragRef.current === null) {
      ctx.fillStyle = COLORS.hover;
      ctx.fillRect(hoverX, RULER_H, 1, WAVE_H);
      const label = cueTimeLabel(clamp(xToTime(hoverX, v, width), 0, duration));
      ctx.font = "10px Barlow, sans-serif";
      const tw = ctx.measureText(label).width;
      const cw = tw + 10;
      const cx0 = clamp(hoverX - cw / 2, 2, width - cw - 2);
      // Lift the chip clear of an intro/outro flag when the two would collide.
      const nearMarker =
        (c.introEnd !== null && Math.abs(hoverX - timeToX(c.introEnd, v, width)) < 14) ||
        (c.outroStart !== null && Math.abs(hoverX - timeToX(c.outroStart, v, width)) < 14);
      const chipY = nearMarker ? TOTAL_H - 36 : TOTAL_H - 18;
      ctx.fillStyle = "rgba(10, 11, 13, 0.8)";
      ctx.beginPath();
      ctx.roundRect(cx0, chipY, cw, 15, 3);
      ctx.fill();
      ctx.fillStyle = "#e6e3dc";
      ctx.textAlign = "center";
      ctx.fillText(label, cx0 + cw / 2, chipY + 7.5);
    }

    // Playhead.
    const xh = timeToX(playheadT, v, width);
    if (xh >= -1 && xh <= width + 1) {
      ctx.fillStyle = COLORS.playhead;
      ctx.fillRect(xh - 0.75, RULER_H, 1.5, WAVE_H);
      ctx.beginPath();
      ctx.moveTo(xh - 4, RULER_H - 7);
      ctx.lineTo(xh + 4, RULER_H - 7);
      ctx.lineTo(xh, RULER_H - 1);
      ctx.closePath();
      ctx.fill();
    }

    function drawDot(g: CanvasRenderingContext2D, x: number, y: number) {
      if (x < -6 || x > width + 6) return;
      g.fillStyle = COLORS.fade;
      g.strokeStyle = COLORS.bg;
      g.beginPath();
      g.arc(x, y, 4.5, 0, Math.PI * 2);
      g.fill();
      g.stroke();
    }

    /** Hollow ghost edge for a detected (automatic) cue point: reference only. */
    function drawGhostEdge(g: CanvasRenderingContext2D, x: number, label: string) {
      if (x < -2 || x > width + 2) return;
      g.strokeStyle = "rgba(255, 176, 32, 0.45)";
      g.lineWidth = 1;
      g.setLineDash([3, 3]);
      g.beginPath();
      g.moveTo(x + 0.5, RULER_H);
      g.lineTo(x + 0.5, RULER_H + WAVE_H);
      g.stroke();
      g.font = "600 10px Barlow, sans-serif";
      const fw = g.measureText(label).width + 10;
      // Third flag row, under the real in/out flags (which sit at +3 and +19).
      const fx = clamp(x - fw / 2, 1, width - fw - 1);
      const fy = RULER_H + 35;
      g.fillStyle = "rgba(10, 11, 13, 0.8)";
      g.beginPath();
      g.roundRect(fx, fy, fw, 14, 3);
      g.fill();
      g.strokeStyle = "rgba(255, 176, 32, 0.55)";
      g.setLineDash([3, 3]);
      g.stroke();
      g.setLineDash([]);
      g.fillStyle = "rgba(255, 176, 32, 0.9)";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(label, fx + fw / 2, fy + 7.5);
    }

    /** Hollow ghost dot: where a detected fade edge sits (vs. the real fade). */
    function drawGhostDot(g: CanvasRenderingContext2D, x: number, y: number) {
      if (x < -6 || x > width + 6) return;
      g.strokeStyle = "rgba(122, 167, 255, 0.65)";
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(x, y, 4.5, 0, Math.PI * 2);
      g.stroke();
    }

    function drawMarker(g: CanvasRenderingContext2D, x: number, letter: string) {
      if (x < -2 || x > width + 2) return;
      g.strokeStyle = COLORS.marker;
      g.lineWidth = 1;
      g.setLineDash([4, 4]);
      g.beginPath();
      g.moveTo(x, RULER_H);
      g.lineTo(x, RULER_H + WAVE_H);
      g.stroke();
      g.setLineDash([]);
      g.font = "600 9px Barlow, sans-serif";
      const fw = 15;
      const fx = clamp(x - fw / 2, 1, width - fw - 1);
      const fy = RULER_H + WAVE_H - 16;
      g.fillStyle = COLORS.marker;
      g.beginPath();
      g.roundRect(fx, fy, fw, 13, 3);
      g.fill();
      g.fillStyle = COLORS.edgeText;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(letter, fx + fw / 2, fy + 7);
    }

    function drawEdge(
      g: CanvasRenderingContext2D,
      x: number,
      label: string,
      side: "left" | "right",
    ) {
      if (x < -2 || x > width + 2) return;
      g.fillStyle = COLORS.edge;
      g.fillRect(x - 1, RULER_H, 2, WAVE_H);
      g.font = "600 10px Barlow, sans-serif";
      const fw = g.measureText(label).width + 10;
      // Flags sit just inside the selection; stack the out-flag when they collide.
      let fx = side === "left" ? x + 3 : x - 3 - fw;
      let fy = RULER_H + 3;
      if (side === "right") {
        const inRight = xi + 3 + fw;
        if (fx < inRight) fy = RULER_H + 19;
      }
      fx = clamp(fx, 1, width - fw - 1);
      g.fillStyle = COLORS.edge;
      g.beginPath();
      g.roundRect(fx, fy, fw, 14, 3);
      g.fill();
      g.fillStyle = COLORS.edgeText;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(label, fx + fw / 2, fy + 7.5);
    }
  }
}
