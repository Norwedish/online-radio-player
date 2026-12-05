/**
 * Mixer (PLAN §6.4.3 / M4.3): automation deck(s), voice-over, live, event and
 * emergency buses → ducking envelope → master fader → look-ahead limiter →
 * one s16le stream. Meters are accumulated per bus and read at 10 Hz.
 */
import {
  BYTES_PER_FRAME,
  Envelope,
  Limiter,
  Meter,
  dbToGain,
  floatToInt16,
  gainToDb,
  measure,
  type Level,
  type MeterReading,
} from "@radio/core";
import type { MeterFrame, StereoLevels } from "@radio/shared";
import type { Deck } from "./deck.js";
import type { LiveBus } from "./live-bus.js";

export type BusName = "automation" | "voiceover" | "live" | "event" | "emergency" | "studio";

/**
 * A studio source (manual player, cart bank) mixed on the studio bus. It applies
 * its own fader and meters itself, so each player has its own level.
 */
export interface StudioSource {
  readonly id: string;
  /** Adds `frames` frames into `out` (interleaved stereo float). */
  mixInto(out: Float32Array, frames: number): void;
  /** Peak/RMS (together and left/right) since the last read plus the live position (10 Hz). */
  readMeter(): MeterReading & { position: number };
  /** True while an audible deck is still filling its buffer (test harnesses wait on this). */
  starving(): boolean;
}

export interface MixerOptions {
  duckDb: number;
  duckAttackMs: number;
  duckReleaseMs: number;
  limiterThresholdDb?: number;
  masterGain?: number;
}

export class Mixer {
  /** Decks currently audible on each bus (more than one during a boundary cut fade). */
  readonly decks: Record<Exclude<BusName, "live" | "studio">, Set<Deck>> = {
    automation: new Set(),
    voiceover: new Set(),
    event: new Set(),
    emergency: new Set(),
  };
  /** Manual studio players and carts (ducked like automation under the mic/voice-over). */
  readonly studio: StudioSource[] = [];
  readonly busGain: Record<BusName, number> = {
    automation: 1,
    voiceover: 1,
    live: 1,
    event: 1,
    emergency: 1,
    studio: 1,
  };
  readonly busMute: Record<BusName, boolean> = {
    automation: false,
    voiceover: false,
    live: false,
    event: false,
    emergency: false,
    studio: false,
  };
  private readonly duck: Envelope;
  private readonly limiter: Limiter;
  private readonly meters: Record<BusName | "master", Meter> = {
    automation: new Meter(),
    voiceover: new Meter(),
    live: new Meter(),
    event: new Meter(),
    emergency: new Meter(),
    studio: new Meter(),
    master: new Meter(),
  };
  private scratch = new Float32Array(0);
  private busScratch = new Float32Array(0);
  private deckScratch = new Float32Array(0);
  fader = 1;
  duckDb: number;
  /** Live in duck mode or a voice-over is active → automation ducks. */
  duckRequested = false;
  /** Last block's master RMS (dBFS) before limiting — used by the silence detector. */
  lastRmsDb = -120;
  framesMixed = 0;
  /**
   * Studio monitor without the mic: when set, render() also produces `lastDry` — the
   * mix before the live bus (master fader applied, no limiter). Only computed while
   * someone listens.
   */
  wantDry = false;
  lastDry: Buffer | null = null;
  private dryScratch = new Float32Array(0);

  constructor(
    readonly live: LiveBus,
    options: MixerOptions,
  ) {
    this.duckDb = options.duckDb;
    this.duck = new Envelope(1, options.duckAttackMs, options.duckReleaseMs);
    this.limiter = new Limiter(options.limiterThresholdDb ?? -1, 5, 80);
    this.fader = options.masterGain ?? 1;
  }

  setDuckTiming(attackMs: number, releaseMs: number): void {
    this.duck.attackMs = attackMs;
    this.duck.releaseMs = releaseMs;
  }

  get duckGain(): number {
    return this.duck.current;
  }

  private mixStudio(frames: number, gain: number): void {
    if (this.studio.length === 0 || this.busMute.studio) return;
    const b = this.busScratch;
    b.fill(0, 0, frames * 2);
    for (const src of this.studio) src.mixInto(b, frames);
    this.meters.studio.add(b, frames * 2, gain);
    for (let i = 0; i < frames * 2; i += 1) this.scratch[i] = this.scratch[i]! + b[i]! * gain;
  }

  private mixBus(bus: Exclude<BusName, "live" | "studio">, frames: number, gain: number): void {
    const decks = this.decks[bus];
    if (decks.size === 0 || this.busMute[bus]) return;
    const b = this.busScratch;
    const n = frames * 2;
    b.fill(0, 0, n);
    for (const deck of decks) {
      if (!deck.meter) {
        deck.mixInto(b, frames, 1);
        continue;
      }
      // A deck with its own meter (shown in a studio deck): mixed apart so it can be measured.
      if (this.deckScratch.length < n) this.deckScratch = new Float32Array(n);
      const d = this.deckScratch;
      d.fill(0, 0, n);
      deck.mixInto(d, frames, 1);
      deck.meter.add(d, n, gain);
      for (let i = 0; i < n; i += 1) b[i] = b[i]! + d[i]!;
    }
    this.meters[bus].add(b, n, gain);
    for (let i = 0; i < frames * 2; i += 1) this.scratch[i] = this.scratch[i]! + b[i]! * gain;
  }

  /** Produces `frames` frames of final PCM. */
  render(frames: number): Buffer {
    const n = frames * 2;
    if (this.scratch.length < n) {
      this.scratch = new Float32Array(n);
      this.busScratch = new Float32Array(n);
    }
    this.scratch.fill(0, 0, n);
    const duckTarget = this.duckRequested ? dbToGain(this.duckDb) : 1;
    const duck = this.duck.step(duckTarget, frames);
    this.mixBus("automation", frames, this.busGain.automation * duck);
    this.mixBus("event", frames, this.busGain.event * duck);
    this.mixStudio(frames, this.busGain.studio * duck);
    this.mixBus("voiceover", frames, this.busGain.voiceover);
    this.mixBus("emergency", frames, this.busGain.emergency);
    if (this.wantDry) {
      if (this.dryScratch.length < n) this.dryScratch = new Float32Array(n);
      this.dryScratch.set(this.scratch.subarray(0, n));
      if (this.fader !== 1)
        for (let i = 0; i < n; i += 1) this.dryScratch[i] = this.dryScratch[i]! * this.fader;
      this.lastDry = floatToInt16(this.dryScratch, n);
    } else this.lastDry = null;
    if (!this.busMute.live && this.live.active) {
      const b = this.busScratch;
      b.fill(0, 0, n);
      this.live.mixInto(b, frames, 1);
      this.meters.live.add(b, n, this.busGain.live);
      for (let i = 0; i < n; i += 1) this.scratch[i] = this.scratch[i]! + b[i]! * this.busGain.live;
    }
    if (this.fader !== 1)
      for (let i = 0; i < n; i += 1) this.scratch[i] = this.scratch[i]! * this.fader;
    this.lastRmsDb = measure(this.scratch, n).rms;
    this.limiter.process(this.scratch, n);
    this.meters.master.add(this.scratch, n);
    this.framesMixed += frames;
    return floatToInt16(this.scratch, n);
  }

  readMeters(): MeterFrame {
    const master = this.meters.master.read();
    const buses = (Object.keys(this.busGain) as BusName[]).map((name) => {
      const m = this.meters[name].read();
      return {
        name,
        peak: round(m.peak),
        rms: round(m.rms),
        gain: round(gainToDb(this.busGain[name])),
        ch: stereo(m),
      };
    });
    return {
      masterPeak: round(master.peak),
      masterRms: round(master.rms),
      masterCh: stereo(master),
      buses,
      duckGain: round(gainToDb(this.duck.current)),
      players: this.studio.map((src) => {
        const m = src.readMeter();
        return {
          id: src.id,
          peak: round(m.peak),
          rms: round(m.rms),
          position: Math.round(m.position * 100) / 100,
          ch: stereo(m),
        };
      }),
    };
  }

  get limiterReductionDb(): number {
    return this.limiter.reductionDb;
  }

  static bytes(frames: number): number {
    return frames * BYTES_PER_FRAME;
  }
}

function round(v: number): number {
  return Math.round(v * 10) / 10;
}

/** Left/right levels for the wire, rounded to 0.1 dB. */
function stereo(m: MeterReading): StereoLevels {
  const ch = (l: Level) => ({ peak: round(l.peak), rms: round(l.rms) });
  return [ch(m.ch[0]), ch(m.ch[1])];
}

/** A meter reading for the wire: both channels together plus left/right, 0.1 dB. */
export function meterLevels(m: MeterReading): { peak: number; rms: number; ch: StereoLevels } {
  return { peak: round(m.peak), rms: round(m.rms), ch: stereo(m) };
}
