import { describe, expect, it } from "vitest";
import {
  applyEdit,
  autoCueDiffers,
  cueGainAt,
  cueTimeLabel,
  effectiveCues,
  pixelPeaks,
  roundCue,
  snapTime,
  tickStep,
  timeToX,
  xToTime,
  zoomView,
} from "./cue-waveform";

const snap = { cueIn: 10, cueOut: 50, fadeIn: 2, fadeOut: 4, introEnd: null, outroStart: null };

describe("effectiveCues", () => {
  it("fills missing points the way the playout reads them", () => {
    expect(
      effectiveCues(
        {
          cueIn: null,
          cueOut: null,
          fadeIn: null,
          fadeOut: null,
          introEnd: null,
          outroStart: null,
        },
        120,
      ),
    ).toEqual({
      cueIn: 0,
      cueOut: 120,
      fadeIn: 0,
      fadeOut: 0,
      introEnd: null,
      outroStart: null,
    });
  });

  it("clamps out-of-order and out-of-range values", () => {
    expect(
      effectiveCues(
        { cueIn: -5, cueOut: 999, fadeIn: 99, fadeOut: -1, introEnd: null, outroStart: null },
        120,
      ),
    ).toEqual({
      cueIn: 0,
      cueOut: 120,
      fadeIn: 30,
      fadeOut: 0,
      introEnd: null,
      outroStart: null,
    });
    // Fades can never exceed the selection length.
    expect(
      effectiveCues(
        { cueIn: 58, cueOut: 60, fadeIn: 10, fadeOut: 10, introEnd: null, outroStart: null },
        120,
      ),
    ).toEqual({
      cueIn: 58,
      cueOut: 60,
      fadeIn: 2,
      fadeOut: 2,
      introEnd: null,
      outroStart: null,
    });
  });

  it("handles a zero or invalid duration", () => {
    expect(effectiveCues(snap, 0)).toEqual({
      cueIn: 0,
      cueOut: 0,
      fadeIn: 0,
      fadeOut: 0,
      introEnd: null,
      outroStart: null,
    });
  });

  it("ignores NaN from half-typed input", () => {
    expect(
      effectiveCues(
        {
          cueIn: Number.NaN,
          cueOut: null,
          fadeIn: null,
          fadeOut: 3,
          introEnd: null,
          outroStart: null,
        },
        120,
      ),
    ).toEqual({ cueIn: 0, cueOut: 120, fadeIn: 0, fadeOut: 3, introEnd: null, outroStart: null });
  });
});

describe("autoCueDiffers", () => {
  const cur = effectiveCues(snap, 120);

  it("is false when the detected points equal the current ones", () => {
    expect(autoCueDiffers({ cueIn: 10, cueOut: 50, fadeIn: 2, fadeOut: 4 }, cur)).toBe(false);
  });

  it("ignores rounding noise below five centiseconds", () => {
    expect(autoCueDiffers({ cueIn: 10.03, cueOut: 50.02, fadeIn: 2, fadeOut: 4 }, cur)).toBe(false);
  });

  it("is true when any single value moved (e.g. after a manual edit)", () => {
    expect(autoCueDiffers({ cueIn: 12, cueOut: 50, fadeIn: 2, fadeOut: 4 }, cur)).toBe(true);
    expect(autoCueDiffers({ cueIn: 10, cueOut: 50, fadeIn: 2, fadeOut: 6 }, cur)).toBe(true);
  });
});

describe("intro and outro markers", () => {
  it("stay null when not marked", () => {
    expect(effectiveCues(snap, 120)).toMatchObject({ introEnd: null, outroStart: null });
  });

  it("clamp into the selection", () => {
    // An intro before cue in / an outro after cue out are pulled inside.
    expect(
      effectiveCues(
        { cueIn: 10, cueOut: 50, fadeIn: 0, fadeOut: 0, introEnd: 5, outroStart: 90 },
        120,
      ),
    ).toMatchObject({ introEnd: 10, outroStart: 50 });
  });

  it("treat NaN (half-typed input) as unmarked", () => {
    expect(
      effectiveCues(
        {
          cueIn: 10,
          cueOut: 50,
          fadeIn: 0,
          fadeOut: 0,
          introEnd: Number.NaN,
          outroStart: Number.NaN,
        },
        120,
      ),
    ).toMatchObject({ introEnd: null, outroStart: null });
  });

  it("dragging a marker clamps it inside the selection", () => {
    expect(applyEdit(snap, { intro_end: 5 }, 120)).toMatchObject({ introEnd: 10 });
    expect(applyEdit(snap, { outro_start: 99 }, 120)).toMatchObject({ outroStart: 50 });
  });

  it("moving a cue edge past a marker drags the marker along", () => {
    const marked = { ...snap, introEnd: 15, outroStart: 45 };
    // Cue in pushed past intro end: the marker sticks to the new edge.
    expect(applyEdit(marked, { cue_in: 20 }, 120)).toMatchObject({ cueIn: 20, introEnd: 20 });
  });

  it("a region move carries the markers with it, relative to the region", () => {
    const marked = { ...snap, introEnd: 15, outroStart: 45 };
    // Region 10–50 (length 40) moves to 30–70: the markers shift by +20.
    expect(applyEdit(marked, { cue_in: 30, cue_out: 70 }, 120)).toMatchObject({
      cueIn: 30,
      cueOut: 70,
      introEnd: 35,
      outroStart: 65,
    });
    // A marker that would fall outside the new region clamps to its edge.
    const far = { ...snap, introEnd: 45, outroStart: 48 };
    expect(applyEdit(far, { cue_in: 20, cue_out: 25 }, 120)).toMatchObject({
      cueIn: 20,
      cueOut: 25,
      introEnd: 25,
      outroStart: 25,
    });
  });
});

describe("snapTime", () => {
  it("snaps to the nearest candidate inside the tolerance", () => {
    expect(snapTime(10.2, [10, 20], 0.5)).toBe(10);
    expect(snapTime(19.6, [10, 20], 0.5)).toBe(20);
  });

  it("leaves the time alone when nothing is close", () => {
    expect(snapTime(15, [10, 20], 0.5)).toBe(15);
  });
});

describe("cueGainAt", () => {
  // Selection 10–50 with a 2 s fade in and a 4 s fade out.
  const g = (t: number, fi = 2, fo = 4) => cueGainAt(t, 10, 50, fi, fo);

  it("is silent before cue in and after cue out", () => {
    expect(g(5)).toBe(0);
    expect(g(9.999)).toBe(0);
    expect(g(50)).toBe(0);
    expect(g(60)).toBe(0);
  });

  it("ramps linearly up over the fade in", () => {
    expect(g(10)).toBe(0);
    expect(g(11)).toBeCloseTo(0.5);
    expect(g(12)).toBe(1);
  });

  it("ramps linearly down over the fade out", () => {
    expect(g(46)).toBe(1);
    expect(g(48)).toBeCloseTo(0.5);
    expect(g(49)).toBeCloseTo(0.25);
  });

  it("is full volume between the fades", () => {
    expect(g(12)).toBe(1);
    expect(g(30)).toBe(1);
    expect(g(46)).toBe(1);
  });

  it("has no ramp when the fades are zero", () => {
    expect(g(10, 0, 0)).toBe(1); // no fade in: full from the cue in point
    expect(g(10.001, 0, 0)).toBe(1);
    expect(g(49.999, 0, 0)).toBe(1);
    expect(g(50, 0, 0)).toBe(0);
  });

  it("prefers the fade in where the ramps would overlap", () => {
    // A 40 s fade in over a 40 s selection: the fade in wins until it ends.
    expect(cueGainAt(30, 10, 50, 40, 40)).toBeCloseTo(0.5);
  });

  it("handles a degenerate selection", () => {
    expect(cueGainAt(20, 20, 20, 2, 2)).toBe(0);
    expect(cueGainAt(10, 20, 5, 2, 2)).toBe(0); // empty selection: silent
  });

  it("treats NaN (half-typed input) as full volume inside the selection", () => {
    expect(cueGainAt(30, 10, 50, Number.NaN, Number.NaN)).toBe(1);
    expect(cueGainAt(30, Number.NaN, Number.NaN, 2, 2)).toBe(1);
  });
});

describe("applyEdit", () => {
  it("moves a single edge without breaking the order", () => {
    expect(applyEdit(snap, { cue_in: 20 }, 120)).toMatchObject({ cueIn: 20, cueOut: 50 });
    // Dragging cue in past cue out stops at cue out.
    expect(applyEdit(snap, { cue_in: 80 }, 120)).toMatchObject({ cueIn: 50, cueOut: 50 });
    expect(applyEdit(snap, { cue_out: 5 }, 120)).toMatchObject({ cueIn: 10, cueOut: 10 });
  });

  it("moves the whole region when both edges are given, keeping its length", () => {
    const next = applyEdit(snap, { cue_in: 30, cue_out: 70 }, 120);
    expect(next).toMatchObject({ cueIn: 30, cueOut: 70 });
    // Clamped at the track end: a 40 s region cannot start past 80 s.
    expect(applyEdit(snap, { cue_in: 100, cue_out: 140 }, 120)).toMatchObject({
      cueIn: 80,
      cueOut: 120,
    });
  });

  it("clamps fades to the (possibly new) selection length", () => {
    expect(applyEdit(snap, { cue_in: 48, fade_in: 10 }, 120)).toMatchObject({
      cueIn: 48,
      cueOut: 50,
      fadeIn: 2,
    });
    expect(applyEdit(snap, { fade_out: 99 }, 120)).toMatchObject({ fadeOut: 30 });
  });
});

describe("view mapping", () => {
  const view = { start: 10, end: 70 };

  it("round-trips time ↔ x", () => {
    for (const t of [10, 25, 39.75, 70]) {
      expect(xToTime(timeToX(t, view, 800), view, 800)).toBeCloseTo(t, 9);
    }
    expect(timeToX(40, view, 800)).toBeCloseTo(400, 9);
  });

  it("zooms around the anchor and fits back to null", () => {
    const full = { start: 0, end: 120 };
    const zoomed = zoomView(full, 60, 0.5, 120)!;
    expect(zoomed.end - zoomed.start).toBeCloseTo(60, 9);
    // The anchor keeps its relative position: it was at 50 % of the full view.
    expect((60 - zoomed.start) / (zoomed.end - zoomed.start)).toBeCloseTo(0.5, 9);
    // Zooming out past the whole track fits again.
    expect(zoomView(zoomed, 30, 100, 120)).toBeNull();
    // Never zooms past the minimum span, and never leaves the track.
    expect(zoomView(full, 0, 1e-9, 120)!.end - zoomView(full, 0, 1e-9, 120)!.start).toBeCloseTo(
      0.5,
      9,
    );
    const edge = zoomView(full, 119, 0.01, 120)!;
    expect(edge.end).toBeLessThanOrEqual(120);
    expect(edge.start).toBeGreaterThanOrEqual(0);
  });
});

describe("ruler and labels", () => {
  it("picks a tick step that keeps labels readable", () => {
    expect(tickStep(210, 980)).toBeGreaterThanOrEqual(10);
    expect(tickStep(2, 980)).toBeLessThanOrEqual(0.2);
    // A very wide window still gets a sane step.
    expect(tickStep(86_400, 980)).toBeGreaterThan(60);
  });

  it("formats cue times like the studio timers", () => {
    expect(cueTimeLabel(0)).toBe("0:00.0");
    // Halfway tenths round up, exactly like the studio's tenths().
    expect(cueTimeLabel(65.25)).toBe("1:05.3");
    expect(cueTimeLabel(5.25)).toBe("0:05.3");
    expect(cueTimeLabel(Number.NaN)).toBe("–:––.–");
  });

  it("rounds drags to centiseconds", () => {
    expect(roundCue(12.3456)).toBe(12.35);
    expect(roundCue(0.004)).toBe(0);
  });
});

describe("pixelPeaks", () => {
  // 4 points over 4 s: one loud, one silent, one loud-negative, one mid.
  const peaks = [-100, 100, 0, 0, -127, -20, -50, 50];

  it("produces one min/max pair per pixel over the full view", () => {
    const out = pixelPeaks(peaks, 4, 4, { start: 0, end: 4 }, 4);
    expect(out).toHaveLength(8);
    expect(Array.from(out)).toEqual([-100, 100, 0, 0, -127, -20, -50, 50]);
  });

  it("aggregates several peaks into one pixel when zoomed out", () => {
    const out = pixelPeaks(peaks, 4, 4, { start: 0, end: 4 }, 2);
    // Pixel 0 covers points 0+1 → min -100, max 100; pixel 1 covers 2+3 → min -127, max 50.
    expect(Array.from(out)).toEqual([-100, 100, -127, 50]);
  });

  it("zooms into a sub-range without leaking neighbours", () => {
    const out = pixelPeaks(peaks, 4, 4, { start: 2, end: 3 }, 2);
    // Only the -127..-20 point falls inside; the 50/-50 point starts at 3 s.
    expect(out[0]).toBe(-127);
    expect(out[1]).toBe(-20);
    expect(out[2]).toBe(-127);
    expect(out[3]).toBe(-20);
  });

  it("is safe for degenerate inputs", () => {
    expect(pixelPeaks([], 0, 0, { start: 0, end: 4 }, 10)).toHaveLength(20);
    expect(pixelPeaks(peaks, 4, 4, { start: 1, end: 1 }, 10)).toHaveLength(20);
    expect(pixelPeaks(peaks, 4, 4, { start: 0, end: 4 }, 0)).toHaveLength(0);
  });
});
