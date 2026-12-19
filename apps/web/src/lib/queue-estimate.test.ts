import { describe, expect, it } from "vitest";
import type { QueueItem } from "./types";
import { estimateQueueStarts } from "./queue-estimate";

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
    expect(estimateQueueStarts(queue, 1_000)).toEqual([1_000, 181_000]);
  });

  it("starts the next item at the current track's cue-out, ignoring old fade-outs", () => {
    expect(estimateQueueStarts([item({ fadeOut: 6 })], 100_000)).toEqual([100_000]);
  });

  it("chains items one after the other, locked items and jingles alike", () => {
    expect(
      estimateQueueStarts(
        [item({ locked: true }), item({ kind: "jingle", duration: 10 }), item()],
        100_000,
      ),
    ).toEqual([100_000, 280_000, 290_000]);
  });

  it("never places the first item before it can start", () => {
    expect(estimateQueueStarts([item(), item()], 90_000, 100_000)).toEqual([100_000, 280_000]);
  });
});
