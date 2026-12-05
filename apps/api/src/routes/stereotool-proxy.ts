/**
 * Stereo Tool's built-in web interface through the console: /stereotool/* → the Stereo Tool
 * web server on 127.0.0.1:<port from the preset>. It runs over the console's own origin, so
 * it works over HTTPS and behind the console login (settings:manage); Stereo Tool's port
 * never has to be reachable from outside.
 *
 * Stereo Tool expects to live at "/". Root-relative URLs are moved under the prefix in HTML
 * and CSS, and a small script (SHIM_JS) does the same for fetch / XHR / WebSocket /
 * EventSource at runtime. URLs a script builds for elements it creates are not caught.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage } from "node:http";
import WebSocket from "ws";
import type { AppContext } from "../context.js";
import { CSRF_COOKIE, HttpError, SESSION_COOKIE, guard } from "../http.js";
import { readStereoToolWebUi } from "../services/stereotool-web.js";

export const STEREOTOOL_PREFIX = "/stereotool";
const UPSTREAM_HOST = "127.0.0.1";
const SHIM_PATH = `${STEREOTOOL_PREFIX}/__console/shim.js`;
const PORT_CACHE_MS = 5_000;
const UPSTREAM_TIMEOUT_MS = 30_000;

/** Request headers never forwarded to Stereo Tool (hop-by-hop, console-only, proxy chain). */
const DROP_REQUEST = new Set([
  "host",
  "connection",
  "keep-alive",
  "upgrade",
  "proxy-connection",
  "accept-encoding",
  "x-csrf-token",
  "x-forwarded-for",
  "x-forwarded-proto",
  "x-forwarded-host",
  "x-real-ip",
]);
/** Response headers dropped: hop-by-hop, and framing/CSP rules the console sets itself. */
const DROP_RESPONSE = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
]);

/** "/x" → "/stereotool/x"; leaves "//host", already-prefixed and non-root URLs alone. */
const ROOT_RELATIVE = `\\/(?!\\/|${STEREOTOOL_PREFIX.slice(1)}(?:\\/|["'\\s>)]|$))`;

export function rewriteCss(css: string): string {
  return css
    .replace(new RegExp(`(url\\(\\s*["']?)${ROOT_RELATIVE}`, "gi"), `$1${STEREOTOOL_PREFIX}/`)
    .replace(new RegExp(`(@import\\s+["'])${ROOT_RELATIVE}`, "gi"), `$1${STEREOTOOL_PREFIX}/`);
}

export function rewriteHtml(html: string): string {
  const out = rewriteCss(
    html.replace(
      new RegExp(`(\\s(?:src|href|action|formaction|poster)\\s*=\\s*["']?)${ROOT_RELATIVE}`, "gi"),
      `$1${STEREOTOOL_PREFIX}/`,
    ),
  );
  // The shim must run before Stereo Tool's own scripts.
  const tag = `<script src="${SHIM_PATH}"></script>`;
  if (/<head[^>]*>/i.test(out)) return out.replace(/<head[^>]*>/i, (m) => m + tag);
  if (/<html[^>]*>/i.test(out)) return out.replace(/<html[^>]*>/i, (m) => m + tag);
  return tag + out;
}

/** Redirects from Stereo Tool point back under the prefix. */
export function rewriteLocation(location: string, port: number): string {
  let loc = location;
  for (const origin of [`http://${UPSTREAM_HOST}:${port}`, `http://localhost:${port}`])
    if (loc.startsWith(origin)) loc = loc.slice(origin.length) || "/";
  return new RegExp(`^${ROOT_RELATIVE}`).test(loc) ? STEREOTOOL_PREFIX + loc : loc;
}

/** Cookies from Stereo Tool stay scoped to the prefix (and never to another domain). */
export function rewriteSetCookie(cookie: string): string {
  const parts = cookie
    .split(";")
    .map((p) => p.trim())
    .filter((p) => !/^domain=/i.test(p));
  const path = parts.findIndex((p) => /^path=/i.test(p));
  if (path >= 0) {
    const value = parts[path]!.slice(5);
    parts[path] =
      `Path=${value.startsWith(STEREOTOOL_PREFIX) ? value : STEREOTOOL_PREFIX + (value.startsWith("/") ? value : `/${value}`)}`;
  }
  return parts.join("; ");
}

/** The console's own session and CSRF cookies are not Stereo Tool's business. */
function stripConsoleCookies(cookie: string | undefined): string | undefined {
  if (!cookie) return undefined;
  const kept = cookie
    .split(";")
    .map((c) => c.trim())
    .filter((c) => c && !c.startsWith(`${SESSION_COOKIE}=`) && !c.startsWith(`${CSRF_COOKIE}=`));
  return kept.length ? kept.join("; ") : undefined;
}

export function upstreamRequestHeaders(
  headers: IncomingHttpHeaders,
  port: number,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined || DROP_REQUEST.has(k) || k.startsWith("sec-websocket-")) continue;
    out[k] = v;
  }
  const origin = `http://${UPSTREAM_HOST}:${port}`;
  out.host = `${UPSTREAM_HOST}:${port}`;
  out["accept-encoding"] = "identity"; // HTML/CSS are rewritten, so no compression
  if (headers.origin) out.origin = origin;
  if (typeof headers.referer === "string") {
    try {
      const ref = new URL(headers.referer);
      out.referer = origin + stripPrefix(ref.pathname + ref.search);
    } catch {
      delete out.referer;
    }
  }
  const cookie = stripConsoleCookies(headers.cookie);
  if (cookie) out.cookie = cookie;
  else delete out.cookie;
  return out;
}

export function stripPrefix(url: string): string {
  const rest = url.slice(STEREOTOOL_PREFIX.length);
  return rest.startsWith("/") ? rest : `/${rest}`;
}

/** Runs in the framed page before Stereo Tool's scripts; see the module comment. */
export const SHIM_JS = `(function () {
  var P = ${JSON.stringify(STEREOTOOL_PREFIX)};
  function fix(u, socket) {
    try {
      var url = new URL(String(u), location.href);
      if (url.host !== location.host) return u;
      if (url.pathname !== P && url.pathname.indexOf(P + "/") !== 0) url.pathname = P + url.pathname;
      if (socket) url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
      return url.toString();
    } catch (e) {
      return u;
    }
  }
  var f = window.fetch;
  if (f)
    window.fetch = function (input, init) {
      if (typeof input === "string" || input instanceof URL) input = fix(input);
      else if (input && input.url) input = new Request(fix(input.url), input);
      return f.call(this, input, init);
    };
  var open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function () {
    var a = Array.prototype.slice.call(arguments);
    a[1] = fix(a[1]);
    return open.apply(this, a);
  };
  function wrap(name) {
    var C = window[name];
    if (!C) return;
    var socket = name === "WebSocket";
    var W = function (u, opt) {
      return opt === undefined ? new C(fix(u, socket)) : new C(fix(u, socket), opt);
    };
    W.prototype = C.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) {
      if (k in C) W[k] = C[k];
    });
    window[name] = W;
  }
  wrap("WebSocket");
  wrap("EventSource");
})();
`;

function unreachablePage(port: number, reason: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>Stereo Tool unreachable</title><style>body{font:14px system-ui;background:#1b1e24;color:#e6e3dc;padding:2rem;max-width:42rem}code{color:#f5b942}</style><h1>Stereo Tool's web interface is not reachable</h1><p>The console could not connect to <code>${UPSTREAM_HOST}:${port}</code> (${esc(reason)}).</p><ul><li>Is Stereo Tool running, with "Enable web interface" on? Turning it on needs a Stereo Tool restart.</li><li>Does the preset's whitelist include <code>127.0.0.1</code>? The console connects from there.</li></ul>`;
}

export async function stereotoolProxyRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  let cached: { port: number | null; at: number } | null = null;
  const resolvePort = async (): Promise<number> => {
    const st = ctx.config.stereotool;
    if (!cached || Date.now() - cached.at > PORT_CACHE_MS) {
      const web = st.enabled && st.preset ? await readStereoToolWebUi(st.preset) : null;
      cached = { port: web?.enabled && web.port ? web.port : null, at: Date.now() };
    }
    if (!cached.port)
      throw new HttpError(
        404,
        "stereotool_webui_unavailable",
        "Stereo Tool's web interface is off (or Stereo Tool is disabled)",
      );
    return cached.port;
  };

  /** Mutations must come from the console's own pages (SameSite=Lax already covers most). */
  const checkSameOrigin = (req: FastifyRequest) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    if (req.headers["sec-fetch-site"] === "cross-site")
      throw new HttpError(403, "cross_site", "cross-site request refused");
    const origin = req.headers.origin;
    if (origin && origin !== "null") {
      let host: string | null = null;
      try {
        host = new URL(origin).host;
      } catch {
        // falls through to the refusal
      }
      if (host !== req.headers.host)
        throw new HttpError(403, "cross_site", "cross-origin request refused");
    }
  };

  const proxyHttp = async (req: FastifyRequest, reply: FastifyReply) => {
    checkSameOrigin(req);
    const port = await resolvePort();
    const hasBody = !["GET", "HEAD"].includes(req.method);
    let res: IncomingMessage;
    try {
      res = await new Promise<IncomingMessage>((resolve, reject) => {
        const up = httpRequest(
          {
            host: UPSTREAM_HOST,
            port,
            method: req.method,
            path: stripPrefix(req.url),
            headers: upstreamRequestHeaders(req.headers, port),
          },
          resolve,
        );
        up.setTimeout(UPSTREAM_TIMEOUT_MS, () => up.destroy(new Error("timed out")));
        up.on("error", reject);
        if (hasBody) req.raw.pipe(up);
        else up.end();
      });
    } catch (e) {
      return reply
        .code(502)
        .type("text/html; charset=utf-8")
        .send(unreachablePage(port, (e as NodeJS.ErrnoException).code ?? (e as Error).message));
    }

    reply.code(res.statusCode ?? 502);
    for (const [k, v] of Object.entries(res.headers)) {
      if (v === undefined || DROP_RESPONSE.has(k)) continue;
      if (k === "location") reply.header(k, rewriteLocation(String(v), port));
      else if (k === "set-cookie")
        reply.header(k, (Array.isArray(v) ? v : [v]).map(rewriteSetCookie));
      else reply.header(k, v);
    }
    const type = String(res.headers["content-type"] ?? "");
    const html = /text\/html/i.test(type);
    if (req.method !== "HEAD" && (html || /text\/css/i.test(type))) {
      const chunks: Buffer[] = [];
      for await (const c of res) chunks.push(c as Buffer);
      // latin1 maps bytes 1:1, so the (ASCII) rewrite never mangles other encodings.
      const body = Buffer.concat(chunks).toString("latin1");
      reply.removeHeader("content-length");
      return reply.send(Buffer.from(html ? rewriteHtml(body) : rewriteCss(body), "latin1"));
    }
    return reply.send(res);
  };

  const relayWs = (socket: WebSocket, req: FastifyRequest) => {
    const pending: { data: Buffer | string; binary: boolean }[] = [];
    let upstream: WebSocket | null = null;
    let closed = false;
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      const msg = { data: isBinary ? data : data.toString(), binary: isBinary };
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(msg.data, { binary: msg.binary });
      else pending.push(msg);
    });
    socket.on("close", () => {
      closed = true;
      upstream?.close();
    });
    resolvePort().then(
      (port) => {
        if (closed) return;
        const protocols = String(req.headers["sec-websocket-protocol"] ?? "")
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
        const headers = upstreamRequestHeaders(req.headers, port);
        delete headers.host;
        const up = new WebSocket(
          `ws://${UPSTREAM_HOST}:${port}${stripPrefix(req.url)}`,
          protocols,
          {
            headers: headers as Record<string, string>,
          },
        );
        upstream = up;
        up.on("open", () =>
          pending.splice(0).forEach((m) => up.send(m.data, { binary: m.binary })),
        );
        up.on(
          "message",
          (data, isBinary) => socket.readyState === 1 && socket.send(data, { binary: isBinary }),
        );
        up.on("close", (code) =>
          socket.close(code === 1005 || code === 1006 || code < 1000 ? 1000 : code),
        );
        up.on("error", () => socket.close(1011));
      },
      () => socket.close(1011),
    );
  };

  await app.register(async (scope) => {
    // Bodies go to Stereo Tool untouched (and unparsed).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", (_req, _payload, done) => done(null));
    const preHandler = guard("settings:manage");
    const config = { summary: "Stereo Tool web interface (proxied)", tags: ["settings"] };

    scope.get(STEREOTOOL_PREFIX, { preHandler, config }, async (_req, reply) =>
      reply.redirect(`${STEREOTOOL_PREFIX}/`),
    );
    scope.get(SHIM_PATH, { preHandler, config }, async (_req, reply) =>
      reply
        .type("text/javascript; charset=utf-8")
        .header("cache-control", "no-store")
        .send(SHIM_JS),
    );
    scope.route({
      method: "GET",
      url: `${STEREOTOOL_PREFIX}/*`,
      preHandler,
      config,
      handler: proxyHttp,
      wsHandler: relayWs,
    });
    scope.route({
      method: ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      url: `${STEREOTOOL_PREFIX}/*`,
      preHandler,
      config,
      handler: proxyHttp,
    });
  });
}
