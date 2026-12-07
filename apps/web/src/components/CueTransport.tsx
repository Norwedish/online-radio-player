/**
 * Transport bar for the cue editor, shown under the waveform: play/pause, stop,
 * loop over the selection, a time readout and volume. It drives the editor's
 * hidden <audio> element (the waveform playhead follows the same element).
 *
 * With "Respect cue" on (the default) play starts at the cue in point and stops
 * at the cue out point — the loop button repeats the selection, so fades can be
 * dialled in by ear. Off, the whole file plays freely.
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
            else a.pause();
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
  };

  // Space toggles playback while the editor is open — unless focus sits on a
  // control that uses space itself (buttons, fields, the waveform canvas is fine).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat) return;
      const t = e.target as HTMLElement | null;
      if (
        t &&
        (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT", "BUTTON"].includes(t.tagName))
      )
        return;
      e.preventDefault();
      togglePlay();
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
