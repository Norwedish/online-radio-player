import { afterEach, describe, expect, it } from "vitest";
import type { QueueItem, RuntimeConfig } from "@radio/shared";
import { StationSync } from "./station-sync.js";

const PW_ENV = "TEST_STATION_SYNC_ICECAST_PW";

afterEach(() => {
  delete process.env[PW_ENV];
});

/** A StationSync with stub dependencies; returns the Icecast URLs it fetched. */
function setup() {
  process.env[PW_ENV] = "hackme";
  const urls: string[] = [];
  const config = {
    station: { name: "Test Radio" },
    icecast: {
      host: "icecast.test",
      port: 8000,
      adminUser: "admin",
      adminPasswordEnv: PW_ENV,
      mounts: [
        { name: "hq.mp3", codec: "mp3" },
        { name: "low.opus", codec: "opus" },
      ],
    },
  } as unknown as RuntimeConfig;
  const fetchImpl = (async (url: string) => {
    urls.push(url);
    return new Response("ok");
  }) as unknown as typeof fetch;
  const sync = new StationSync(
    { media: { get: () => undefined } } as never,
    config,
    {} as never,
    { publish: () => {} } as never,
    {} as never,
    { markPlayed: () => {} } as never,
    {} as never,
    { inc: () => {} } as never,
    () => {},
    fetchImpl,
  );
  const start = async (item: Partial<QueueItem>) => {
    sync.onWorkerEvent("track_started", {
      item: {
        uid: "u",
        mediaId: null,
        requestId: null,
        planId: null,
        source: "automation",
        ...item,
      },
      startedAt: new Date().toISOString(),
    });
    await new Promise((r) => setImmediate(r));
  };
  const songs = () =>
    urls.map((u) => new URL(u).searchParams.get("song")).filter((s): s is string => s !== null);
  return { start, urls, songs };
}

describe("Icecast stream title", () => {
  it("sends artist - title of a song to the MP3/AAC mounts", async () => {
    const t = setup();
    await t.start({ kind: "music", artist: "Band", title: "Song" });
    expect(t.songs()).toEqual(["Band - Song"]);
    expect(t.urls[0]).toContain("mount=/hq.mp3");
  });

  it("sends artist - title of a news bulletin too", async () => {
    const t = setup();
    await t.start({ kind: "news", artist: "ANP", title: "Nieuws 12:00" });
    expect(t.songs()).toEqual(["ANP - Nieuws 12:00"]);
  });

  it("falls back to the station name when an item has no tags", async () => {
    const t = setup();
    await t.start({ kind: "news", artist: "", title: "" });
    expect(t.songs()).toEqual(["Test Radio"]);
  });
});
