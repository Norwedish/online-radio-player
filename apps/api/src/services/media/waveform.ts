/**
 * Waveform peaks for the cue editor (admin app S9). One FFmpeg decode to 8 kHz mono PCM16,
 * reduced to `points` min/max pairs scaled to int8 (-127…127). Results are cached on disk next to
 * the artwork cache, keyed by the file hash (or id + mtime) and the point count, so a re-analysis
 * or tag edit never invalidates them but a replaced file does.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const WAVEFORM_RATE = 8_000;
export const WAVEFORM_DEFAULT_POINTS = 1_000;
export const WAVEFORM_MIN_POINTS = 100;
/** High enough for a per-pixel envelope on a wide canvas (~75 points/s for a 3.5 min song). */
export const WAVEFORM_MAX_POINTS = 16_000;
const INT8_MAX = 127;
const INT16_MAX = 32_768;

export interface Waveform {
  points: number;
  rate: number;
  /** Seconds of decoded audio (the file's real length, not the tag). */
  duration: number;
  /** Interleaved min,max pairs, `2 × points` values in -127…127. */
  peaks: number[];
}

/** Reduces mono PCM16 to `points` min/max pairs; silent or empty input gives zero pairs. */
export function peaksFromPcm(samples: Int16Array, points: number): number[] {
  const peaks = new Array<number>(points * 2).fill(0);
  if (samples.length === 0) return peaks;
  const per = samples.length / points;
  for (let p = 0; p < points; p++) {
    const start = Math.floor(p * per);
    const end = Math.max(start + 1, Math.min(samples.length, Math.floor((p + 1) * per)));
    let min = 0;
    let max = 0;
    for (let i = start; i < end; i++) {
      const s = samples[i]!;
      if (s < min) min = s;
      if (s > max) max = s;
    }
    peaks[p * 2] = toInt8(min);
    peaks[p * 2 + 1] = toInt8(max);
  }
  return peaks;
}

/** Symmetric rounding (Math.round sends -63.5 to -63 but 63.5 to 64). */
function toInt8(sample: number): number {
  const scaled = (sample / INT16_MAX) * INT8_MAX;
  return Math.sign(scaled) * Math.round(Math.abs(scaled)) || 0;
}

/** Decodes the first audio stream to 8 kHz mono PCM16. */
export function decodeMono(path: string, timeoutMs = 120_000): Promise<Int16Array> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      "ffmpeg",
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-i",
        path,
        "-map",
        "0:a:0",
        "-ac",
        "1",
        "-ar",
        String(WAVEFORM_RATE),
        "-f",
        "s16le",
        "-",
      ],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let err = "";
    proc.stdout.on("data", (d: Buffer) => chunks.push(d));
    proc.stderr.on("data", (d: Buffer) => {
      err = (err + d.toString()).slice(-2_000);
    });
    const timer = setTimeout(() => proc.kill("SIGKILL"), timeoutMs);
    proc.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          new Error(`waveform decode failed (code ${code}): ${err.trim().split("\n").pop() ?? ""}`),
        );
        return;
      }
      const all = Buffer.concat(chunks);
      // Copy into an aligned buffer: Buffer.concat may return an odd byte offset.
      const aligned = new Int16Array(Math.floor(all.length / 2));
      for (let i = 0; i < aligned.length; i++) aligned[i] = all.readInt16LE(i * 2);
      resolve(aligned);
    });
  });
}

const inFlight = new Map<string, Promise<Waveform>>();

/** Cached peaks for a media file; concurrent requests for the same key share one decode. */
export function waveformFor(
  cacheRoot: string,
  media: { id: number; path: string; hash: string | null },
  points: number,
): Promise<Waveform> {
  const version = media.hash ?? `${media.id}-${Math.floor(statSync(media.path).mtimeMs)}`;
  const dir = join(cacheRoot, "waveforms");
  const file = join(dir, `${version}-${points}.json`);
  if (existsSync(file)) {
    try {
      return Promise.resolve(JSON.parse(readFileSync(file, "utf8")) as Waveform);
    } catch {
      // A torn write: fall through and recompute.
    }
  }
  const running = inFlight.get(file);
  if (running) return running;
  const job = decodeMono(media.path)
    .then((pcm) => {
      const waveform: Waveform = {
        points,
        rate: WAVEFORM_RATE,
        duration: pcm.length / WAVEFORM_RATE,
        peaks: peaksFromPcm(pcm, points),
      };
      mkdirSync(dir, { recursive: true });
      writeFileSync(file, JSON.stringify(waveform));
      return waveform;
    })
    .finally(() => inFlight.delete(file));
  inFlight.set(file, job);
  return job;
}
