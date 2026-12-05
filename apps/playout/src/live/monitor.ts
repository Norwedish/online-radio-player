/**
 * Studio monitors: raw Int16LE stereo PCM over a WebSocket (low latency, no
 * encoder in between), streamed to browsers with one-time tokens the API
 * hands out (`monitor:allow`).
 *
 * - `MonitorHub`         — the mix *before* Stereo Tool. Listeners choose
 *   "with mic" (exactly what goes into Stereo Tool) or "without mic" (no
 *   delayed copy of your own voice), and full 48 kHz or light 24 kHz.
 * - `ProcessedMonitorHub` — the *processed* output after Stereo Tool: the very
 *   PCM the encoders send, without the Icecast encode/decode hop. It taps the
 *   adapter's output, so it keeps working while Stereo Tool is bypassed or
 *   restarting; Stereo Tool's own processing delay (<1 s) applies.
 */
import type { WebSocket } from "ws";

export interface MonitorOptions {
  /** Include the live mic bus (the exact pre-processing program). */
  mic: boolean;
  rate: 48000 | 24000;
}

export interface ProcessedMonitorOptions {
  rate: 48000 | 24000;
}

/** Tokens must be used within this time. */
const TOKEN_TTL_MS = 30_000;
/** Drop audio for a client whose socket has more than this queued (slow network). */
const MAX_BUFFERED_BYTES = 256 * 1024;
const MAX_CLIENTS = 16;

interface MonitorClient<T> {
  ws: WebSocket;
  opts: T;
  dropped: number;
}

/** 48 → 24 kHz by averaging sample pairs (cheap; fine for monitoring). */
export function halfRate(pcm: Buffer): Buffer {
  const frames = Math.floor(pcm.length / 8);
  const out = Buffer.allocUnsafe(frames * 4);
  for (let f = 0; f < frames; f += 1) {
    const i = f * 8;
    out.writeInt16LE((pcm.readInt16LE(i) + pcm.readInt16LE(i + 4)) >> 1, f * 4);
    out.writeInt16LE((pcm.readInt16LE(i + 2) + pcm.readInt16LE(i + 6)) >> 1, f * 4 + 2);
  }
  return out;
}

/** One-time tokens, client limit and backpressure, shared by both monitor feeds. */
abstract class MonitorFeed<T> {
  protected tokens = new Map<string, { opts: T; expires: number }>();
  protected clients = new Set<MonitorClient<T>>();

  protected constructor(
    private readonly log: (m: string) => void,
    private readonly label: string,
  ) {}

  /** One-time token for one listener (issued by the API after its permission check). */
  allow(token: string, opts: T): void {
    const now = Date.now();
    for (const [t, v] of this.tokens) if (v.expires < now) this.tokens.delete(t);
    this.tokens.set(token, { opts, expires: now + TOKEN_TTL_MS });
  }

  /** Validates and consumes a token; returns its options. */
  take(token: string | null): T | null {
    if (!token) return null;
    const t = this.tokens.get(token);
    this.tokens.delete(token);
    if (!t || t.expires < Date.now()) return null;
    return t.opts;
  }

  get listeners(): number {
    return this.clients.size;
  }

  /** Registers one listener and announces the feed's format. */
  protected attachClient(ws: WebSocket, opts: T, hello: Record<string, unknown>): void {
    if (this.clients.size >= MAX_CLIENTS) {
      ws.close(1013, "too many monitor listeners");
      return;
    }
    const client: MonitorClient<T> = { ws, opts, dropped: 0 };
    this.clients.add(client);
    this.log(`${this.label} connected (${this.clients.size} listening)`);
    ws.send(JSON.stringify({ type: "hello", ...hello }));
    ws.on("close", () => {
      this.clients.delete(client);
      this.log(`${this.label} disconnected (${this.clients.size} listening)`);
    });
    ws.on("error", () => ws.close());
  }

  /** One block to one listener; dropped (counted) when the socket falls behind. */
  protected deliver(client: MonitorClient<T>, pcm: Buffer): void {
    if (client.ws.readyState !== 1) return;
    if (client.ws.bufferedAmount > MAX_BUFFERED_BYTES) {
      client.dropped += 1;
      return;
    }
    client.ws.send(pcm, { binary: true });
  }

  close(): void {
    for (const c of this.clients) c.ws.close(1001, "worker stopping");
    this.clients.clear();
  }
}

/** The mix *before* Stereo Tool (no processing, no encoder delay). */
export class MonitorHub extends MonitorFeed<MonitorOptions> {
  constructor(log: (m: string) => void) {
    super(log, "studio monitor");
  }

  attach(ws: WebSocket, opts: MonitorOptions): void {
    this.attachClient(ws, opts, { rate: opts.rate, channels: 2, mic: opts.mic });
  }

  /** True while a listener wants the mix without the mic (the mixer then renders it). */
  get wantsDry(): boolean {
    for (const c of this.clients) if (!c.opts.mic) return true;
    return false;
  }

  /** Called for every rendered block: `program` is the pre-Stereo Tool output, `dry` the same without mic. */
  feed(program: Buffer, dry: Buffer | null): void {
    if (this.clients.size === 0) return;
    const cache = new Map<string, Buffer>();
    for (const c of this.clients) {
      const key = `${c.opts.mic ? "m" : "d"}${c.opts.rate}`;
      let out = cache.get(key);
      if (!out) {
        const src = c.opts.mic ? program : (dry ?? program);
        out = c.opts.rate === 24000 ? halfRate(src) : src;
        cache.set(key, out);
      }
      this.deliver(c, out);
    }
  }
}

/**
 * The *processed* feed after Stereo Tool — exactly what the encoders send.
 * Tapping the adapter's output means it survives Stereo Tool crashes, restarts
 * and bypass (the adapter emits unprocessed audio then), and it never touches
 * Icecast: what you hear is the station's output without the encode/decode hop.
 */
export class ProcessedMonitorHub extends MonitorFeed<ProcessedMonitorOptions> {
  constructor(log: (m: string) => void) {
    super(log, "processed monitor");
  }

  attach(ws: WebSocket, opts: ProcessedMonitorOptions): void {
    this.attachClient(ws, opts, { rate: opts.rate, channels: 2, stage: "post" });
  }

  /** Called for every processed block (the same data the encoder hub writes). */
  feed(pcm: Buffer): void {
    if (this.clients.size === 0) return;
    let lite: Buffer | null = null;
    for (const c of this.clients) {
      if (c.opts.rate !== 24000) {
        this.deliver(c, pcm);
        continue;
      }
      lite ??= halfRate(pcm);
      this.deliver(c, lite);
    }
  }
}
