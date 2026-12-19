import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { join } from "node:path";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { hashPassword, sha256 } from "@radio/db";
import type { PlayoutState } from "@radio/shared";
import { ProtocolServer } from "../../playout/src/protocol/server.js";
import { createContext, type AppContext } from "./context.js";
import { buildServer } from "./server.js";
import { totp } from "./services/totp.js";
import { createTestEnv, makeTone, type TestEnv } from "./test-utils.js";

let env: TestEnv;
let ctx: AppContext;
let app: FastifyInstance;
let fake: ProtocolServer;
const commands: { type: string; payload: unknown }[] = [];

const fakeState = (): PlayoutState => ({
  mode: "autoplay",
  paused: false,
  stopped: false,
  nowPlaying: {
    uid: "u1",
    kind: "music",
    mediaId: null,
    path: "/x.mp3",
    title: "Song",
    artist: "Band",
    duration: 200,
    cueIn: 0,
    cueOut: null,
    fadeIn: 0,
    fadeOut: 0,
    gainDb: 0,
    planId: null,
    planItemId: null,
    plannedStart: null,
    locked: false,
    source: "automation",
    requestId: null,
    artworkUrl: null,
    intro: null,
    outro: null,
    startedAt: Date.now(),
    position: 10,
  },
  queue: [],
  history: [],
  fader: 1,
  monitor: false,
  voiceOver: { active: false, title: null },
  event: { active: false, id: null, title: null, priority: 0 },
  live: {
    active: false,
    mode: "duck",
    source: null,
    userId: null,
    sessionId: null,
    startedAt: null,
    recording: false,
    gainDb: 0,
    inputPeakDb: -120,
  },
  emergency: { active: false, reason: null, since: null },
  encoders: [
    {
      mount: "hq.mp3",
      codec: "mp3",
      bitrate: "320k",
      running: true,
      restarts: 0,
      uptimeSeconds: 10,
      queuedMs: 0,
      lastError: null,
    },
  ],
  stereotool: {
    enabled: true,
    running: true,
    bypassed: false,
    mode: "mock",
    edition: "mock",
    restarts: 0,
    error: null,
  },
  boundaryLog: [],
  currentPlan: { planId: null, date: null, hour: null },
  uptimeSeconds: 5,
  sampleClock: 0,
  maxOverlap: 6,
  studio: { manual: false, players: [], carts: [] },
});

interface Session {
  cookie: string;
  csrf: string;
}

let ipCounter = 0;
async function login(username: string, password: string, totpCode?: string): Promise<Session> {
  ipCounter += 1;
  const res = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    remoteAddress: `10.1.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`,
    payload: { login: username, password, totp: totpCode },
  });
  expect(res.statusCode, res.body).toBe(200);
  const cookies = res.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  return { cookie: cookies, csrf: res.json().csrf };
}

function as(
  s: Session,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  url: string,
  payload?: unknown,
) {
  return app.inject({
    method,
    url,
    payload: payload as never,
    headers: { cookie: s.cookie, "x-csrf-token": s.csrf },
  });
}

let admin: Session;
let dj: Session;
let operator: Session;

beforeAll(async () => {
  env = await createTestEnv({ admin: true });
  fake = new ProtocolServer((type, payload) => {
    commands.push({ type, payload });
    if (type === "live:stop") return { ...fakeState().live, recordedPath: null };
    return fakeState();
  });
  await fake.listen({ port: 0 });
  env.repos.db.close();
  ctx = await createContext(env.config, {
    log: () => {},
    workerEndpoint: { port: fake.port },
    fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
  });
  app = await buildServer(ctx, { webDist: "/nonexistent" });
  ctx.worker.start();
  await new Promise((r) => setTimeout(r, 150));
  for (const [username, role] of [
    ["dj1", "dj"],
    ["op1", "operator"],
  ] as const) {
    ctx.repos.users.create({
      username,
      email: `${username}@example.org`,
      role,
      passwordHash: await hashPassword("password-12345"),
    });
  }
  admin = await login("admin", "admin-password-123");
  dj = await login("dj1", "password-12345");
  operator = await login("op1", "password-12345");
}, 30_000);

afterAll(async () => {
  await app.close();
  await ctx.close();
  await fake.close();
  env.cleanup();
});

describe("system", () => {
  it("health and readiness", async () => {
    expect((await app.inject({ url: "/api/health" })).json()).toMatchObject({
      status: "ok",
      name: "online-radio-player",
      station: { name: expect.any(String), timezone: expect.any(String) },
    });
    const ready = await app.inject({ url: "/api/ready" });
    expect(ready.statusCode).toBe(200);
    expect(ready.json().checks.worker.ok).toBe(true);
  });

  it("serves an OpenAPI document covering the public API", async () => {
    const doc = (await app.inject({ url: "/api/docs" })).json();
    expect(doc.openapi).toBe("3.1.0");
    for (const p of [
      "/api/public/now-playing",
      "/api/public/schedule",
      "/api/public/history",
      "/api/public/requests",
      "/api/public/stats",
      "/api/playout/skip",
    ])
      expect(doc.paths[p], p).toBeTruthy();
    expect(Object.keys(doc.paths).length).toBeGreaterThan(80);
  });

  it("rejects oversized arrays before validation and caps returned issues", async () => {
    const huge = await as(admin, "POST", "/api/media/duplicates/merge", {
      keepId: 1,
      removeIds: Array(30_000).fill("x"),
    });
    expect(huge.statusCode).toBe(400);
    expect(huge.json().error.message).toMatch(/limited to 20000/);
    const bad = await as(admin, "POST", "/api/media/duplicates/merge", {
      keepId: 1,
      removeIds: Array(900).fill("x"),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.details.length).toBeLessThanOrEqual(20);
  });

  it("exposes Prometheus metrics", async () => {
    const res = await app.inject({ url: "/metrics" });
    expect(res.headers["content-type"]).toMatch(/text\/plain/);
    expect(res.body).toMatch(/# TYPE radio_worker_connected gauge\nradio_worker_connected 1/);
  });

  it("returns the error envelope for unknown routes", async () => {
    const res = await app.inject({ url: "/api/nope" });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe("not_found");
  });
});

describe("auth (M7.1/M7.2)", () => {
  it("rejects wrong passwords and deactivated users, audits failures", async () => {
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/login",
          payload: { login: "admin", password: "nope" },
        })
      ).statusCode,
    ).toBe(401);
    const u = ctx.repos.users.create({
      username: "gone",
      email: "gone@example.org",
      role: "dj",
      passwordHash: await hashPassword("password-12345"),
      isActive: false,
    });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "gone", password: "password-12345" },
    });
    expect(res.statusCode).toBe(403);
    expect(ctx.repos.audit.list({ action: "auth.login_failed" }).total).toBeGreaterThanOrEqual(2);
    expect(u.id).toBeGreaterThan(0);
  });

  it("sets HttpOnly session + readable CSRF cookies and returns the user", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "admin@localhost.localdomain", password: "admin-password-123" },
    });
    const session = res.cookies.find((c) => c.name === "radio_session")!;
    expect(session.httpOnly).toBe(true);
    expect(session.sameSite).toBe("Lax");
    expect(res.cookies.find((c) => c.name === "radio_csrf")!.httpOnly).toBeFalsy();
    expect(res.json().user).not.toHaveProperty("password_hash");
  });

  it("requires the CSRF token for cookie-authenticated mutations", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/playout/skip",
      headers: { cookie: admin.cookie },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe("csrf_failed");
    expect((await as(admin, "POST", "/api/playout/skip")).statusCode).toBe(200);
  });

  it("revokes a stolen session on logout", async () => {
    const s = await login("op1", "password-12345");
    expect((await as(s, "GET", "/api/auth/me")).statusCode).toBe(200);
    await as(s, "POST", "/api/auth/logout");
    expect((await as(s, "GET", "/api/auth/me")).statusCode).toBe(401);
  });

  it("rate-limits login attempts", async () => {
    let limited = false;
    for (let i = 0; i < 15 && !limited; i += 1) {
      const r = await app.inject({
        method: "POST",
        url: "/api/auth/login",
        remoteAddress: "10.9.9.9",
        payload: { login: "x", password: "y" },
      });
      limited = r.statusCode === 429;
    }
    expect(limited).toBe(true);
  });
});

describe("RBAC (M7.3)", () => {
  it.each([
    ["dj", "GET", "/api/admin/users", 403],
    ["dj", "PATCH", "/api/settings", 403],
    ["dj", "POST", "/api/playout/skip", 200],
    ["operator", "GET", "/api/admin/users", 403],
    ["operator", "POST", "/api/media/import", 202],
    ["operator", "PATCH", "/api/settings", 403],
    ["admin", "GET", "/api/admin/users", 200],
  ] as const)("%s %s %s → %i", async (role, method, url, status) => {
    const s = role === "dj" ? dj : role === "operator" ? operator : admin;
    const res = await as(s, method, url, method === "PATCH" ? { settings: {} } : undefined);
    expect(res.statusCode, res.body).toBe(status);
  });

  it("anonymous requests are rejected", async () => {
    expect((await app.inject({ url: "/api/playout/state" })).statusCode).toBe(401);
  });
});

describe("2FA + password reset (M7.4/M7.5)", () => {
  it("requires TOTP once enabled; recovery codes work exactly once", async () => {
    const s = await login("op1", "password-12345");
    const setup = (await as(s, "POST", "/api/auth/2fa/setup")).json();
    const enable = await as(s, "POST", "/api/auth/2fa/enable", { code: totp(setup.secret) });
    expect(enable.statusCode).toBe(200);
    const codes: string[] = enable.json().recoveryCodes;
    expect(codes).toHaveLength(10);
    const noCode = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "op1", password: "password-12345" },
    });
    expect(noCode.json().error.code).toBe("totp_required");
    await login("op1", "password-12345", totp(setup.secret));
    await login("op1", "password-12345", codes[0]);
    const reuse = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: "op1", password: "password-12345", totp: codes[0] },
    });
    expect(reuse.statusCode).toBe(401);
    const s2 = await login("op1", "password-12345", totp(setup.secret));
    expect(
      (await as(s2, "POST", "/api/auth/2fa/disable", { password: "password-12345" })).statusCode,
    ).toBe(200);
    await login("op1", "password-12345");
  });

  it("emails a one-time reset link that expires", async () => {
    await app.inject({
      method: "POST",
      url: "/api/auth/password/forgot",
      payload: { email: "dj1@example.org" },
    });
    const mail = ctx.mailer.outbox.at(-1)!;
    expect(mail.to).toEqual(["dj1@example.org"]);
    const token = /token=([\w-]+)/.exec(mail.text)![1]!;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/password/reset",
          payload: { token, password: "brand-new-pass-1" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/password/reset",
          payload: { token, password: "another-pass-123" },
        })
      ).statusCode,
    ).toBe(400);
    dj = await login("dj1", "brand-new-pass-1");
    // Expired token.
    await app.inject({
      method: "POST",
      url: "/api/auth/password/forgot",
      payload: { email: "dj1@example.org" },
    });
    const t2 = /token=([\w-]+)/.exec(ctx.mailer.outbox.at(-1)!.text)![1]!;
    ctx.repos.db
      .prepare("UPDATE password_resets SET expires_at = '2000-01-01' WHERE token_hash = ?")
      .run(sha256(t2));
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/password/reset",
          payload: { token: t2, password: "another-pass-123" },
        })
      ).statusCode,
    ).toBe(400);
    // Unknown email: same response, no mail.
    const before = ctx.mailer.outbox.length;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/password/forgot",
          payload: { email: "nobody@example.org" },
        })
      ).statusCode,
    ).toBe(200);
    expect(ctx.mailer.outbox.length).toBe(before);
  });
});

describe("API keys + triggers (M7.7/M6.6)", () => {
  it("fires a trigger with a scoped key; revoked or unscoped keys are rejected", async () => {
    await as(admin, "PUT", "/api/admin/triggers", {
      items: [{ id: "deck-skip", label: "Skip", action: "skip" }],
    });
    const key = (
      await as(admin, "POST", "/api/admin/api-keys", {
        name: "streamdeck",
        scopes: ["triggers:fire"],
      })
    ).json();
    const readKey = (
      await as(admin, "POST", "/api/admin/api-keys", { name: "reader", scopes: ["read"] })
    ).json();
    const fire = await app.inject({
      method: "POST",
      url: "/api/triggers/deck-skip",
      headers: { "x-api-key": key.key },
    });
    expect(fire.statusCode, fire.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({ type: "trigger:fire", payload: { action: "skip" } });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/triggers/deck-skip",
          headers: { "x-api-key": readKey.key },
        })
      ).statusCode,
    ).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/triggers/deck-skip" })).statusCode).toBe(
      401,
    );
    expect(
      (
        await app.inject({
          url: "/api/playout/state",
          headers: { authorization: `Bearer ${readKey.key}` },
        })
      ).statusCode,
    ).toBe(200);
    await as(admin, "DELETE", `/api/admin/api-keys/${key.id}`);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/triggers/deck-skip",
          headers: { "x-api-key": key.key },
        })
      ).statusCode,
    ).toBe(401);
    const listed = (await as(admin, "GET", "/api/admin/api-keys")).json().items;
    expect(listed[0]).not.toHaveProperty("key_hash");
  });
});

describe("playout control + audit (M6.1/M6.3)", () => {
  it("forwards commands to the worker, returns state and audits every action", async () => {
    commands.length = 0;
    for (const [url, payload, type] of [
      ["/api/playout/pause", undefined, "pause"],
      ["/api/playout/resume", undefined, "resume"],
      ["/api/playout/seek", { position: 30 }, "seek"],
      ["/api/playout/queue/move", { uid: "a", toIndex: 2 }, "queue:move"],
      ["/api/playout/replay-last", undefined, "replay_last"],
      ["/api/playout/emergency", { action: "trigger", reason: "test" }, "emergency:trigger"],
    ] as const) {
      const res = await as(operator, "POST", url, payload);
      expect(res.statusCode, `${url} ${res.body}`).toBe(200);
      expect(res.json().state.mode).toBe("autoplay");
      expect(commands.at(-1)!.type).toBe(type);
    }
    const fader = await as(operator, "PATCH", "/api/playout/fader", { value: 0.8 });
    expect(fader.statusCode).toBe(200);
    const auditRows = ctx.repos.audit.list({ action: "playout." }).items;
    expect(
      auditRows.some(
        (a) =>
          a.action === "playout.seek" &&
          (a.metadata as { position: number }).position === 30 &&
          a.username === "op1",
      ),
    ).toBe(true);
    expect(auditRows.every((a) => a.ip)).toBe(true);
  });

  it("validates payloads", async () => {
    expect((await as(operator, "POST", "/api/playout/seek", { position: -5 })).statusCode).toBe(
      400,
    );
    expect((await as(operator, "PATCH", "/api/playout/fader", { value: 9 })).statusCode).toBe(400);
  });

  it("queue insert / play-now resolve media", async () => {
    const m = ctx.repos.media.upsert({
      path: "/lib/j.mp3",
      title: "Jingle",
      artist: "Station",
      duration: 5,
      status: "ok",
    }).row;
    expect(
      (await as(operator, "POST", "/api/playout/play-now", { mediaId: m.id })).statusCode,
    ).toBe(200);
    expect(
      (commands.at(-1)!.payload as { item: { mediaId: number; kind: string } }).item,
    ).toMatchObject({ mediaId: m.id, kind: "stinger" });
    expect(
      (await as(operator, "POST", "/api/playout/queue/insert", { mediaId: 99999 })).statusCode,
    ).toBe(404);
  });
});

describe("studio players + manual mode", () => {
  it("loads media with intro/outro markers relative to cue-in and drives the players", async () => {
    const m = ctx.repos.media.upsert({
      path: "/lib/studio.mp3",
      title: "Studio track",
      artist: "Band",
      duration: 200,
      cue_in: 2,
      intro_end: 17,
      outro_start: 182,
      status: "ok",
    }).row;
    commands.length = 0;
    const load = await as(dj, "POST", "/api/studio/players/A/load", {
      mediaId: m.id,
      cuePoint: 4,
    });
    expect(load.statusCode, load.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "studio:load",
      payload: {
        player: "A",
        cuePoint: 4,
        item: { mediaId: m.id, cueIn: 2, duration: 198, intro: 15, outro: 180 },
      },
    });
    for (const [url, type] of [
      ["/api/studio/players/A/play", "studio:play"],
      ["/api/studio/players/A/pause", "studio:pause"],
      ["/api/studio/players/A/stop", "studio:stop"],
      ["/api/studio/players/B/eject", "studio:eject"],
      ["/api/studio/manual", "studio:manual"],
    ] as const) {
      const res = await as(
        dj,
        "POST",
        url,
        type === "studio:manual" ? { enabled: false } : undefined,
      );
      expect(res.statusCode, `${url} ${res.body}`).toBe(200);
      expect(commands.at(-1)!.type).toBe(type);
    }
    expect((await as(dj, "POST", "/api/studio/players/B/fade", { seconds: 2 })).statusCode).toBe(
      200,
    );
    expect(commands.at(-1)).toMatchObject({
      type: "studio:fade",
      payload: { player: "B", seconds: 2 },
    });
    expect(
      (await as(dj, "PATCH", "/api/studio/players/A", { gainDb: -6, loop: true })).statusCode,
    ).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "studio:set",
      payload: { player: "A", gainDb: -6, loop: true },
    });
    expect((await as(dj, "POST", "/api/studio/carts", { mediaId: m.id })).statusCode).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "studio:cart",
      payload: { item: { mediaId: m.id, kind: "jingle" } },
    });
    const fromQueue = await as(dj, "POST", "/api/studio/players/B/load", { uid: "q1" });
    expect(fromQueue.statusCode).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "studio:load",
      payload: { player: "B", queueUid: "q1" },
    });
    const audits = ctx.repos.audit.list({ action: "playout.studio" }).items;
    expect(audits.some((a) => a.action === "playout.studio:play" && a.username === "dj1")).toBe(
      true,
    );
  });

  it("keeps a news bulletin a news item, so its cue points are re-read before air", async () => {
    const news = ctx.repos.playlists.create({ name: "Nieuws test", role: "news" });
    const m = ctx.repos.media.upsert({
      path: "/lib/nieuws-test.mp3",
      title: "Nieuwsbulletin",
      artist: "Nieuwsagent",
      duration: 120,
      status: "ok",
    }).row;
    ctx.repos.playlists.replaceItems(news.id, [{ mediaId: m.id }]);
    commands.length = 0;
    const load = await as(dj, "POST", "/api/studio/players/A/load", { mediaId: m.id });
    expect(load.statusCode, load.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "studio:load",
      payload: { item: { mediaId: m.id, kind: "news" } },
    });
    const insert = await as(operator, "POST", "/api/playout/queue/insert", { mediaId: m.id });
    expect(insert.statusCode, insert.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "queue:insert",
      payload: { item: { mediaId: m.id, kind: "news" } },
    });
  });

  it("stores the Stereo Tool licence key 0600, reloads, never returns it", async () => {
    commands.length = 0;
    const file = join(ctx.config.dataDir, "var/stereotool/license.key");
    expect(
      (await as(dj, "PUT", "/api/settings/stereotool/license", { key: "x".repeat(20) })).statusCode,
    ).toBe(403);
    const res = await as(admin, "PUT", "/api/settings/stereotool/license", {
      key: " <ABC-KEY-123> ",
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("<ABC-KEY-123>\n");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(commands.at(-1)?.type).toBe("stereotool:reload");
    const info = await as(admin, "GET", "/api/settings/stereotool");
    expect(info.json().config.licenseKey).toBe("console");
    expect(info.body).not.toContain("ABC-KEY");
    expect(
      (await as(admin, "PUT", "/api/settings/stereotool/license", { key: "a\nb-long-key" }))
        .statusCode,
    ).toBe(400);
    expect((await as(admin, "DELETE", "/api/settings/stereotool/license")).statusCode).toBe(200);
    expect(existsSync(file)).toBe(false);
  });

  it("issues a one-time studio-monitor token to signed-in users only", async () => {
    commands.length = 0;
    const res = await as(dj, "POST", "/api/studio/monitor", { mic: false, rate: 24000 });
    expect(res.statusCode, res.body).toBe(200);
    const body = res.json() as { wsPath: string; rate: number; mic: boolean };
    expect(body).toMatchObject({ rate: 24000, mic: false });
    const token = new URL(body.wsPath, "http://x").searchParams.get("token");
    expect(body.wsPath.startsWith("/ws/live/monitor?token=")).toBe(true);
    expect(commands.at(-1)).toMatchObject({
      type: "monitor:allow",
      payload: { token, mic: false, rate: 24000 },
    });
    // The post-Stereo Tool stage gets its own WS path and is passed through.
    const post = await as(dj, "POST", "/api/studio/monitor", { stage: "post" });
    expect(post.statusCode, post.body).toBe(200);
    const postBody = post.json() as { wsPath: string; rate: number; stage: string };
    expect(postBody.stage).toBe("post");
    expect(postBody.wsPath.startsWith("/ws/live/monitor/processed?token=")).toBe(true);
    expect(commands.at(-1)).toMatchObject({
      type: "monitor:allow",
      payload: {
        token: new URL(postBody.wsPath, "http://x").searchParams.get("token"),
        stage: "post",
      },
    });
    expect(
      (await app.inject({ method: "POST", url: "/api/studio/monitor", payload: {} })).statusCode,
    ).toBe(401);
    expect((await as(dj, "POST", "/api/studio/monitor", { rate: 44100 })).statusCode).toBe(400);
    expect((await as(dj, "POST", "/api/studio/monitor", { stage: "middle" })).statusCode).toBe(400);
  });

  it("validates player ids and payloads", async () => {
    expect((await as(dj, "POST", "/api/studio/players/C/play")).statusCode).toBe(400);
    expect(
      (await as(dj, "POST", "/api/studio/players/A/load", { mediaId: 1, uid: "x" })).statusCode,
    ).toBe(400);
    expect((await as(dj, "PATCH", "/api/studio/players/A", { gainDb: 40 })).statusCode).toBe(400);
  });
});

describe("alerts resolve (app S5)", () => {
  it("resolves one alert with an audited note; DJs may not, unknown ids are 404", async () => {
    const alert = ctx.repos.alerts.create({ type: "s5_test", severity: "warning", message: "x" });
    expect((await as(dj, "POST", `/api/alerts/${alert.id}/resolve`, {})).statusCode).toBe(403);
    const res = await as(operator, "POST", `/api/alerts/${alert.id}/resolve`, { note: "fixed it" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().alert.resolved_at).toBeTruthy();
    const audits = ctx.repos.audit.list({ action: "alert.resolve" }).items;
    expect(audits.some((a) => a.username === "op1" && JSON.stringify(a).includes("fixed it"))).toBe(
      true,
    );
    expect((await as(operator, "POST", "/api/alerts/999999/resolve", {})).statusCode).toBe(404);
  });
});

describe("live stop guard (S18)", () => {
  it("lets an operator (live:manage, no live:broadcast) end a DJ's session", async () => {
    commands.length = 0;
    const start = await as(dj, "POST", "/api/live/start", {});
    expect(start.statusCode, start.body).toBe(200);
    const stop = await as(operator, "POST", "/api/live/stop");
    expect(stop.statusCode, stop.body).toBe(200);
    expect(commands.some((c) => c.type === "live:stop")).toBe(true);
  });

  it("still lets the DJ stop their own session", async () => {
    await as(dj, "POST", "/api/live/start", {});
    const stop = await as(dj, "POST", "/api/live/stop");
    expect(stop.statusCode, stop.body).toBe(200);
  });
});

describe("schedule changes announce plans:changed (S4)", () => {
  it("publishes the hour for override edits and validates before writing", async () => {
    const seen: { type: string; data: unknown }[] = [];
    const off = ctx.bus.subscribe((m) => seen.push({ type: m.type, data: m.data }));
    try {
      const dated = await as(operator, "PATCH", "/api/schedule/14", {
        date: "2030-01-02",
        override: { locked: true, note: "special" },
      });
      expect(dated.statusCode, dated.body).toBe(200);
      expect(seen.filter((m) => m.type === "plans:changed").map((m) => m.data)).toContainEqual({
        date: "2030-01-02",
        hours: [14],
      });

      const everyDay = await as(operator, "PATCH", "/api/schedule/15", {
        override: { live: true },
      });
      expect(everyDay.statusCode, everyDay.body).toBe(200);
      expect(
        seen.some((m) => (m.data as { everyDay?: boolean; hours?: number[] }).everyDay === true),
      ).toBe(true);
      await as(operator, "PATCH", "/api/schedule/15", { override: null });

      // An unknown override playlist is refused and nothing is stored.
      const bad = await as(operator, "PATCH", "/api/schedule/16", {
        override: { playlistName: "No Such Playlist" },
      });
      expect(bad.statusCode).toBe(404);
      expect(ctx.generator.overrideFor("2030-01-02", 16).playlistName).toBeUndefined();
    } finally {
      off();
    }
  });
});

describe("requests (M6.4/M11.3)", () => {
  it("moderates, filters profanity, enforces cooldown, blacklist and inserts approved requests", async () => {
    const m = ctx.repos.media.upsert({
      path: "/lib/req.mp3",
      title: "Wish You Were Here",
      artist: "Pink Floyd",
      duration: 300,
      status: "ok",
    }).row;
    const ok = await app.inject({
      method: "POST",
      url: "/api/public/requests",
      remoteAddress: "1.2.3.4",
      payload: { artist: "pink floyd", title: "wish you were here", dedication: "for mum" },
    });
    expect(ok.statusCode, ok.body).toBe(201);
    expect(ok.headers["access-control-allow-origin"]).toBe("*");
    const req = ok.json().request;
    expect(req.status).toBe("pending");
    const again = await app.inject({
      method: "POST",
      url: "/api/public/requests",
      remoteAddress: "1.2.3.4",
      payload: { title: "Another" },
    });
    expect(again.statusCode).toBe(429);
    expect(Number(again.headers["retry-after"])).toBeGreaterThan(0);
    const dirty = await app.inject({
      method: "POST",
      url: "/api/public/requests",
      remoteAddress: "5.6.7.8",
      payload: { title: "Song", message: "this is sh1t" },
    });
    expect(dirty.json().error.code).toBe("profanity");
    await as(operator, "POST", "/api/requests/blacklist", { pattern: "Baby Shark" });
    const black = await app.inject({
      method: "POST",
      url: "/api/public/requests",
      remoteAddress: "9.9.9.1",
      payload: { artist: "Pinkfong", title: "Baby Shark" },
    });
    expect(black.json().error.code).toBe("blacklisted");
    const queue = (await as(dj, "GET", "/api/requests?status=pending")).json();
    expect(queue.items[0], JSON.stringify(queue)).toBeTruthy();
    expect(queue.items[0].media?.id).toBe(m.id);
    const approved = await as(dj, "POST", `/api/requests/${req.id}/play-next`);
    expect(approved.statusCode, approved.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "insert_request",
      payload: { target: "play_next", item: { requestId: req.id, mediaId: m.id } },
    });
    expect(
      (await app.inject({ url: `/api/public/requests/${req.id}` })).json().request.status,
    ).toBe("approved");
    // Worker reports the track started → played.
    ctx.sync.onWorkerEvent("track_started", {
      item: {
        uid: "x",
        kind: "request",
        mediaId: m.id,
        requestId: req.id,
        source: "request",
        planId: null,
        title: "",
        artist: "",
      },
      startedAt: new Date().toISOString(),
    });
    expect(
      (await app.inject({ url: `/api/public/requests/${req.id}` })).json().request.status,
    ).toBe("played");
    expect(ctx.repos.history.recent(1)[0]!.source).toBe("request");
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/public/requests",
          remoteAddress: "8.8.8.8",
          payload: { title: "x", website: "spam" },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("keys request cooldowns on the real client IP, ignoring spoofed X-Forwarded-For", async () => {
    ctx.repos.media.upsert({
      path: "/lib/xff.mp3",
      title: "Spoof Test",
      artist: "XFF",
      duration: 200,
      status: "ok",
    });
    const send = (remoteAddress: string, xff: string) =>
      app.inject({
        method: "POST",
        url: "/api/public/requests",
        remoteAddress,
        headers: { "x-forwarded-for": xff },
        payload: { artist: "XFF", title: "Spoof Test" },
      });
    // Direct client (not the local proxy): its own X-Forwarded-For is ignored.
    expect((await send("2.2.2.2", "7.7.7.7")).statusCode).toBe(201);
    expect((await send("2.2.2.2", "8.8.8.8")).statusCode).toBe(429);
    // Through nginx on loopback: the right-most hop nginx appended is the client.
    expect((await send("127.0.0.1", "6.6.6.6, 3.3.3.3")).statusCode).toBe(201);
    expect((await send("127.0.0.1", "1.1.1.1, 3.3.3.3")).statusCode).toBe(429);
  });
});

describe("settings (M1.5)", () => {
  it("validates, audits old/new values and hot-reloads the worker", async () => {
    commands.length = 0;
    const res = await as(admin, "PATCH", "/api/settings", {
      settings: { "live.duckDb": -15, "requests.maxPerHour": 5 },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({
      changed: ["live.duckDb", "requests.maxPerHour"],
      workerReloaded: true,
    });
    expect(commands.map((c) => c.type)).toContain("settings:reload");
    const a = ctx.repos.audit
      .list({ action: "settings.update" })
      .items.find((x) => (x.metadata as { key: string }).key === "live.duckDb")!;
    expect(a.metadata).toMatchObject({ old: -12, new: -15 });
    expect(
      (await as(admin, "PATCH", "/api/settings", { settings: { "live.duckDb": 50 } })).statusCode,
    ).toBe(400);
    expect(
      (await as(admin, "PATCH", "/api/settings", { settings: { "nope.key": 1 } })).statusCode,
    ).toBe(400);
  });

  it("a new loudness target re-gains the analysed library", async () => {
    const { row } = ctx.repos.media.upsert({
      path: "/tmp/gain-test.mp3",
      status: "ok",
      loudness_lufs: -20,
      gain_db: 4,
    });
    const res = await as(admin, "PATCH", "/api/settings", {
      settings: { "audio.targetLufs": -12 },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(ctx.repos.media.get(row.id)!.gain_db).toBe(8);
  });
});

describe("media upload (M2.6)", () => {
  it("accepts audio, rejects disguised files", async () => {
    const mp3 = makeTone(join(env.dir, "up/Upload - Test.mp3"), {
      seconds: 2,
      title: "Uploaded",
      artist: "Tester",
    });
    const boundary = "----radio";
    const body = (name: string, data: Buffer) =>
      Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: audio/mpeg\r\n\r\n`,
        ),
        data,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
    const headers = {
      cookie: operator.cookie,
      "x-csrf-token": operator.csrf,
      "content-type": `multipart/form-data; boundary=${boundary}`,
    };
    const res = await app.inject({
      method: "POST",
      url: "/api/media/upload",
      headers,
      payload: body("Upload - Test.mp3", readFileSync(mp3)),
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().media).toMatchObject({ title: "Uploaded", artist: "Tester", status: "ok" });
    const fake = await app.inject({
      method: "POST",
      url: "/api/media/upload",
      headers,
      payload: body("evil.mp3", Buffer.from("<?php system($_GET['x']); ?>")),
    });
    expect(fake.statusCode).toBe(415);
    const exe = await app.inject({
      method: "POST",
      url: "/api/media/upload",
      headers,
      payload: body("tool.exe", Buffer.from("MZ")),
    });
    expect(exe.statusCode).toBe(415);
    const art = await app.inject({ url: `/api/media/${res.json().media.id}/artwork` });
    expect(art.headers["content-type"]).toMatch(/svg/);

    // S9: waveform peaks for the cue editor, validated, cached and guarded.
    const id = res.json().media.id;
    const wave = await app.inject({
      url: `/api/media/${id}/waveform?points=200`,
      headers: { cookie: operator.cookie },
    });
    expect(wave.statusCode, wave.body).toBe(200);
    const w = wave.json();
    expect(w).toMatchObject({ mediaId: id, points: 200, rate: 8000 });
    expect(w.peaks).toHaveLength(400);
    expect(w.duration).toBeGreaterThan(1.5);
    // A 0.1-amplitude tone peaks around ±13 of 127.
    expect(Math.max(...w.peaks)).toBeGreaterThan(5);
    const again = await app.inject({
      url: `/api/media/${id}/waveform?points=200`,
      headers: { cookie: operator.cookie },
    });
    expect(again.json().peaks).toEqual(w.peaks);
    const tooMany = await app.inject({
      url: `/api/media/${id}/waveform?points=99999`,
      headers: { cookie: operator.cookie },
    });
    expect(tooMany.statusCode).toBe(400);
    expect((await app.inject({ url: `/api/media/${id}/waveform` })).statusCode).toBe(401);
  });
});

describe("public API (M11.2/M11.4)", () => {
  it("now-playing shows a news bulletin's own artist and title", async () => {
    const saved = ctx.worker.lastState;
    try {
      const state = structuredClone(saved)!;
      state.nowPlaying = {
        ...state.nowPlaying!,
        kind: "news",
        title: "Nieuws 12:00",
        artist: "ANP",
      };
      state.queue = [
        { ...state.queue[0]!, kind: "news", title: "Nieuws 13:00", artist: "ANP" },
        { ...state.queue[0]!, kind: "news", title: "", artist: "" },
      ];
      ctx.worker.lastState = state;
      const np = (await app.inject({ url: "/api/public/now-playing" })).json();
      expect(np.nowPlaying).toMatchObject({ title: "Nieuws 12:00", artist: "ANP", kind: "news" });
      expect(np.next).toEqual([
        { title: "Nieuws 13:00", artist: "ANP", kind: "news" },
        { title: "News", artist: "", kind: "news" },
      ]);
    } finally {
      ctx.worker.lastState = saved;
    }
  });

  it("now-playing, schedule and history are public and CORS-enabled", async () => {
    const np = await app.inject({ url: "/api/public/now-playing" });
    expect(np.statusCode).toBe(200);
    expect(np.json()).toMatchObject({
      nowPlaying: { title: "Song", artist: "Band" },
      streams: { mounts: expect.any(Array) },
    });
    const sched = await app.inject({ url: "/api/public/schedule" });
    expect(sched.json().hours).toHaveLength(24);
    expect((await app.inject({ url: "/api/public/history" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/public/stats" })).statusCode).toBe(401);
    const key = (
      await as(admin, "POST", "/api/admin/api-keys", { name: "partner", scopes: ["public:stats"] })
    ).json();
    expect(
      (await app.inject({ url: "/api/public/stats", headers: { "x-api-key": key.key } })).json(),
    ).toHaveProperty("listeners");
  });
});

describe("events (M6.5)", () => {
  it("creates and starts a playlist event with a priority", async () => {
    const pl = ctx.repos.playlists.getByName("Jingles")!;
    const m = ctx.repos.media.upsert({
      path: "/lib/ev.mp3",
      title: "Ev",
      artist: "E",
      duration: 30,
      status: "ok",
    }).row;
    ctx.repos.playlists.addItems(pl.id, [m.id]);
    const created = await as(operator, "POST", "/api/events", {
      title: "Special",
      type: "playlist",
      startAt: new Date(Date.now() + 3_600_000).toISOString(),
      endAt: new Date(Date.now() + 7_200_000).toISOString(),
      priority: 8,
      playlistId: pl.id,
    });
    expect(created.statusCode, created.body).toBe(201);
    const started = await as(operator, "POST", `/api/events/${created.json().event.id}/start`);
    expect(started.statusCode, started.body).toBe(200);
    expect(commands.at(-1)).toMatchObject({
      type: "event:start",
      payload: { priority: 8, title: "Special" },
    });
    expect(started.json().event.status).toBe("active");
  });
});

describe("stats export", () => {
  it("exports CSV with formula injection neutralized", async () => {
    const m = ctx.repos.media.upsert({
      path: "/lib/csv.mp3",
      title: "=HYPERLINK(1)",
      artist: "A,B",
      duration: 10,
      status: "ok",
    }).row;
    ctx.repos.history.start({
      mediaId: m.id,
      planId: null,
      startedAt: new Date().toISOString(),
      source: "automation",
    });
    const res = await as(operator, "GET", "/api/stats/export?type=history");
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.body).toContain("'=HYPERLINK(1)");
    expect(res.body).toContain('"A,B"');
  });

  it("S13 summarises plays, unique tracks/artists, listeners and live sessions", async () => {
    const since = new Date(Date.now() - 60_000).toISOString();
    const before = (await as(operator, "GET", `/api/stats/summary?since=${since}`)).json();
    const a = ctx.repos.media.upsert({
      path: "/lib/s1.mp3",
      title: "S1",
      artist: "Sum A",
      duration: 10,
      status: "ok",
    }).row;
    const b = ctx.repos.media.upsert({
      path: "/lib/s2.mp3",
      title: "S2",
      artist: "Sum B",
      duration: 10,
      status: "ok",
    }).row;
    for (const m of [a, a, b])
      ctx.repos.history.start({
        mediaId: m.id,
        planId: null,
        startedAt: new Date().toISOString(),
        source: "automation",
      });
    const now = new Date().toISOString();
    ctx.repos.listeners.record(now, [
      { mount: "/a", listeners: 3 },
      { mount: "/b", listeners: 5 },
    ]);
    const res = await as(operator, "GET", `/api/stats/summary?since=${since}`);
    expect(res.statusCode, res.body).toBe(200);
    const s = res.json();
    expect(s.plays - before.plays).toBe(3);
    expect(s.uniqueTracks - before.uniqueTracks).toBe(2);
    expect(s.uniqueArtists - before.uniqueArtists).toBe(2);
    expect(s.peakListeners).toBeGreaterThanOrEqual(8);
    expect(s.averageListeners).toBeGreaterThan(0);
    expect(typeof s.listeningNow).toBe("number");
    expect(typeof s.liveSessions).toBe("number");
  });
});

describe("S10 recording range requests", () => {
  it("serves byte ranges, suffix ranges and 416 past the end", async () => {
    const path = join(env.dir, "rec-range.flac");
    writeFileSync(path, Buffer.from(Array.from({ length: 100 }, (_, i) => i)));
    const s = ctx.repos.live.start({ userId: null, mode: "duck", recordedPath: path });
    const url = `/api/live/recordings/${s.id}`;

    const full = await as(admin, "GET", url);
    expect(full.statusCode).toBe(200);
    expect(full.headers["accept-ranges"]).toBe("bytes");
    expect(full.rawPayload.length).toBe(100);

    const part = await app.inject({
      method: "GET",
      url,
      headers: { cookie: admin.cookie, range: "bytes=10-19" },
    });
    expect(part.statusCode).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 10-19/100");
    expect([...part.rawPayload]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

    const tail = await app.inject({
      method: "GET",
      url,
      headers: { cookie: admin.cookie, range: "bytes=-5" },
    });
    expect(tail.statusCode).toBe(206);
    expect(tail.headers["content-range"]).toBe("bytes 95-99/100");

    const past = await app.inject({
      method: "GET",
      url,
      headers: { cookie: admin.cookie, range: "bytes=200-" },
    });
    expect(past.statusCode).toBe(416);
    expect(past.headers["content-range"]).toBe("bytes */100");
  });
});

describe("WebSocket (M6.2)", () => {
  it("delivers bus events to an authenticated client in < 200 ms", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: admin.cookie } });
    const msgs: { type: string }[] = [];
    ws.on("message", (d) => msgs.push(JSON.parse(String(d))));
    await new Promise((r) => ws.once("open", r));
    await new Promise((r) => setTimeout(r, 100));
    expect(msgs[0]).toMatchObject({ type: "hello", data: { authenticated: true } });
    const t0 = Date.now();
    ctx.sync.onWorkerEvent("now_playing", { title: "Live update" });
    while (!msgs.some((m) => m.type === "playout:now-playing") && Date.now() - t0 < 1000)
      await new Promise((r) => setTimeout(r, 5));
    expect(Date.now() - t0).toBeLessThan(200);
    ws.close();
    const anon = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const first = await new Promise<{ data: { authenticated: boolean; channels: string[] } }>((r) =>
      anon.once("message", (d) => r(JSON.parse(String(d)))),
    );
    expect(first.data).toMatchObject({ authenticated: false, channels: [] });
    // Anonymous sockets get a redacted now-playing (title and artist only); a news bulletin
    // shows its own tags, or "News" when it has none.
    const anonMsgs: { type: string; data: unknown }[] = [];
    anon.on("message", (d) => anonMsgs.push(JSON.parse(String(d))));
    ctx.sync.onWorkerEvent("now_playing", { title: "Song", artist: "Band", kind: "music" });
    ctx.sync.onWorkerEvent("now_playing", { title: "Bulletin 12:00", artist: "ANP", kind: "news" });
    ctx.sync.onWorkerEvent("now_playing", { title: "", artist: "", kind: "news" });
    const t1 = Date.now();
    while (anonMsgs.length < 3 && Date.now() - t1 < 1000)
      await new Promise((r) => setTimeout(r, 5));
    expect(anonMsgs).toEqual([
      { type: "public:now-playing", data: { title: "Song", artist: "Band" } },
      { type: "public:now-playing", data: { title: "Bulletin 12:00", artist: "ANP" } },
      { type: "public:now-playing", data: { title: "News", artist: "" } },
    ]);
    anon.close();
  });
});

describe("app tokens (remote-control app)", () => {
  // dj1's password was changed by the password-reset test above.
  const DJ_PW = "brand-new-pass-1";
  let tokenIp = 0;
  /** POST /api/auth/token from a fresh client address (the route is rate limited per IP). */
  function token(payload: Record<string, unknown>) {
    tokenIp += 1;
    return app.inject({
      method: "POST",
      url: "/api/auth/token",
      remoteAddress: `10.9.${Math.floor(tokenIp / 250)}.${tokenIp % 250}`,
      payload,
    });
  }
  const bearer = (accessToken: string, method: "GET" | "POST" | "DELETE", url: string) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${accessToken}` } });

  it("password grant: bearer token acts as the user, with RBAC and without CSRF", async () => {
    const res = await token({
      grantType: "password",
      login: "op1",
      password: "password-12345",
      deviceName: "Pixel 9",
      platform: "android",
      appVersion: "1.0.0",
    });
    expect(res.statusCode, res.body).toBe(200);
    const t = res.json();
    expect(t).toMatchObject({
      tokenType: "Bearer",
      expiresIn: 3600,
      refreshExpiresIn: 90 * 86_400,
      user: { username: "op1", role: "operator" },
    });
    expect(t.accessToken).toMatch(/^rat_/);
    expect(t.refreshToken).toMatch(/^rrt_/);
    expect(t.user).not.toHaveProperty("password_hash");
    // Stored hashed only.
    const row = ctx.repos.devices.get(t.deviceId)!;
    expect(row.access_hash).toBe(sha256(t.accessToken));
    expect(JSON.stringify(row)).not.toContain(t.accessToken);

    expect((await bearer(t.accessToken, "GET", "/api/auth/me")).json().user.username).toBe("op1");
    expect((await bearer(t.accessToken, "GET", "/api/playout/state")).statusCode).toBe(200);
    const before = commands.length;
    expect((await bearer(t.accessToken, "POST", "/api/playout/skip")).statusCode).toBe(200);
    expect(commands.slice(before).some((c) => c.type === "skip")).toBe(true);
    expect((await bearer(t.accessToken, "GET", "/api/admin/users")).statusCode).toBe(403);
    // Audited with the device id.
    const entry = ctx.repos.audit
      .list({ action: "playout.skip" })
      .items.find((a) => (a.metadata as { deviceId?: number } | null)?.deviceId === t.deviceId);
    expect(entry).toBeTruthy();
  });

  it("rejects unknown, malformed and wrong-credential requests clearly", async () => {
    const bad = await bearer("rat_not-a-real-token", "GET", "/api/auth/me");
    expect(bad.statusCode).toBe(401);
    expect(bad.json().error.code).toBe("invalid_token");
    expect(
      (await token({ grantType: "password", login: "op1", password: "nope" })).statusCode,
    ).toBe(401);
    expect((await token({ grantType: "magic" })).statusCode).toBe(400);
    expect(
      ctx.repos.audit.list({ action: "auth.token_failed" }).items.length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("refresh rotates both tokens; reusing an old refresh token signs the device out", async () => {
    const first = (await token({ grantType: "password", login: "dj1", password: DJ_PW })).json();
    const second = (
      await token({ grantType: "refresh_token", refreshToken: first.refreshToken })
    ).json();
    expect(second.deviceId).toBe(first.deviceId);
    expect(second.accessToken).not.toBe(first.accessToken);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect((await bearer(first.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
    expect((await bearer(second.accessToken, "GET", "/api/auth/me")).statusCode).toBe(200);

    // The old refresh token shows up again → copied → revoke the device.
    const reuse = await token({ grantType: "refresh_token", refreshToken: first.refreshToken });
    expect(reuse.statusCode).toBe(401);
    expect(reuse.json().error.code).toBe("token_reused");
    expect((await bearer(second.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
    expect(
      (await token({ grantType: "refresh_token", refreshToken: second.refreshToken })).statusCode,
    ).toBe(401);
    expect(ctx.repos.devices.get(first.deviceId)!.revoked_reason).toBe("refresh_token_reused");
    expect(ctx.repos.alerts.list({}).items.some((a) => a.type === "app_token_reused")).toBe(true);
  });

  it("pairs a device with a one-time code from the web console", async () => {
    const pair = await as(operator, "POST", "/api/auth/devices/pair", { name: "Studio tablet" });
    expect(pair.statusCode, pair.body).toBe(201);
    const p = pair.json();
    expect(p.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(JSON.parse(p.qr)).toMatchObject({ type: "radio-remote-pairing", v: 1, code: p.code });
    // Typed by hand: lower case, no dash.
    const res = await token({
      grantType: "pairing_code",
      code: p.code.replace("-", "").toLowerCase(),
      platform: "android",
    });
    expect(res.statusCode, res.body).toBe(200);
    const t = res.json();
    expect(t).toMatchObject({ deviceId: p.deviceId, user: { username: "op1" } });
    expect(ctx.repos.devices.get(p.deviceId)!.name).toBe("Studio tablet");
    // Single use.
    expect((await token({ grantType: "pairing_code", code: p.code })).statusCode).toBe(400);
    // A device cannot mint pairing codes for more devices.
    const fromDevice = await app.inject({
      method: "POST",
      url: "/api/auth/devices/pair",
      headers: { authorization: `Bearer ${t.accessToken}` },
      payload: {},
    });
    expect(fromDevice.statusCode).toBe(403);
    // Listed for the owner, marked as the calling device.
    const list = (await bearer(t.accessToken, "GET", "/api/auth/devices")).json();
    expect(list.items.find((d: { id: number }) => d.id === p.deviceId)).toMatchObject({
      status: "active",
      current: true,
      platform: "android",
    });
    // Signing it out from the console kills its tokens.
    expect((await as(operator, "DELETE", `/api/auth/devices/${p.deviceId}`)).statusCode).toBe(200);
    expect((await bearer(t.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
  });

  it("users cannot remove other users' devices; admins can see and remove all", async () => {
    const t = (await token({ grantType: "password", login: "dj1", password: DJ_PW })).json();
    expect((await as(operator, "DELETE", `/api/auth/devices/${t.deviceId}`)).statusCode).toBe(404);
    const all = (await as(admin, "GET", "/api/admin/devices")).json();
    expect(
      all.items.some(
        (d: { id: number; username: string }) => d.id === t.deviceId && d.username === "dj1",
      ),
    ).toBe(true);
    expect((await as(admin, "DELETE", `/api/auth/devices/${t.deviceId}`)).statusCode).toBe(200);
    expect(ctx.repos.devices.get(t.deviceId)!.revoked_reason).toBe("removed_by_admin");
  });

  it("app sign-out works with the access token or with only the refresh token", async () => {
    const a = (await token({ grantType: "password", login: "dj1", password: DJ_PW })).json();
    expect((await bearer(a.accessToken, "POST", "/api/auth/token/revoke")).statusCode).toBe(200);
    expect((await bearer(a.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
    const b = (await token({ grantType: "password", login: "dj1", password: DJ_PW })).json();
    const revoke = await app.inject({
      method: "POST",
      url: "/api/auth/token/revoke",
      payload: { refreshToken: b.refreshToken },
    });
    expect(revoke.statusCode).toBe(200);
    expect(
      (await token({ grantType: "refresh_token", refreshToken: b.refreshToken })).statusCode,
    ).toBe(401);
    // Unknown token: still OK (never reveals whether a token existed).
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/auth/token/revoke",
          payload: { refreshToken: "rrt_unknown-token" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("a password set by an admin signs all of that user's devices out", async () => {
    const t = (await token({ grantType: "password", login: "dj1", password: DJ_PW })).json();
    const dj1 = ctx.repos.users.findByLogin("dj1")!;
    expect(
      (await as(admin, "PATCH", `/api/admin/users/${dj1.id}`, { password: "password-67890" }))
        .statusCode,
    ).toBe(200);
    expect((await bearer(t.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
    expect(ctx.repos.devices.get(t.deviceId)!.revoked_reason).toBe("password_set_by_admin");
    await as(admin, "PATCH", `/api/admin/users/${dj1.id}`, { password: DJ_PW });
  });

  it("enforces the per-user device limit and the app-access switch", async () => {
    const u = ctx.repos.users.findByLogin("op1")!;
    ctx.repos.devices.revokeAllForUser(u.id, "test_reset");
    const max = ctx.config.users.appTokens.maxDevicesPerUser;
    for (let i = 0; i < max; i += 1)
      await ctx.devices.signIn({ login: "op1", password: "password-12345", ip: "10.0.0.1" });
    const over = await token({ grantType: "password", login: "op1", password: "password-12345" });
    expect(over.statusCode).toBe(409);
    expect(over.json().error.code).toBe("too_many_devices");
    ctx.repos.devices.revokeAllForUser(u.id, "test_reset");

    const t = (
      await token({ grantType: "password", login: "op1", password: "password-12345" })
    ).json();
    ctx.config.users.appTokens.enabled = false;
    try {
      const off = await token({ grantType: "password", login: "op1", password: "password-12345" });
      expect(off.statusCode).toBe(403);
      expect(off.json().error.code).toBe("app_access_disabled");
      expect((await bearer(t.accessToken, "GET", "/api/auth/me")).statusCode).toBe(401);
    } finally {
      ctx.config.users.appTokens.enabled = true;
    }
  });

  it("expired access tokens are refused; the refresh token still works", async () => {
    const t = (
      await token({ grantType: "password", login: "op1", password: "password-12345" })
    ).json();
    ctx.repos.db
      .prepare("UPDATE device_grants SET access_expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), t.deviceId);
    expect((await bearer(t.accessToken, "GET", "/api/auth/me")).json().error.code).toBe(
      "invalid_token",
    );
    const r = await token({ grantType: "refresh_token", refreshToken: t.refreshToken });
    expect(r.statusCode).toBe(200);
    expect((await bearer(r.json().accessToken, "GET", "/api/auth/me")).statusCode).toBe(200);
  });

  it("authenticates the WebSocket with the bearer header", async () => {
    const t = (
      await token({ grantType: "password", login: "op1", password: "password-12345" })
    ).json();
    if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { authorization: `Bearer ${t.accessToken}` },
    });
    const hello = await new Promise<{
      type: string;
      data: { authenticated: boolean; channels: string[] };
    }>((r) => ws.once("message", (d) => r(JSON.parse(String(d)))));
    expect(hello).toMatchObject({ type: "hello", data: { authenticated: true } });
    expect(hello.data.channels).toContain("playout");
    ws.close();
  });

  it("documents the bearer scheme and token endpoints in OpenAPI", async () => {
    const doc = (await app.inject({ url: "/api/docs" })).json();
    expect(doc.components.securitySchemes.appToken).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(doc.paths["/api/auth/token"].post.security).toEqual([]);
    expect(doc.paths["/api/auth/devices/pair"]).toBeTruthy();
  });

  it("refuses app builds below the minimum; clients without a build number are unaffected", async () => {
    const t = (
      await token({ grantType: "password", login: "op1", password: "password-12345" })
    ).json();
    ctx.config.users.appTokens.minAppVersionCode = 5;
    try {
      const old = await token({
        grantType: "refresh_token",
        refreshToken: t.refreshToken,
        appVersionCode: 4,
      });
      expect(old.statusCode).toBe(426);
      expect(old.json().error.code).toBe("app_upgrade_required");
      const signIn = await token({
        grantType: "password",
        login: "op1",
        password: "password-12345",
        appVersionCode: 4,
      });
      expect(signIn.json().error.code).toBe("app_upgrade_required");
      // The refused refresh did not rotate the token, so a current build can still use it.
      const ok = await token({
        grantType: "refresh_token",
        refreshToken: t.refreshToken,
        appVersionCode: 5,
      });
      expect(ok.statusCode).toBe(200);
      const legacy = await token({
        grantType: "refresh_token",
        refreshToken: ok.json().refreshToken,
      });
      expect(legacy.statusCode).toBe(200);
    } finally {
      ctx.config.users.appTokens.minAppVersionCode = 0;
    }
  });

  it("publishes the latest app build per channel", async () => {
    const empty = (await app.inject({ url: "/api/app/version" })).json();
    expect(empty).toMatchObject({ channel: "stable", minVersionCode: 0, latestVersionCode: null });
    const releases = ctx.config.users.appTokens.releases;
    releases.stable = { versionCode: 3, versionName: "1.0.2", apkUrl: "https://x.test/a.apk" };
    releases.beta = { versionCode: 2, versionName: "1.0.1-beta", apkUrl: "https://x.test/b.apk" };
    try {
      expect((await app.inject({ url: "/api/app/version" })).json()).toMatchObject({
        latestVersionCode: 3,
        apkUrl: "https://x.test/a.apk",
      });
      // An older beta loses to a newer stable build.
      expect(
        (await app.inject({ url: "/api/app/version?channel=beta" })).json().latestVersionName,
      ).toBe("1.0.2");
      releases.beta.versionCode = 4;
      expect(
        (await app.inject({ url: "/api/app/version?channel=beta" })).json().latestVersionCode,
      ).toBe(4);
      expect((await app.inject({ url: "/api/app/version?channel=nightly" })).statusCode).toBe(400);
    } finally {
      delete releases.stable;
      delete releases.beta;
    }
  });
});

describe("readiness (M12.6)", () => {
  it("fails while the worker is down and recovers when it comes back", async () => {
    const port = fake.port;
    await fake.close();
    const t0 = Date.now();
    while (ctx.worker.connected && Date.now() - t0 < 5000)
      await new Promise((r) => setTimeout(r, 50));
    const down = await app.inject({ url: "/api/ready" });
    expect(down.statusCode).toBe(503);
    expect(down.json()).toMatchObject({ status: "not_ready", checks: { worker: { ok: false } } });
    fake = new ProtocolServer((type, payload) => {
      commands.push({ type, payload });
      return fakeState();
    });
    await fake.listen({ port });
    const t1 = Date.now();
    while (!ctx.worker.connected && Date.now() - t1 < 15_000)
      await new Promise((r) => setTimeout(r, 100));
    const up = await app.inject({ url: "/api/ready" });
    expect(up.statusCode).toBe(200);
    expect(up.json().checks.worker.ok).toBe(true);
  }, 30_000);
});

describe("S11 last active admin", () => {
  it("never lets two admins demote each other at once", async () => {
    const pw = "admin2-password-123";
    const b = ctx.repos.users.create({
      username: "admin2",
      email: "admin2@example.org",
      role: "admin",
      passwordHash: await hashPassword(pw),
    });
    const a = ctx.repos.users.findByLogin("admin")!;
    // Any other active admins from earlier tests would hide the race.
    const others = ctx.repos.users
      .list()
      .filter((u) => u.role === "admin" && u.is_active && u.id !== a.id && u.id !== b.id);
    others.forEach((u) => ctx.repos.users.update(u.id, { is_active: false }));
    const bSession = await login("admin2", pw);
    // A password forces the await (hashing) that used to sit between the check and the write.
    const [r1, r2] = await Promise.all([
      as(admin, "PATCH", `/api/admin/users/${b.id}`, {
        role: "dj",
        password: "new-password-12345",
      }),
      as(bSession, "PATCH", `/api/admin/users/${a.id}`, {
        role: "dj",
        password: "new-password-12345",
      }),
    ]);
    const codes = [r1.statusCode, r2.statusCode].sort();
    expect(codes, `${r1.body} ${r2.body}`).toEqual([200, 409]);
    const refused = r1.statusCode === 409 ? r1 : r2;
    expect(refused.json().error.code).toBe("last_admin");
    const activeAdmins = ctx.repos.users.list().filter((u) => u.role === "admin" && u.is_active);
    expect(activeAdmins).toHaveLength(1);

    // Restore the main admin for any later test.
    ctx.repos.users.update(a.id, {
      role: "admin",
      is_active: true,
      password_hash: await hashPassword("admin-password-123"),
    });
    ctx.repos.users.update(b.id, { is_active: false });
    others.forEach((u) => ctx.repos.users.update(u.id, { is_active: true }));
    admin = await login("admin", "admin-password-123");
  });
});

describe("password change from the admin app", () => {
  let ip = 0;
  const signIn = async (deviceName: string) => {
    ip += 1;
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/token",
      remoteAddress: `10.20.0.${ip}`,
      payload: { grantType: "password", login: "op1", password: "password-12345", deviceName },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json().accessToken as string;
  };
  const call = (accessToken: string, method: "GET" | "POST", url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      payload: payload as never,
      headers: { authorization: `Bearer ${accessToken}` },
    });

  it("keeps the device that changed it and signs the others out", async () => {
    const phone = await signIn("Phone");
    const tablet = await signIn("Tablet");
    const changed = await call(phone, "POST", "/api/auth/password/change", {
      current: "password-12345",
      next: "changed-from-app-1",
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await call(phone, "GET", "/api/auth/devices")).statusCode).toBe(200);
    expect((await call(tablet, "GET", "/api/auth/devices")).statusCode).toBe(401);
    // Put op1 back for any later test.
    const back = await call(phone, "POST", "/api/auth/password/change", {
      current: "changed-from-app-1",
      next: "password-12345",
    });
    expect(back.statusCode).toBe(200);
  });
});
