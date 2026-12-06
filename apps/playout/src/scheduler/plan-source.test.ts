import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createRepositories,
  openDatabase,
  runMigrations,
  seedDatabase,
  type Database,
  type Repositories,
} from "@radio/db";
import {
  CHRISTMAS_PLAYLIST,
  GENERAL_PLAYLIST,
  SCHEDULE_KEYS,
  type GeneratorSettings,
} from "@radio/shared";
import { SqlitePlanSource } from "./plan-source.js";

let dir: string;
let db: Database.Database;
let repos: Repositories;
let source: SqlitePlanSource;
let mediaSeq = 0;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "radio-plan-source-"));
  const file = join(dir, "radio.db");
  runMigrations(file);
  db = openDatabase(file);
  await seedDatabase(db);
  repos = createRepositories(db);
  source = new SqlitePlanSource(file, "UTC");
  mediaSeq = 0;
});

afterEach(() => {
  source.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function addTrack(playlist: string, artist: string, duration = 120): number {
  const { row } = repos.media.upsert({
    path: `/music/${++mediaSeq}.mp3`,
    title: `Track ${mediaSeq}`,
    artist,
    duration,
    status: "ok",
  });
  const pl = repos.playlists.getByName(playlist)!;
  repos.playlists.addItems(pl.id, [row.id]);
  return row.id;
}

function play(mediaId: number, at = new Date().toISOString()): void {
  repos.history.start({ mediaId, planId: null, startedAt: at, source: "automation" });
}

function setSettings(patch: Partial<GeneratorSettings>): void {
  repos.schedule.setSetting(SCHEDULE_KEYS.generator, patch);
}

describe("SqlitePlanSource filler", () => {
  it("uses the General playlist outside Christmas mode", () => {
    const general = addTrack(GENERAL_PLAYLIST, "General Artist");
    addTrack(CHRISTMAS_PLAYLIST, "Christmas Artist");

    expect(source.filler(300, new Set())?.mediaId).toBe(general);
  });

  it("uses a Christmas track when Christmas mode is on", () => {
    addTrack(GENERAL_PLAYLIST, "General Artist");
    const christmas = addTrack(CHRISTMAS_PLAYLIST, "Christmas Artist");
    repos.schedule.setSetting(SCHEDULE_KEYS.christmasMode, true);

    expect(source.filler(300, new Set())?.mediaId).toBe(christmas);
  });

  it("skips a Christmas track that played inside the track separation window", () => {
    const played = addTrack(CHRISTMAS_PLAYLIST, "Artist A");
    const fresh = addTrack(CHRISTMAS_PLAYLIST, "Artist B");
    repos.schedule.setSetting(SCHEDULE_KEYS.christmasMode, true);
    setSettings({ separation_track_hours: 4, separation_artist_hours: 0 });
    play(played);

    expect(source.filler(300, new Set())?.mediaId).toBe(fresh);
  });

  it("skips a Christmas track that played inside the artist separation window", () => {
    const played = addTrack(CHRISTMAS_PLAYLIST, "Same Artist");
    addTrack(CHRISTMAS_PLAYLIST, "Same Artist");
    repos.schedule.setSetting(SCHEDULE_KEYS.christmasMode, true);
    setSettings({ separation_track_hours: 0, separation_artist_hours: 1 });
    play(played);

    expect(source.filler(300, new Set())).toBeNull();
  });

  it("does not leak General music into Christmas mode when no Christmas track fits", () => {
    addTrack(GENERAL_PLAYLIST, "General Artist", 120);
    addTrack(CHRISTMAS_PLAYLIST, "Christmas Artist", 600);
    repos.schedule.setSetting(SCHEDULE_KEYS.christmasMode, true);

    expect(source.filler(300, new Set())).toBeNull();
  });

  it("falls back to the General playlist when the Christmas playlist is empty", () => {
    const general = addTrack(GENERAL_PLAYLIST, "General Artist");
    repos.schedule.setSetting(SCHEDULE_KEYS.christmasMode, true);

    expect(source.filler(300, new Set())?.mediaId).toBe(general);
  });
});
