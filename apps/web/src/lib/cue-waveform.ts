/**
 * Geometry and clamping for the visual cue editor — pure functions, unit-tested.
 * The canvas component (components/CueWaveform.tsx) renders from these.
 */

export interface CueSnapshot {
  cueIn: number | null;
  cueOut: number | null;
  fadeIn: number | null;
  fadeOut: number | null;
  /** File time where the intro ends; null = not marked. */
  introEnd: number | null;
  /** File time where the outro starts; null = not marked. */
  outroStart: number | null;
}

/** Edit payload from a drag; keys match the media PATCH body. */
export interface CueEdit {
  cue_in?: number;
  cue_out?: number;
  fade_in?: number;
  fade_out?: number;
  intro_end?: number;
  outro_start?: number;
}

/** Cue points with nulls filled in and the order enforced — safe to render and save. */
export interface ResolvedCues {
  cueIn: number;
  cueOut: number;
  fadeIn: number;
  fadeOut: number;
  /** Null when the intro is not marked; otherwise inside the selection. */
  introEnd: number | null;
  /** Null when the outro is not marked; otherwise inside the selection. */
  outroStart: number | null;
}

/** API limit for fades (mediaPatch: 0–30 s). */
export const FADE_MAX = 30;

/** The cue points the automatic detection produced (from `autocue_json`). */
export interface AutoCueSnapshot {
  cueIn: number;
  cueOut: number;
  fadeIn: number;
  fadeOut: number;
}

/**
 * True when the detected automatic points still differ from the current
 * (resolved, possibly hand-edited) ones — beyond rounding noise. The waveform
 * draws ghost reference markers only in that case; when they agree (the usual
 * state in automatic mode) the real handles already show the values.
 */
export function autoCueDiffers(auto: AutoCueSnapshot, cur: ResolvedCues): boolean {
  const diff = (a: number, b: number) => Math.abs(a - b) > 0.05;
  return (
    diff(auto.cueIn, cur.cueIn) ||
    diff(auto.cueOut, cur.cueOut) ||
    diff(auto.fadeIn, cur.fadeIn) ||
    diff(auto.fadeOut, cur.fadeOut)
  );
}

/** Shortest visible window when zoomed all the way in. */
export const MIN_VIEW_SPAN = 0.5;

/** Round a dragged value to centiseconds so the numeric fields stay tidy. */
export function roundCue(t: number): number {
  return Math.round(t * 100) / 100;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/** The value when it is a finite number, else the fallback (half-typed input gives NaN). */
function or(n: number | null, d: number): number {
  return n !== null && Number.isFinite(n) ? n : d;
}

/**
 * Fill in missing cue points and enforce a sane order: 0 ≤ cueIn ≤ cueOut ≤ duration
 * and 0 ≤ fades ≤ selection length (and ≤ FADE_MAX). A missing cueIn starts at 0 and a
 * missing cueOut ends at the track end — the meaning the playout gives them. Intro/outro
 * markers stay null when unmarked, otherwise they are clamped inside the selection.
 */
export function effectiveCues(v: CueSnapshot, duration: number): ResolvedCues {
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const cueIn = clamp(or(v.cueIn, 0), 0, dur);
  const cueOut = clamp(or(v.cueOut, dur), cueIn, dur);
  const len = cueOut - cueIn;
  const fadeIn = clamp(or(v.fadeIn, 0), 0, Math.min(FADE_MAX, len));
  const fadeOut = clamp(or(v.fadeOut, 0), 0, Math.min(FADE_MAX, len));
  const mark = (n: number | null): number | null =>
    n !== null && Number.isFinite(n) ? clamp(n, cueIn, cueOut) : null;
  return {
    cueIn,
    cueOut,
    fadeIn,
    fadeOut,
    introEnd: mark(v.introEnd),
    outroStart: mark(v.outroStart),
  };
}

/**
 * Apply a drag edit to the current snapshot. A cue_in + cue_out pair moves the whole
 * region (length preserved, markers carried along relative to it); single keys move one
 * edge. Everything is clamped, so the result is always renderable and valid to save.
 */
export function applyEdit(v: CueSnapshot, edit: CueEdit, duration: number): ResolvedCues {
  const cur = effectiveCues(v, duration);
  const dur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  let { cueIn, cueOut, fadeIn, fadeOut, introEnd, outroStart } = cur;
  if (edit.cue_in !== undefined && edit.cue_out !== undefined) {
    // Region move: keep the length and the markers' relative position, clamp inside.
    const len = clamp(edit.cue_out - edit.cue_in, 0, dur);
    const start = clamp(edit.cue_in, 0, Math.max(0, dur - len));
    const shift = start - cueIn;
    cueIn = start;
    cueOut = start + len;
    if (introEnd !== null) introEnd = clamp(introEnd + shift, cueIn, cueOut);
    if (outroStart !== null) outroStart = clamp(outroStart + shift, cueIn, cueOut);
  } else {
    if (edit.cue_in !== undefined) cueIn = clamp(edit.cue_in, 0, cueOut);
    if (edit.cue_out !== undefined) cueOut = clamp(edit.cue_out, cueIn, dur);
    if (introEnd !== null) introEnd = clamp(introEnd, cueIn, cueOut);
    if (outroStart !== null) outroStart = clamp(outroStart, cueIn, cueOut);
  }
  const len = cueOut - cueIn;
  if (edit.fade_in !== undefined) fadeIn = clamp(edit.fade_in, 0, Math.min(FADE_MAX, len));
  if (edit.fade_out !== undefined) fadeOut = clamp(edit.fade_out, 0, Math.min(FADE_MAX, len));
  if (edit.intro_end !== undefined) introEnd = clamp(edit.intro_end, cueIn, cueOut);
  if (edit.outro_start !== undefined) outroStart = clamp(edit.outro_start, cueIn, cueOut);
  return { cueIn, cueOut, fadeIn, fadeOut, introEnd, outroStart };
}

/**
 * Snap `t` to the nearest candidate within `tol` seconds — keeps a dragged handle from
 * landing near (but not on) a marker. Returns `t` unchanged when nothing is close.
 */
export function snapTime(t: number, candidates: number[], tol: number): number {
  let best = t;
  let bestD = tol;
  for (const c of candidates) {
    if (!Number.isFinite(c)) continue;
    const d = Math.abs(c - t);
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best;
}

/**
 * The playback gain (0–1) for the audible fade envelope at file time `t`: silent
 * outside the selection, a linear ramp up over `fadeIn` from the cue in point and
 * a linear ramp down to silence over `fadeOut` ending at the cue out point. Where
 * the two ramps would overlap the fade in wins. NaN (half-typed input) reads as
 * full volume; an empty selection is silent throughout.
 */
export function cueGainAt(
  t: number,
  cueIn: number,
  cueOut: number,
  fadeIn: number,
  fadeOut: number,
): number {
  const fi = Number.isFinite(fadeIn) ? Math.max(0, fadeIn) : 0;
  const fo = Number.isFinite(fadeOut) ? Math.max(0, fadeOut) : 0;
  // NaN cue bounds (half-typed input) read as an unbounded selection.
  const lo = Number.isFinite(cueIn) ? cueIn : -Infinity;
  const hi = Number.isFinite(cueOut) ? cueOut : Infinity;
  if (hi <= lo) return 0;
  if (t < lo || t >= hi) return 0;
  const up = t - lo;
  if (fi > 0 && up < fi) return up / fi;
  const down = hi - t;
  if (fo > 0 && down < fo) return down / fo;
  return 1;
}

/** Visible time window in seconds. */
export interface WaveView {
  start: number;
  end: number;
}

export function timeToX(t: number, view: WaveView, width: number): number {
  const span = view.end - view.start;
  return span <= 0 || width <= 0 ? 0 : ((t - view.start) / span) * width;
}

export function xToTime(x: number, view: WaveView, width: number): number {
  const span = view.end - view.start;
  return span <= 0 || width <= 0 ? view.start : view.start + (x / width) * span;
}

/**
 * Zoom around `anchor` (seconds) by `factor` (> 1 zooms out). Returns the new view,
 * or null when the window covers the whole track again (= fit).
 */
export function zoomView(
  view: WaveView,
  anchor: number,
  factor: number,
  duration: number,
): WaveView | null {
  const span = view.end - view.start;
  const next = clamp(span * factor, Math.min(MIN_VIEW_SPAN, duration), duration);
  if (next >= duration - 1e-6) return null;
  const frac = span <= 0 ? 0 : (anchor - view.start) / span;
  const start = clamp(anchor - frac * next, 0, Math.max(0, duration - next));
  return { start, end: start + next };
}

const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];

/** Tick spacing in seconds so ruler labels land roughly every `minPx` pixels. */
export function tickStep(span: number, width: number, minPx = 72): number {
  const pxPerSec = span > 0 && width > 0 ? width / span : Number.POSITIVE_INFINITY;
  for (const s of TICK_STEPS) if (s * pxPerSec >= minPx) return s;
  return TICK_STEPS[TICK_STEPS.length - 1]!;
}

/** m:ss.t labels for the cue flags (same shape as the studio timers). */
export function cueTimeLabel(t: number): string {
  if (!Number.isFinite(t)) return "–:––.–";
  const s = Math.max(0, t);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return `${m}:${rest.toFixed(1).padStart(4, "0")}`;
}

/**
 * Reduce the interleaved int8 peaks to one min/max pair per pixel column over the
 * visible window — this is what keeps zoomed-in views crisp instead of blocky.
 * Returns `2 × width` values in -127…127.
 */
export function pixelPeaks(
  peaks: number[],
  pointCount: number,
  duration: number,
  view: WaveView,
  width: number,
): Float32Array {
  const out = new Float32Array(Math.max(0, width) * 2);
  if (width <= 0 || pointCount <= 0 || duration <= 0) return out;
  const span = view.end - view.start;
  if (span <= 0) return out;
  for (let i = 0; i < width; i++) {
    const t0 = view.start + (span * i) / width;
    const t1 = view.start + (span * (i + 1)) / width;
    const i0 = clamp(Math.floor((t0 / duration) * pointCount), 0, pointCount - 1);
    const i1 = clamp(Math.ceil((t1 / duration) * pointCount), i0 + 1, pointCount);
    // True min/max (a negative-only envelope must not clamp up to 0); i1 > i0 always.
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let p = i0; p < i1; p++) {
      const lo = peaks[p * 2] ?? 0;
      const hi = peaks[p * 2 + 1] ?? 0;
      if (lo < min) min = lo;
      if (hi > max) max = hi;
    }
    out[i * 2] = min;
    out[i * 2 + 1] = max;
  }
  return out;
}
