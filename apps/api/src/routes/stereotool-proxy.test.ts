import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import WebSocket, { WebSocketServer } from "ws";
import { hashPassword } from "@radio/db";
import { createContext, type AppContext } from "../context.js";
import { buildServer } from "../server.js";
import { createTestEnv, type TestEnv } from "../test-utils.js";
import {
  SHIM_JS,
  inferContentType,
  rewriteCss,
  rewriteHtml,
  rewriteLocation,
  rewriteSetCookie,
  upstreamRequestHeaders,
} from "./stereotool-proxy.js";

describe("Stereo Tool proxy rewriting", () => {
  it("moves root-relative URLs in HTML under the prefix and injects the shim first", () => {
    const out = rewriteHtml(
      `<html><head><link href="/a.css"><script src='/app.js'></script></head>` +
        `<body><a href=/page>p</a><a href="//cdn.example/x">c</a><a href="rel.html">r</a>` +
        `<a href="/stereotool/ok">k</a><form action="/set"></form></body></html>`,
    );
    expect(out).toContain(
      `<head><script src="/stereotool/__console/shim.js"></script><link href="/stereotool/a.css">`,
    );
    expect(out).toContain(`src='/stereotool/app.js'`);
    expect(out).toContain(`href=/stereotool/page`);
    expect(out).toContain(`href="//cdn.example/x"`);
    expect(out).toContain(`href="rel.html"`);
    expect(out).toContain(`href="/stereotool/ok"`);
    expect(out).toContain(`action="/stereotool/set"`);
  });

  it("rewrites CSS url() and @import", () => {
    expect(rewriteCss(`a{background:url(/bg.png)} b{x:url("/f.woff")} @import "/x.css";`)).toBe(
      `a{background:url(/stereotool/bg.png)} b{x:url("/stereotool/f.woff")} @import "/stereotool/x.css";`,
    );
  });

  it("rewrites redirects and cookie paths", () => {
    expect(rewriteLocation("/page", 10000)).toBe("/stereotool/page");
    expect(rewriteLocation("http://127.0.0.1:10000/x?y=1", 10000)).toBe("/stereotool/x?y=1");
    expect(rewriteLocation("https://elsewhere.example/", 10000)).toBe("https://elsewhere.example/");
    expect(rewriteSetCookie("sid=1; Path=/; Domain=127.0.0.1; HttpOnly")).toBe(
      "sid=1; Path=/stereotool/; HttpOnly",
    );
  });

  it("shim moves runtime requests under the prefix (wss on an https console)", () => {
    const calls: string[] = [];
    class FakeWS {
      static OPEN = 1;
      constructor(url: string) {
        calls.push(`ws ${url}`);
      }
    }
    class FakeES {
      constructor(url: string) {
        calls.push(`es ${url}`);
      }
    }
    class FakeXHR {
      open(method: string, url: string) {
        calls.push(`xhr ${method} ${url}`);
      }
    }
    const win: Record<string, unknown> = {
      location: {
        href: "https://radio.example/stereotool/",
        host: "radio.example",
        protocol: "https:",
      },
      fetch: (i: unknown) => calls.push(`fetch ${i instanceof Request ? i.url : String(i)}`),
      XMLHttpRequest: FakeXHR,
      WebSocket: FakeWS,
      EventSource: FakeES,
      URL,
      Request,
    };
    win.window = win;
    runInNewContext(SHIM_JS, win);
    const w = win as unknown as {
      fetch(i: unknown): void;
      XMLHttpRequest: typeof FakeXHR;
      WebSocket: typeof FakeWS;
      EventSource: typeof FakeES;
    };
    w.fetch("/api/values");
    w.fetch("data.json");
    w.fetch("https://other.example/x");
    w.fetch(new Request("https://radio.example/save", { method: "POST" }));
    new w.XMLHttpRequest().open("GET", "/settings?id=-1");
    const socket = new w.WebSocket("ws://radio.example/live");
    new w.WebSocket("/stereotool/already");
    new w.EventSource("/events");
    expect(calls).toEqual([
      "fetch https://radio.example/stereotool/api/values",
      "fetch https://radio.example/stereotool/data.json",
      "fetch https://other.example/x",
      "fetch https://radio.example/stereotool/save",
      "xhr GET https://radio.example/stereotool/settings?id=-1",
      "ws wss://radio.example/stereotool/live",
      "ws wss://radio.example/stereotool/already",
      "es https://radio.example/stereotool/events",
    ]);
    expect(socket).toBeInstanceOf(w.WebSocket);
    expect(w.WebSocket.OPEN).toBe(1);
  });

  it("infers a missing content type from the path", () => {
    expect(inferContentType("/")).toContain("text/html");
    expect(inferContentType("/page/?a=1")).toContain("text/html");
    expect(inferContentType("/js/app-min.js?x")).toContain("javascript");
    expect(inferContentType("/css/styles.css")).toContain("text/css");
    expect(inferContentType("/update0")).toBe("");
  });

  it("does not forward the console's cookies or proxy headers", () => {
    const h = upstreamRequestHeaders(
      {
        host: "radio.example",
        cookie: "radio_session=secret; radio_csrf=t; st=1",
        "x-csrf-token": "t",
        "x-forwarded-for": "1.2.3.4",
        origin: "https://radio.example",
        referer: "https://radio.example/stereotool/page?a=1",
      } as IncomingHttpHeaders,
      10000,
    );
    expect(h).toMatchObject({
      host: "127.0.0.1:10000",
      cookie: "st=1",
      origin: "http://127.0.0.1:10000",
      referer: "http://127.0.0.1:10000/page?a=1",
      "accept-encoding": "identity",
    });
    expect(h["x-csrf-token"]).toBeUndefined();
    expect(h["x-forwarded-for"]).toBeUndefined();
  });
});

describe("Stereo Tool proxy (end to end)", () => {
  let env: TestEnv;
  let ctx: AppContext;
  let app: FastifyInstance;
  let upstream: Server;
  let wss: WebSocketServer;
  let seen: { method: string; url: string; headers: IncomingHttpHeaders; body: string }[] = [];
  let admin: string;
  let dj: string;

  const login = async (username: string, password: string) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { login: username, password },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.cookies.map((c) => `${c.name}=${c.value}`).join("; ");
  };

  beforeAll(async () => {
    upstream = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        seen.push({ method: req.method!, url: req.url!, headers: req.headers, body });
        if (req.url === "/") {
          // Like the real Stereo Tool: pre-gzipped, empty Content-Type, whatever was asked.
          res.writeHead(200, {
            "content-type": "",
            "content-encoding": "gzip",
            "x-frame-options": "DENY",
            "set-cookie": "sid=1; Path=/",
          });
          res.end(
            gzipSync(`<html><head></head><body><script src="/app.js"></script></body></html>`),
          );
        } else if (req.url === "/style.css") {
          res.writeHead(200, { "content-type": "text/css" });
          res.end(`body{background:url(/bg.png)}`);
        } else if (req.url === "/redir") {
          res.writeHead(302, { location: "/page" });
          res.end();
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ method: req.method, url: req.url, body }));
        }
      });
    });
    wss = new WebSocketServer({ server: upstream });
    wss.on("connection", (ws, req) =>
      ws.on("message", (d, binary) => ws.send(binary ? d : `${req.url}:${String(d)}`, { binary })),
    );
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
    const port = (upstream.address() as { port: number }).port;

    env = await createTestEnv({ admin: true });
    const preset = join(env.dir, "station.sts");
    writeFileSync(
      preset,
      `[Stereo Tool Configuration]\r\nEnable web interface=1\r\nPort=${port}\r\nWhitelist=127.0.0.1\r\n`,
    );
    env.config.stereotool.enabled = true;
    env.config.stereotool.preset = preset;
    env.repos.db.close();
    ctx = await createContext(env.config, {
      log: () => {},
      workerEndpoint: { port: 1 },
      fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });
    app = await buildServer(ctx, { webDist: "/nonexistent" });
    ctx.repos.users.create({
      username: "dj1",
      email: "dj1@example.org",
      role: "dj",
      passwordHash: await hashPassword("password-12345"),
    });
    admin = await login("admin", "admin-password-123");
    dj = await login("dj1", "password-12345");
  }, 30_000);

  afterAll(async () => {
    await app?.close();
    await ctx?.close();
    wss?.close();
    upstream?.close();
    env?.cleanup();
  });

  it("is for admins only", async () => {
    expect((await app.inject({ method: "GET", url: "/stereotool/" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "GET", url: "/stereotool/", headers: { cookie: dj } }))
        .statusCode,
    ).toBe(403);
  });

  it("serves the interface rewritten, frameable by the console, without console cookies", async () => {
    seen = [];
    const res = await app.inject({
      method: "GET",
      url: "/stereotool/",
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(res.headers["set-cookie"]).toEqual(["sid=1; Path=/stereotool/"]);
    expect(res.body).toContain(`<script src="/stereotool/__console/shim.js"></script>`);
    expect(res.body).toContain(`<script src="/stereotool/app.js">`);
    expect(seen[0]!.url).toBe("/");
    expect(seen[0]!.headers.cookie).toBeUndefined();

    const css = await app.inject({
      method: "GET",
      url: "/stereotool/style.css",
      headers: { cookie: admin },
    });
    expect(css.body).toBe(`body{background:url(/stereotool/bg.png)}`);

    const shim = await app.inject({
      method: "GET",
      url: "/stereotool/__console/shim.js",
      headers: { cookie: admin },
    });
    expect(shim.headers["content-type"]).toContain("javascript");

    const redir = await app.inject({
      method: "GET",
      url: "/stereotool/redir",
      headers: { cookie: admin },
    });
    expect(redir.statusCode).toBe(302);
    expect(redir.headers.location).toBe("/stereotool/page");

    const bare = await app.inject({
      method: "GET",
      url: "/stereotool",
      headers: { cookie: admin },
    });
    expect(bare.headers.location).toBe("/stereotool/");
  });

  it("passes same-origin POSTs through untouched, refuses cross-origin ones", async () => {
    const ok = await app.inject({
      method: "POST",
      url: "/stereotool/set?x=1",
      headers: {
        cookie: admin,
        host: "radio.example",
        origin: "https://radio.example",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: "a=1&b=2",
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toEqual({ method: "POST", url: "/set?x=1", body: "a=1&b=2" });

    const cross = await app.inject({
      method: "POST",
      url: "/stereotool/set",
      headers: { cookie: admin, host: "radio.example", origin: "https://evil.example" },
      payload: "a=1",
    });
    expect(cross.statusCode).toBe(403);

    // Behind a TLS proxy that rewrites Host: the browser's Sec-Fetch-Site decides.
    const proxied = await app.inject({
      method: "POST",
      url: "/stereotool/update0/",
      headers: {
        cookie: admin,
        host: "192.168.0.158",
        origin: "https://radio.example",
        "sec-fetch-site": "same-origin",
      },
      payload: "x",
    });
    expect(proxied.statusCode, proxied.body).toBe(200);
    const crossSite = await app.inject({
      method: "POST",
      url: "/stereotool/update0/",
      headers: { cookie: admin, "sec-fetch-site": "cross-site" },
      payload: "x",
    });
    expect(crossSite.statusCode).toBe(403);
  });

  it("relays WebSockets", async () => {
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as { port: number }).port;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/stereotool/live?id=1`, {
      headers: { cookie: admin },
    });
    ws.on("open", () => ws.send("hello"));
    const reply = await new Promise<string>((resolve, reject) => {
      ws.once("message", (d) => resolve(String(d)));
      ws.once("error", reject);
    });
    expect(reply).toBe("/live?id=1:hello");
    ws.close();

    const anon = new WebSocket(`ws://127.0.0.1:${port}/stereotool/live`);
    const status = await new Promise<number>((resolve) => {
      anon.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      anon.once("open", () => resolve(101));
    });
    expect(status).toBe(401);
  });

  it("explains when Stereo Tool is not reachable", async () => {
    await new Promise<void>((r) => {
      wss.close();
      upstream.closeAllConnections();
      upstream.close(() => r());
    });
    const res = await app.inject({
      method: "GET",
      url: "/stereotool/",
      headers: { cookie: admin },
    });
    expect(res.statusCode).toBe(502);
    expect(res.body).toContain("127.0.0.1");
  });
});
