/**
 * "Auto DJ in the decks": automation tracks alternate between studio deck A and B,
 * the decks are locked while automation runs, and taking over / handing back keeps
 * the running track playing without a gap.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AutoDeckState, QueueItem } from "@radio/shared";
import { LiveBus } from "./audio/live-bus.js";
import { Mixer } from "./audio/mixer.js";
import { PlayoutEngine } from "./engine.js";
import { FakePlanSource, item, tone } from "./test-utils.js";

let dir: string;
const files: Record<string, string> = {};
const HOUR = Date.UTC(2030, 0, 1, 10);

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "radio-autodecks-"));
  for (const [name, secs, freq] of [
    ["s6", 6, 300],
    ["s6b", 6, 400],
    ["a", 3, 500],
    ["long", 20, 600],
  ] as const) {
    files[name] = tone(dir, name, secs, freq, 0.3);
  }
});
const engines: PlayoutEngine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.shutdown();
});
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

function setup() {
  const source = new FakePlanSource("UTC");
  const live = new LiveBus(20);
  const mixer = new Mixer(live, { duckDb: -12, duckAttackMs: 20, duckReleaseMs: 200 });
  const t0 = HOUR + 20 * 60_000;
  const now = () => t0 + mixer.framesMixed / 48;
  const engine = new PlayoutEngine({
    source,
    mixer,
    now,
    toleranceSeconds: 5,
    silenceThresholdDb: -60,
    silenceSeconds: 10,
    emergencyFile: join(dir, "nope.mp3"),
    autoTick: false,
    autoRecoverSeconds: 0,
    autoDecks: true,
  });
  engines.push(engine);
  const started: string[] = [];
  const ended: string[] = [];
  engine.on("worker-event", (type: string, payload: { item?: QueueItem }) => {
    if (type === "track_started") started.push(payload.item!.title);
    if (type === "track_ended") ended.push(payload.item!.title);
  });
  /** Quietest 10 ms block of the master mix during the last `run` (dead-air check). */
  let minRms = 0;
  const run = async (seconds: number) => {
    minRms = 0;
    const blocks = Math.round(seconds * 100);
    for (let i = 0; i < blocks; i += 1) {
      const starving = () =>
        Object.values(mixer.decks).some((set) =>
          [...set].some((d) => (d.state === "playing" || d.state === "loading") && !d.ready),
        ) || mixer.studio.some((s) => s.starving());
      for (let w = 0; w < 200 && starving(); w += 1) await new Promise((r) => setTimeout(r, 2));
      mixer.render(480);
      minRms = Math.min(minRms, mixer.lastRmsDb);
      engine.onRendered(mixer.lastRmsDb, 480);
      if (i % 10 === 0) engine.tick();
      if (i % 20 === 0) await new Promise((r) => setImmediate(r));
    }
  };
  /** Three back-to-back songs that overlap (cue-out at 4 s, each plays on to its 6 s end). */
  const songs = () => {
    source.hours.set("2030-01-01:10", [
      item(files.s6!, 4, { title: "One", plannedStart: t0 }),
      item(files.s6b!, 4, { title: "Two", plannedStart: t0 + 4000 }),
      item(files.long!, 20, { title: "Three", plannedStart: t0 + 12000 }),
    ]);
  };
  return { engine, source, mixer, run, started, ended, songs, minRms: () => minRms, t0 };
}

const deck = (e: PlayoutEngine, id: "A" | "B"): AutoDeckState =>
  e.getState().studio.auto!.find((d) => d.id === id)!;
const player = (e: PlayoutEngine, id: "A" | "B") =>
  e.getState().studio.players.find((p) => p.id === id)!;

describe("Auto DJ in the decks", () => {
  it("alternates tracks between deck A and B, the next one cued in the other deck", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(1);
    expect(deck(t.engine, "A")).toMatchObject({ status: "playing", fading: false });
    expect(deck(t.engine, "A").item?.title).toBe("One");
    expect(deck(t.engine, "B")).toMatchObject({ status: "loaded" });
    expect(deck(t.engine, "B").item?.title).toBe("Two");

    // One crossfades into Two at 4 s: both decks on air, A playing out its tail unfaded.
    await t.run(3.6);
    expect(deck(t.engine, "A")).toMatchObject({ status: "playing", fading: true });
    expect(deck(t.engine, "B").item?.title).toBe("Two");
    expect(deck(t.engine, "B").status).toBe("playing");
    const meters = t.engine.deckMeters([
      { id: "A", peak: -120, rms: -120, position: 0 },
      { id: "B", peak: -120, rms: -120, position: 0 },
      { id: "carts", peak: -120, rms: -120, position: 0 },
    ]);
    expect(meters[0]).toMatchObject({ id: "A", auto: true });
    expect(meters[0]!.level!).toBeCloseTo(1, 1);
    expect(meters[1]!.level!).toBeCloseTo(1, 1);
    expect(meters[1]!.peak).toBeGreaterThan(-20);
    expect(meters[2]!.auto).toBeUndefined();

    // After the tail: Two plays in B, Three is cued in A.
    await t.run(2.5);
    expect(deck(t.engine, "B")).toMatchObject({ status: "playing", fading: false });
    expect(deck(t.engine, "A").item?.title).toBe("Three");
    expect(deck(t.engine, "A").status).toBe("loaded");
  }, 30_000);

  it("locks the decks while the Auto DJ runs", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(0.5);
    expect(() => t.engine.studioLoad("A", item(files.a!, 3))).toThrow(/take manual control/);
    expect(() => t.engine.studioCommand("B", "play")).toThrow(/take manual control/);
    expect(() => t.engine.studioSet("A", { gainDb: -3 })).toThrow(/take manual control/);
    // Carts still play on top.
    t.engine.studio.carts.fire(item(files.a!, 3, { title: "Cart", kind: "jingle" }));
    expect(t.engine.getState().studio.carts).toHaveLength(1);
  }, 30_000);

  it("take-over keeps the track playing in its deck, without a gap or a new log entry", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(2);
    t.engine.setManual(true);
    expect(t.engine.getState().mode).toBe("manual");
    expect(t.engine.getState().studio.auto).toBeNull();
    expect(player(t.engine, "A")).toMatchObject({ status: "playing", fading: false });
    expect(player(t.engine, "A").item?.title).toBe("One");
    expect(player(t.engine, "A").position).toBeGreaterThan(1.9);
    // The cued next track stays in the queue; its deck is empty.
    expect(player(t.engine, "B").status).toBe("empty");
    expect(t.engine.queue[0]?.title).toBe("Two");
    await t.run(1);
    expect(t.minRms()).toBeGreaterThan(-30);
    expect(t.mixer.decks.automation.size).toBe(0);
    expect(t.started).toEqual(["One"]);
    expect(t.engine.getState().nowPlaying?.title).toBe("One");
    // It ends in the player like any manual track: logged once, back at its cue point.
    await t.run(3.5);
    expect(t.ended).toEqual(["One"]);
    expect(player(t.engine, "A").status).toBe("loaded");
  }, 30_000);

  it("take-over during a crossfade lets the tail finish in the other deck", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(4.6);
    expect(deck(t.engine, "A").fading).toBe(true);
    t.engine.setManual(true);
    expect(player(t.engine, "B").item?.title).toBe("Two");
    expect(player(t.engine, "B").status).toBe("playing");
    expect(player(t.engine, "A").item?.title).toBe("One");
    expect(player(t.engine, "A").status).toBe("playing");
    expect(t.engine.getState().nowPlaying?.title).toBe("Two");
    await t.run(2);
    expect(player(t.engine, "A").status).toBe("loaded");
    expect(player(t.engine, "B").status).toBe("playing");
    expect(t.ended).toEqual(["One"]);
  }, 30_000);

  it("hand-back lets the player's track play out, then the Auto DJ continues in the other deck", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(0.5);
    t.engine.setManual(true);
    t.engine.studioCommand("A", "stop");
    t.engine.studioLoad("A", item(files.a!, 3, { title: "Mine" }));
    t.engine.studioCommand("A", "play");
    await t.run(1);
    t.engine.setManual(false);
    expect(t.engine.getState().mode).toBe("autoplay");
    expect(t.engine.current?.item.title).toBe("Mine");
    expect(player(t.engine, "A").status).toBe("empty");
    expect(deck(t.engine, "A")).toMatchObject({ status: "playing" });
    expect(deck(t.engine, "A").item?.title).toBe("Mine");
    expect(deck(t.engine, "B").status).toBe("loaded");
    await t.run(1);
    expect(t.minRms()).toBeGreaterThan(-30);
    // Mine ends (3 s) → the queue continues in deck B.
    await t.run(1.5);
    expect(t.ended).toContain("Mine");
    expect(deck(t.engine, "B").status).toBe("playing");
    expect(t.started.filter((s) => s === "Mine")).toHaveLength(1);
  }, 30_000);

  it("hand-back plays a track cued in the silent deck next", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(0.5);
    t.engine.setManual(true);
    t.engine.studioCommand("A", "stop");
    t.engine.studioLoad("A", item(files.a!, 3, { title: "Mine" }));
    t.engine.studioLoad("B", item(files.long!, 20, { title: "Cued" }), undefined, 2);
    t.engine.studioCommand("A", "play");
    await t.run(0.5);
    t.engine.setManual(false);
    expect(t.engine.queue[0]?.title).toBe("Cued");
    expect(t.engine.queue[0]?.cueIn).toBe(2);
    expect(player(t.engine, "B").status).toBe("empty");
    expect(deck(t.engine, "B").item?.title).toBe("Cued");
    await t.run(3);
    expect(t.engine.current?.item.title).toBe("Cued");
    expect(deck(t.engine, "B").status).toBe("playing");
  }, 30_000);

  it("hand-back with empty decks rejoins the schedule", async () => {
    const t = setup();
    t.songs();
    t.engine.start();
    await t.run(0.5);
    t.engine.setManual(true);
    t.engine.studioCommand("A", "stop");
    t.engine.studioCommand("A", "eject");
    t.engine.setManual(false);
    await t.run(0.5);
    expect(t.engine.current).not.toBeNull();
    expect(t.engine.getState().studio.auto).not.toBeNull();
  }, 30_000);

  it("turning the setting off restores the old take-over (Auto DJ fades out)", async () => {
    const t = setup();
    t.songs();
    t.engine.setAutoDecks(false);
    t.engine.start();
    await t.run(1);
    expect(t.engine.getState().studio.auto).toBeNull();
    t.engine.setManual(true);
    expect(player(t.engine, "A").status).toBe("empty");
    await t.run(1.5);
    expect(t.mixer.decks.automation.size).toBe(0);
  }, 30_000);
});

describe("manual tracks in the play history", () => {
  it("logs one start and one end per play (a pause is the same play)", async () => {
    const t = setup();
    t.engine.setAutoDecks(false);
    t.engine.start();
    t.engine.studioLoad("A", item(files.long!, 20, { title: "M" }));
    t.engine.studioCommand("A", "play");
    await t.run(0.5);
    t.engine.studioCommand("A", "pause");
    await t.run(0.3);
    t.engine.studioCommand("A", "play");
    await t.run(0.3);
    expect(t.started).toEqual(["M"]);
    expect(t.engine.getState().nowPlaying?.title).toBe("M");
    t.engine.studioCommand("A", "stop");
    expect(t.ended).toEqual(["M"]);
    expect(t.engine.history[0]?.title).toBe("M");
    t.engine.studioCommand("A", "play");
    expect(t.started).toEqual(["M", "M"]);
  }, 30_000);
});
