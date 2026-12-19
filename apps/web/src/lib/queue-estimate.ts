import type { QueueItem } from "./types";

/**
 * Estimated wall-clock start (epoch ms) of each queued item, if the current
 * track and the queue play out unchanged. Each item's duration runs from its
 * cue-in to its cue-out, and cue-out is where the engine starts the next item
 * (the old one plays on under it), so the items simply follow each other.
 * `currentEnd` is when the current track reaches its cue-out (now when nothing
 * is playing); `now` keeps the first item from being placed before it can start.
 */
export function estimateQueueStarts(
  queue: QueueItem[],
  currentEnd: number,
  now?: number,
): number[] {
  const starts: number[] = [];
  let end = now !== undefined ? Math.max(now, currentEnd) : currentEnd;
  for (const item of queue) {
    starts.push(end);
    end += Math.max(0, item.duration) * 1000;
  }
  return starts;
}
