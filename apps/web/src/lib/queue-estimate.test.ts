import { describe, expect, it } from "vitest";
import type { QueueItem } from "./types";
import { crossfadeOverlap, estimateQueueStarts } from "./queue-estimate";

const item = (overrides: Partial<QueueItem> = {}): QueueItem => ({
  uid: Math.random().toString(36),
  kind: "music",
  mediaId: 1,
  title: "Track",
  artist: "Artist",
  duration: 180,
  plannedStart: null,
  locked: false,
  source: "automation",
  requestId: null,
  artworkUrl: null,
  fadeOut: 2,
  ...overrides,
});

describe("estimateQueueStarts", () => {
  it("starts the queue when nothing is playing", () => {
    const queue = [item({ duration: 180 }), item({ duration: 60 })];
    // The second song starts in the first one's 2 s crossfade.
    expect(estimateQueueStarts(queue, 1_000, null, 6)).toEqual([1_000, 179_000]);
  });

  it("subtracts the crossfade from the end of the current track", () => {
    const current = item({ fadeOut: 2 });
    expect(estimateQueueStarts([item({ duration: 180 })], 100_000, current, 6)).toEqual([98_000]);
  });

  it("caps the crossfade at the configured maximum", () => {
    const current = item({ fadeOut: 10 });
    expect(estimateQueueStarts([item()], 100_000, current, 6)).toEqual([94_000]);
  });

  it("does not crossfade into locked items or non-songs", () => {
    const current = item({ fadeOut: 2 });
    expect(
      estimateQueueStarts([item({ locked: true }), item({ kind: "jingle" })], 100_000, current, 6),
    ).toEqual([100_000, 280_000]);
  });

  it("crossfades a song into the news", () => {
    expect(crossfadeOverlap(item(), item({ kind: "news", locked: true }), 6)).toBe(2);
    expect(crossfadeOverlap(item({ kind: "jingle" }), item({ kind: "news" }), 6)).toBe(0);
  });

  it("crossfades a song after the news and a jingle", () => {
    expect(crossfadeOverlap(item({ kind: "news" }), item(), 6)).toBe(2);
    expect(crossfadeOverlap(item({ kind: "jingle" }), item({ kind: "request" }), 6)).toBe(2);
  });

  it("leaves short fades alone, like the engine", () => {
    expect(crossfadeOverlap(item({ fadeOut: 0.2 }), item(), 6)).toBe(0);
  });

  it("does not overlap more than the previous item lasts", () => {
    expect(crossfadeOverlap(item({ duration: 1, fadeOut: 6 }), item(), 6)).toBe(1);
  });

  it("never places the first item before it can start", () => {
    const current = item({ duration: 1, fadeOut: 6 });
    expect(estimateQueueStarts([item()], 100_000, current, 6, 100_000)).toEqual([100_000]);
  });

  it("keeps running from the previous queue item", () => {
    const queue = [item({ duration: 100 }), item({ duration: 50 })];
    // The first starts 2 s early; the second also starts 2 s early.
    expect(estimateQueueStarts(queue, 10_000, item({ fadeOut: 2 }), 6)).toEqual([8_000, 106_000]);
  });
});
