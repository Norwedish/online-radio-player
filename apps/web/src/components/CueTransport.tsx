/**
 * Transport bar for the cue editor, shown under the waveform: play/pause, stop,
 * loop over the selection, a time readout and volume. It drives the editor's
 * hidden <audio> element (the waveform playhead follows the same element).
 *
 * With "Respect cue" on (the default) play starts at the cue in point and stops
 * at the cue out point — the loop button repeats the selection, so fades can be
 * dialled in by ear. Off, the whole file plays freely.
 *
 * Keyboard: K (or Space) plays/pauses, L shuttles forward and J rewinds — press
 * the same key repeatedly to step the speed up (1×→2×→4×→8×). Browsers cannot
 * play audio backwards, so J is a silent scrub rewind; L raises playbackRate.
 *
 * On the first play the element's sound moves into a Web Audio graph (ElementMeter)
 * that applies the audible cue fade envelope and feeds the level meter. Browsers
 * where that is unreliable (WebKit) keep plain element playback without fades.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { Pause, Play, Repeat, Square, Volume2 } from "lucide-react";
import { ElementMeter, isWebKitMedia, useElementMeter } from "../lib/audio-meter";
import { mmss } from "../lib/format";
import { Button, Toggle } from "./ui";
import { VuBar } from "./meters";

/** Shuttle speeds for repeated J/L presses (editors step 1×→2×→4×→8×). */
const SHUTTLE_SPEEDS = [1, 2, 4, 8];

export function CueTransport({
  audioRef,
  cueIn,
  cueOut,
  fadeIn,
  fadeOut,
}: {
  /** The editor's preview element; play/pause/volume act on it. */
  audioRef: RefObject<HTMLAudioElement | null>;
  /** File time where the selection starts; null = start of the file. */
  cueIn: number | null;
  /** File time where the selection ends; null = end of the file. */
  cueOut: number | null;
  /** Seconds of fade-in from the cue in point; null = none. */
  fadeIn: number | null;
  /** Seconds of fade-out ending at the cue out point; null = none. */
  fadeOut: number | null;
}) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [loop, setLoop] = useState(false);
  const [respectCues, setRespectCues] = useState(true);
  // J/K/L shuttle: direction and speed step (repeated presses step up, wrap around).
  const [shuttle, setShuttle] = useState<{ dir: -1 | 1; step: number } | null>(null);
  const shuttleRef = useRef(shuttle);
  shuttleRef.current = shuttle;
  // Refs so the animation loop and the key handler always see the current settings.
  const live = useRef({ cueIn, cueOut, fadeIn, fadeOut, loop, respectCues });
  live.current = { cueIn, cueOut, fadeIn, fadeOut, loop, respectCues };

  // Web Audio level meter + fade envelope, created lazily on the first play
  // (it then carries the sound; see lib/audio-meter).
  const meterRef = useRef<ElementMeter | null>(null);
  const [metered, setMetered] = useState(false);
  const getMeter = useCallback(() => meterRef.current, []);
  const levels = useElementMeter(getMeter, playing && metered);
  /** Takes the element's sound over; null when Web Audio must not be used here. */
  const ensureMeter = (a: HTMLAudioElement): ElementMeter | null => {
    if (meterRef.current) return meterRef.current;
    if (isWebKitMedia()) return null;
    try {
      const meter = new ElementMeter(a);
      meter.setVolume(volumeRef.current);
      meterRef.current = meter;
      setMetered(true);
      return meter;
    } catch {
      return null;
    }
  };
  // The element's volume lives in the meter once it carries the sound.
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  // Leaving the editor: release the audio context together with the element.
  useEffect(
    () => () => {
      meterRef.current?.close();
      meterRef.current = null;
    },
    [],
  );

  /** A half-typed or invalid form value must not steer playback. */
  const clean = (v: number | null): number | null => (v !== null && Number.isFinite(v) ? v : null);

  // Poll the element: keeps the readout fresh, the button icon honest, stops (or
  // loops) at the cue out point, and drives the audible fade envelope while playing.
  useEffect(() => {
    let raf = 0;
    let lastTime = -1;
    const tick = () => {
      const a = audioRef.current;
      if (a) {
        setDuration(Number.isFinite(a.duration) ? a.duration : 0);
        setPlaying(!a.paused);
        const t = Math.round(a.currentTime * 10) / 10;
        if (t !== lastTime) {
          setTime(t);
          lastTime = t;
        }
        const {
          cueIn: ci,
          cueOut: co,
          fadeIn: fi,
          fadeOut: fo,
          loop: lp,
          respectCues: rc,
        } = live.current;
        if (!a.paused && rc) {
          const out = clean(co);
          if (out !== null && a.currentTime >= out) {
            if (lp) a.currentTime = clean(ci) ?? 0;
            else {
              a.pause();
              // A running shuttle ends here too, so the next press starts fresh.
              if (shuttleRef.current) {
                shuttleRef.current = null;
                setShuttle(null);
                a.playbackRate = 1;
              }
            }
          }
        }
        const meter = meterRef.current;
        if (meter && !a.paused) {
          if (rc) {
            const start = clean(ci) ?? 0;
            const end = clean(co) ?? (Number.isFinite(a.duration) ? a.duration : 0);
            meter.setEnvelope(a.currentTime, start, end, clean(fi) ?? 0, clean(fo) ?? 0);
          } else {
            // Free playback: no envelope, full gain everywhere.
            meter.setEnvelope(a.currentTime, -Infinity, Infinity, 0, 0);
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [audioRef]);

  const togglePlay = useCallback(() => {
    const a = audioRef.current;
    if (!a) return;
    if (!a.paused) {
      a.pause();
      return;
    }
    const { cueIn: ci, cueOut: co, respectCues: rc } = live.current;
    const start = clean(ci);
    const end = clean(co);
    if (rc && start !== null && (a.currentTime < start || (end !== null && a.currentTime >= end)))
      a.currentTime = start;
    else if (!rc && a.currentTime >= a.duration) a.currentTime = 0;
    // Inside the click: the meter's audio context may only start on a user gesture.
    ensureMeter(a)?.resume();
    void a.play();
  }, [audioRef]);

  const stop = () => {
    const a = audioRef.current;
    if (!a) return;
    a.pause();
    a.currentTime = clean(live.current.cueIn) ?? 0;
    setShuttle(null);
  };

  /**
   * J/L shuttle, editor style: the first press plays at 1×, every further press
   * of the same direction steps the speed up (1→2→4→8) and wraps around. K stops.
   * Audio cannot play backwards, so the reverse direction scrubs the playhead
   * back silently instead (the waveform playhead still follows along).
   */
  const pressShuttle = (dir: -1 | 1) => {
    const a = audioRef.current;
    if (!a) return;
    const cur = shuttleRef.current;
    const step = cur && cur.dir === dir ? (cur.step + 1) % SHUTTLE_SPEEDS.length : 0;
    const speed = SHUTTLE_SPEEDS[step]!;
    setShuttle({ dir, step });
    if (dir === 1) {
      a.playbackRate = speed;
      ensureMeter(a)?.resume();
      void a.play();
    } else {
      // Reverse: pause and let the rewind loop below drive the position.
      a.pause();
      a.playbackRate = 1;
    }
  };

  // Rewind loop for the reverse shuttle: steps the position back `speed`×
  // real-time; stops at the start of the file.
  useEffect(() => {
    if (!shuttle || shuttle.dir !== -1) return;
    const a = audioRef.current;
    if (!a) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const speed = SHUTTLE_SPEEDS[shuttle.step]!;
      const next = a.currentTime - speed * dt;
      if (next <= 0) {
        a.currentTime = 0;
        setShuttle(null);
        return;
      }
      a.currentTime = next;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [shuttle, audioRef]);

  /** K: stop the shuttle (and playback); a bare press also pauses playback. */
  const pressStopKey = () => {
    const a = audioRef.current;
    if (!a) return;
    if (shuttleRef.current) {
      setShuttle(null);
      a.playbackRate = 1;
    }
    a.pause();
  };

  // Space/K/L/J while the editor is open. Typing contexts keep their keys; the
  // transport keys otherwise work everywhere (waveform canvas, buttons), because
  // only Space would double as "activate the focused button".
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (e.code === "Space") {
        if (t && t.tagName === "BUTTON") return;
        e.preventDefault();
        togglePlay();
        return;
      }
      if (e.code === "KeyK") {
        e.preventDefault();
        pressStopKey();
      } else if (e.code === "KeyJ") {
        e.preventDefault();
        pressShuttle(-1);
      } else if (e.code === "KeyL") {
        e.preventDefault();
        pressShuttle(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay]);

  useEffect(() => {
    const m = meterRef.current;
    if (m) m.setVolume(volume);
    else {
      const a = audioRef.current;
      if (a) a.volume = volume;
    }
  }, [volume, audioRef]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          onClick={togglePlay}
          aria-label={playing ? "Pause preview" : "Play preview"}
        >
          {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
        </Button>
        <Button
          size="sm"
          tone="ghost"
          onClick={stop}
          aria-label="Stop and rewind to cue in"
          title="Stop and rewind to cue in"
        >
          <Square className="size-3.5" fill="currentColor" />
        </Button>
        <Button
          size="sm"
          tone={loop ? "primary" : "ghost"}
          onClick={() => setLoop(!loop)}
          aria-pressed={loop}
          aria-label="Loop the cue selection"
          title={loop ? "Looping the selection" : "Repeat the cue selection"}
        >
          <Repeat className="size-4" />
        </Button>
        <span className="min-w-24 font-display text-sm tnum text-muted">
          {mmss(time)} / {mmss(duration)}
        </span>
        {shuttle ? (
          <span
            className="rounded border border-line px-1.5 py-0.5 font-display text-xs tnum text-tally"
            title={shuttle.dir === 1 ? "Shuttle forward (L)" : "Rewind (J)"}
          >
            {shuttle.dir === 1 ? "▶".repeat(shuttle.step + 1) : "◀".repeat(shuttle.step + 1)}{" "}
            {SHUTTLE_SPEEDS[shuttle.step]}×
          </span>
        ) : null}
      </div>
      <div className="ml-auto flex flex-wrap items-center gap-3">
        <Toggle
          checked={respectCues}
          onChange={setRespectCues}
          label="Respect cue"
          info="Play from cue in and stop at cue out. Turn off to play the whole file."
        />
        <Volume2 className="size-4 text-muted" aria-hidden />
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setVolume(Number(e.target.value))}
          aria-label="Preview volume"
          className="w-24 accent-info"
        />
      </div>
      {metered ? (
        <VuBar
          label="Preview level"
          peak={Math.max(levels[0].peak, levels[1].peak)}
          ch={levels}
          className="w-full"
        />
      ) : null}
    </div>
  );
}
