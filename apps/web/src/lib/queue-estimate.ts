import type { QueueItem } from "./types";

const SONG_KINDS = new Set(["music", "request"]);
const HANDOVER_KINDS = new Set(["music", "request", "news", "jingle"]);

/**
 * The engine's autocue crossfade: the next song starts before the current item
 * ends, by the current item's fade-out (capped by the setting). A song also
 * crossfades into the news; jingles and other locked items start on their own.
 */
export function crossfadeOverlap(prev: QueueItem, next: QueueItem, maxOverlap: number): number {
  const intoNews = next.kind === "news" && SONG_KINDS.has(prev.kind);
  if (!intoNews && (next.locked || !SONG_KINDS.has(next.kind) || !HANDOVER_KINDS.has(prev.kind)))
    return 0;
  const cross = Math.min(prev.fadeOut ?? 0, Math.max(0, maxOverlap), Math.max(0, prev.duration));
  return cross >= 0.3 ? cross : 0;
}

/**
 * Estimated wall-clock start (epoch ms) of each queued item, if the current
 * track and the queue play out unchanged. `currentEnd` is when the current
 * track ends (now when nothing is playing); `current` supplies its crossfade.
 * `now` keeps the first item from being placed before it can actually start.
 */
export function estimateQueueStarts(
  queue: QueueItem[],
  currentEnd: number,
  current: QueueItem | null,
  maxOverlap = 6,
  now?: number,
): number[] {
  const starts: number[] = [];
  let end = currentEnd;
  let prev = current;
  for (const item of queue) {
    const overlap = prev ? crossfadeOverlap(prev, item, maxOverlap) * 1000 : 0;
    const start =
      prev === current && now !== undefined ? Math.max(now, end - overlap) : end - overlap;
    starts.push(start);
    end = start + Math.max(0, item.duration) * 1000;
    prev = item;
  }
  return starts;
}
