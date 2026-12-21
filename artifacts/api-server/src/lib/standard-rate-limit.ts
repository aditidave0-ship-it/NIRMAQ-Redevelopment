import type { NextFunction, Request, Response } from "express";
import { requireDb, type AppDb } from "@workspace/db";
import {
  authRateLimitSubject,
  enforceAuthRateLimit,
  AUTH_RATE_LIMIT_POLICIES,
} from "./auth-rate-limit";
import { isValidCronSecret } from "./cron-secret";
import { readSession } from "./session";

// Prompt L, Task 1 — the standard (non-auth) tier.
//
// Every /api request except the health probes passes through this limiter,
// on top of whatever per-action limit its route already has. Two buckets,
// same DB-backed mechanism as the auth routes (see lib/auth-rate-limit.ts):
// - STANDARD_REQUEST, per IP, 100/min — the Reel's standard tier.
// - STANDARD_REQUEST_GLOBAL, all IPs, 1000/min — bounds a distributed
//   flood that rotates IPs. A limited request never reaches its handler,
//   so it can never create a record, a job, an email, or a Blob object.
//
// Security audit 2026-12-21 (H4): the global bucket was a self-DoS —
// an anonymous flood could exhaust it and lock out signed-in users and
// cron. The global cap now applies only to anonymous traffic:
// authenticated requests (valid session, verified server-side — a
// forged cookie does not count) and requests carrying a valid cron
// secret skip it. The per-IP bucket still applies to authenticated
// traffic, and per-action limits are unchanged; cron-secret requests
// are exempt from this tier entirely (their own secret guard and the
// job they trigger bound them).
//
// The health probes (/healthz, /readyz) are mounted BEFORE this middleware
// in routes/index.ts, so readiness still answers when the database is down.
// Auth routes keep their own per-action limits; this tier sits on top of
// them (100/min per IP is far above the auth per-IP buckets, so it never
// binds before them for legitimate use).
export async function rateLimitStandardRequest(
  database: AppDb,
  request: {
    ip?: string;
    cookies?: Record<string, unknown>;
    get?(name: string): string | undefined;
  },
): Promise<void> {
  if (
    request.get &&
    isValidCronSecret({ get: (name) => request.get!(name) })
  )
    return;
  await enforceAuthRateLimit(
    database,
    "STANDARD_REQUEST",
    authRateLimitSubject(request.ip || "unknown", "*"),
    AUTH_RATE_LIMIT_POLICIES.STANDARD_REQUEST,
  );
  // Only anonymous traffic charges the global bucket (H4). A session
  // cookie that does not resolve to a live session is anonymous.
  let authenticated = false;
  try {
    authenticated =
      (await readSession(request as never)) !== null;
  } catch {
    authenticated = false;
  }
  if (authenticated) return;
  await enforceAuthRateLimit(
    database,
    "STANDARD_REQUEST_GLOBAL",
    authRateLimitSubject("global", "standard"),
    AUTH_RATE_LIMIT_POLICIES.STANDARD_REQUEST_GLOBAL,
  );
}

export function standardRateLimit(
  request: Request,
  response: Response,
  next: NextFunction,
): void {
  let database: AppDb;
  try {
    database = requireDb();
  } catch (error) {
    // Fail open ONLY when no database is configured: without a DB the API is
    // already non-functional and each route reports its own 503; the limiter
    // must not mask those errors (and must not break the no-DB unit tests,
    // e.g. the registration-closed test, which expects the route's own 503).
    // Any other failure (e.g. the DB is configured but down) still
    // propagates, so a mid-outage request fails loudly instead of slipping
    // past the limiter uncounted.
    if (
      error instanceof Error &&
      error.message === "DATABASE_URL is not configured"
    ) {
      next();
      return;
    }
    next(error);
    return;
  }
  rateLimitStandardRequest(database, request).then(
    () => next(),
    (error: unknown) => {
      // Set Retry-After here as well as in the central error handler,
      // so the header survives any error-handling composition.
      const retryAfter = (error as { retryAfterSeconds?: unknown })
        ?.retryAfterSeconds;
      if (
        (error as { status?: unknown })?.status === 429 &&
        typeof retryAfter === "number" &&
        Number.isFinite(retryAfter)
      )
        response.setHeader(
          "Retry-After",
          String(Math.min(86400, Math.max(1, Math.trunc(retryAfter)))),
        );
      next(error);
    },
  );
}
