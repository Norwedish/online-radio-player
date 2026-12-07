/**
 * Stereo level meter for an <audio> element (pre-listen, stream player), measured
 * in the browser with Web Audio: element → channel splitter → one analyser per side.
 *
 * Attaching takes the element's sound over: from then on it plays through this
 * AudioContext (that is how the browser lets you measure it). Consequences the
 * callers handle:
 * - Only same-origin audio can be measured; anything else would play silent.
 * - An output device chosen for the element no longer applies; use setSink(), which
 *   needs AudioContext.setSinkId (Chrome/Edge).
 * - The context starts suspended until a user gesture: call resume() on play.
 * - Volume and mute move into the audio path after the measuring point (setVolume):
 *   the meter shows the signal level, also with the sound turned down.
 */
import { useEffect, useState } from "react";
import { cueGainAt } from "./cue-waveform";
import type { StereoLevels } from "./types";

export const SILENT: StereoLevels = [
  { peak: -120, rms: -120 },
  { peak: -120, rms: -120 },
];

type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> };

/** True when the browser can send Web Audio to a chosen output device. */
export const contextCanPickOutput =
  typeof AudioContext !== "undefined" &&
  typeof (AudioContext.prototype as SinkContext).setSinkId === "function";

/**
 * Safari, or any browser on iPhone/iPad (all use Safari's engine). Media-element audio
 * through Web Audio is unreliable there (silent output with HLS, strict gesture rules),
 * so the stream player skips its meter. Recent Chrome also plays HLS natively, so
 * "can play HLS" is not a usable test for this.
 */
export function isWebKitMedia(): boolean {
  const ua = navigator.userAgent;
  const iOS = /iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const safari = /Safari\//.test(ua) && !/(Chrome|Chromium|CriOS|Edg|OPR|Android|FxiOS)/.test(ua);
  return iOS || safari;
}

/** Same origin as the console (only then can the browser measure it). */
export function isSameOrigin(url: string | null | undefined): boolean {
  if (!url) return true;
  try {
    return new URL(url, location.href).origin === location.origin;
  } catch {
    return false;
  }
}

const toDb = (v: number) => (v > 0 ? Math.max(-120, 20 * Math.log10(v)) : -120);

export class ElementMeter {
  private readonly ctx: SinkContext;
  /** Audible fade envelope for the cue editor, before the measuring point. */
  private readonly fade: GainNode;
  /** Listening volume, after the measuring point: the meter shows the signal, not the volume. */
  private readonly out: GainNode;
  /** Null when the measuring part could not be built (the sound still plays). */
  private readonly analysers: [AnalyserNode, AnalyserNode] | null = null;
  private readonly buf = new Float32Array(new ArrayBuffer(2048 * 4));

  constructor(el: HTMLMediaElement) {
    this.ctx = new AudioContext({ latencyHint: "playback" }) as SinkContext;
    const source = this.ctx.createMediaElementSource(el);
    // First and on its own: from here on the element only sounds through this path,
    // so nothing that could fail may come before it. The element's own volume moves
    // here (it would otherwise also scale what the meter sees).
    this.fade = this.ctx.createGain();
    this.fade.gain.value = 1;
    this.out = this.ctx.createGain();
    this.out.gain.value = el.muted ? 0 : el.volume;
    el.volume = 1;
    el.muted = false;
    source.connect(this.fade).connect(this.out).connect(this.ctx.destination);
    try {
      // Up-mix to stereo first (a mono file then shows on both sides, L = R). The splitter
      // itself only takes "discrete", so the up-mix happens in a gain node in front of it.
      // The tap sits after the fade node, so the meter shows what is actually audible.
      const stereo = this.ctx.createGain();
      stereo.channelCount = 2;
      stereo.channelCountMode = "explicit";
      stereo.channelInterpretation = "speakers";
      const split = this.ctx.createChannelSplitter(2);
      const make = () => {
        const a = this.ctx.createAnalyser();
        a.fftSize = 2048;
        return a;
      };
      const analysers: [AnalyserNode, AnalyserNode] = [make(), make()];
      this.fade.connect(stereo).connect(split);
      split.connect(analysers[0], 0);
      split.connect(analysers[1], 1);
      this.analysers = analysers;
    } catch {
      // No meter, but the sound keeps playing.
    }
  }

  /** Listening volume (0–1) and mute; use this instead of the element's volume/muted. */
  setVolume(volume: number, muted = false): void {
    this.out.gain.value = muted ? 0 : volume;
  }

  /**
   * Moves the audible fade envelope to the gain the cue points imply at file time
   * `t` (see cueGainAt). Called on every animation frame while playing, so drags
   * during playback are heard within a few milliseconds; the short time constant
   * smooths the steps between frames.
   */
  setEnvelope(t: number, cueIn: number, cueOut: number, fadeIn: number, fadeOut: number): void {
    const target = cueGainAt(t, cueIn, cueOut, fadeIn, fadeOut);
    const now = this.ctx.currentTime;
    const g = this.fade.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.setTargetAtTime(target, now, 0.03);
  }

  /** Call from a click (play): the context needs a user gesture to start. */
  resume(): void {
    if (this.ctx.state !== "running") void this.ctx.resume().catch(() => {});
  }

  /** Output device for the measured element ("" = default). False when unsupported. */
  async setSink(id: string): Promise<boolean> {
    if (!this.ctx.setSinkId) return id === "";
    try {
      await this.ctx.setSinkId(id);
      return true;
    } catch {
      return false;
    }
  }

  /** Releases the audio context (the element is unusable for sound afterwards). */
  close(): void {
    void this.ctx.close().catch(() => {});
  }

  /** Peak and RMS per side over the last ~43 ms. */
  read(): StereoLevels {
    if (!this.analysers) return SILENT;
    return this.analysers.map((a) => {
      a.getFloatTimeDomainData(this.buf);
      let peak = 0;
      let sum = 0;
      for (const v of this.buf) {
        const x = v < 0 ? -v : v;
        if (x > peak) peak = x;
        sum += v * v;
      }
      return { peak: toDb(peak), rms: toDb(Math.sqrt(sum / this.buf.length)) };
    }) as StereoLevels;
  }
}

/**
 * Polls a meter ~15 times a second while `active` (silent otherwise). `meter` may be a
 * getter, for meters created lazily on the first play.
 */
export function useElementMeter(
  meter: ElementMeter | null | (() => ElementMeter | null),
  active: boolean,
): StereoLevels {
  const [levels, setLevels] = useState<StereoLevels>(SILENT);
  useEffect(() => {
    if (!active) {
      setLevels(SILENT);
      return;
    }
    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      raf = requestAnimationFrame(tick);
      if (t - last < 66) return;
      last = t;
      const m = typeof meter === "function" ? meter() : meter;
      setLevels(m ? m.read() : SILENT);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [meter, active]);
  return levels;
}
