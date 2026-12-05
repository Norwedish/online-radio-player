/** Shared HTTP helpers: auth context, permission guards, CSRF, audit, errors. */
import type { FastifyReply, FastifyRequest } from "fastify";
import { createReadStream, statSync } from "node:fs";
import { z, ZodError } from "zod";
import type { PublicUser } from "@radio/db";
import { can, type Permission } from "@radio/shared";
import type { AppContext } from "./context.js";
import { AuthError } from "./services/auth.js";
import { RequestError } from "./services/requests.js";
import { WorkerUnavailableError } from "./worker-client.js";

export const SESSION_COOKIE = "radio_session";
export const CSRF_COOKIE = "radio_csrf";

export interface AuthState {
  user: PublicUser | null;
  sessionId: number | null;
  /** Set when the request authenticated with an app bearer token (device grant id). */
  deviceId: number | null;
  csrf: string | null;
  apiKey: { id: number; scopes: string[]; name: string } | null;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthState;
  }
  interface FastifyContextConfig {
    /** OpenAPI summary for /api/docs. */
    summary?: string;
    tags?: string[];
  }
}

export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what = "resource") => new HttpError(404, "not_found", `${what} not found`);

/** preHandler: require a logged-in user with `permission` (or an API key with `scope`). */
export function guard(permission?: Permission, apiScope?: string) {
  return async (req: FastifyRequest) => {
    if (req.auth.user) {
      if (permission && !can(req.auth.user.role, permission))
        throw new HttpError(403, "forbidden", `role ${req.auth.user.role} lacks ${permission}`);
      return;
    }
    if (apiScope && req.auth.apiKey?.scopes.includes(apiScope)) return;
    throw new HttpError(401, "unauthorized", "login required");
  };
}

/** preHandler: require a logged-in user with any of `permissions` (or an API key with `scope`). */
export function guardAny(permissions: Permission[], apiScope?: string) {
  return async (req: FastifyRequest) => {
    if (req.auth.user) {
      if (permissions.length > 0 && !permissions.some((p) => can(req.auth.user!.role, p)))
        throw new HttpError(
          403,
          "forbidden",
          `role ${req.auth.user.role} lacks ${permissions.join(" or ")}`,
        );
      return;
    }
    if (apiScope && req.auth.apiKey?.scopes.includes(apiScope)) return;
    throw new HttpError(401, "unauthorized", "login required");
  };
}

export function actor(req: FastifyRequest): { userId: number | null; ip: string } {
  return { userId: req.auth.user?.id ?? null, ip: req.ip };
}

export function audit(
  ctx: AppContext,
  req: FastifyRequest,
  action: string,
  entityType?: string | null,
  entityId?: number | null,
  metadata?: unknown,
): void {
  ctx.repos.audit.write({
    userId: req.auth.user?.id ?? null,
    action,
    entityType: entityType ?? null,
    entityId: entityId ?? null,
    metadata: req.auth.apiKey
      ? { ...(metadata as object | undefined), apiKey: req.auth.apiKey.name }
      : req.auth.deviceId
        ? { ...(metadata as object | undefined), deviceId: req.auth.deviceId }
        : metadata,
    ip: req.ip,
  });
}

/** Largest array any route accepts (bulk playlist edits); see MAX_ARRAY_LENGTH guard below. */
export const MAX_ARRAY_LENGTH = 20_000;

/**
 * zod 3 validates every element of an array even after a `.max()` failed and keeps one
 * issue per failing element (GHSA-mrhx-c7xc-m3w5), so oversized arrays are rejected here,
 * before validation. With the 1 MiB body limit this bounds the cost of a bad request.
 */
function assertBoundedArrays(value: unknown, depth = 0): void {
  if (depth > 8 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH)
      throw new HttpError(
        400,
        "validation_error",
        `arrays are limited to ${MAX_ARRAY_LENGTH} items`,
      );
    for (const v of value)
      if (v !== null && typeof v === "object") assertBoundedArrays(v, depth + 1);
    return;
  }
  for (const v of Object.values(value)) assertBoundedArrays(v, depth + 1);
}

export function parse<T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> {
  assertBoundedArrays(value);
  return schema.parse(value ?? {});
}

export const idParam = z.object({ id: z.coerce.number().int().positive() });

/**
 * Streams a file with HTTP Range support (single range): `bytes=a-b`, `bytes=a-` and the suffix
 * form `bytes=-n`. A range that starts past the end gets 416. Used by media preview and recordings
 * so players can seek without downloading the whole file.
 */
export function sendFileRange(
  req: FastifyRequest,
  reply: FastifyReply,
  path: string,
  type: string,
): FastifyReply {
  const size = statSync(path).size;
  reply.header("accept-ranges", "bytes").type(type);
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (m && (m[1] || m[2])) {
    let start: number;
    let end: number;
    if (!m[1]) {
      // Suffix: the last n bytes.
      start = Math.max(0, size - Number(m[2]));
      end = size - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    }
    if (start >= size || start > end) {
      return reply.status(416).header("content-range", `bytes */${size}`).send();
    }
    reply
      .status(206)
      .header("content-range", `bytes ${start}-${end}/${size}`)
      .header("content-length", String(end - start + 1));
    return reply.send(createReadStream(path, { start, end }));
  }
  reply.header("content-length", String(size));
  return reply.send(createReadStream(path));
}

export function sendError(
  reply: FastifyReply,
  error: unknown,
  log: (m: string) => void,
): FastifyReply {
  if (error instanceof ZodError) {
    return reply.status(400).send({
      error: {
        code: "validation_error",
        message: "invalid request",
        details: error.issues
          .slice(0, 20)
          .map((i) => ({ path: i.path.join("."), message: i.message })),
      },
    });
  }
  if (error instanceof HttpError)
    return reply
      .status(error.statusCode)
      .send({ error: { code: error.code, message: error.message, details: error.details } });
  if (error instanceof AuthError)
    return reply
      .status(error.statusCode)
      .send({ error: { code: error.code, message: error.message } });
  if (error instanceof RequestError) {
    if (error.retryAfterSeconds) reply.header("retry-after", String(error.retryAfterSeconds));
    return reply
      .status(error.statusCode)
      .send({ error: { code: error.code, message: error.message } });
  }
  if (error instanceof WorkerUnavailableError)
    return reply
      .status(503)
      .send({ error: { code: "worker_unavailable", message: error.message } });
  const e = error as {
    statusCode?: number;
    code?: string;
    message?: string;
    details?: unknown;
    validation?: unknown;
  };
  if (e.statusCode === 429)
    return reply
      .status(429)
      .send({ error: { code: "rate_limited", message: e.message ?? "too many requests" } });
  if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
    return reply.status(e.statusCode).send({
      error: {
        code: typeof e.code === "string" && !e.code.startsWith("FST_") ? e.code : "bad_request",
        message: e.message ?? "bad request",
        details: e.details,
      },
    });
  }
  if (
    e.message &&
    /timed out|worker error|item not in queue|locked items|nothing (playing|to replay)|already active|is active|position beyond/.test(
      e.message,
    )
  ) {
    return reply.status(409).send({ error: { code: "playout_rejected", message: e.message } });
  }
  log(`unhandled error: ${(error as Error)?.stack ?? String(error)}`);
  return reply
    .status(500)
    .send({ error: { code: "internal_error", message: "internal server error" } });
}
