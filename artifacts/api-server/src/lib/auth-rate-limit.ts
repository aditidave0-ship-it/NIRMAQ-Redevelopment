import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { authRateLimits, type AppDb } from "@workspace/db";
import {
  PRIVACY_STATUS_MAX_ATTEMPTS,
  PRIVACY_STATUS_TOKEN_TTL_MS,
} from "./privacy-tokens";

export type AuthRateLimitAction =
  | "REGISTER"
  | "VERIFY_EMAIL"
  | "RESEND_VERIFICATION"
  | "FORGOT_PASSWORD"
  | "LOGIN"
  | "PRIVACY_REQUEST"
  | "PRIVACY_VERIFY"
  | "PRIVACY_STATUS"
  | "ENQUIRY_SUBMIT"
  | "ENQUIRY_SUBMIT_GLOBAL"
  // Prompt L — standard (non-auth) tier and feasibility quotas. Adding an
  // action here needs no migration (authRateLimits.action is a varchar).
  | "STANDARD_REQUEST"
  | "STANDARD_REQUEST_GLOBAL"
  | "FEASIBILITY_CREATE"
  | "FEASIBILITY_DOCUMENT"
  | "RESET_PASSWORD"
  // Prompt J Run 4 follow-up (N3) — opportunity creation, mirroring
  // FEASIBILITY_CREATE: 5/day per society, 50/day per IP (10x). The rate
  // bounds creations per day; the total is bounded by the open-opportunity
  // cap (5 open per society, MAX_OPEN_OPPORTUNITIES_PER_SOCIETY in
  // lib/opportunity-policy.ts, enforced in routes/opportunities.ts).
  | "OPPORTUNITY_CREATE"
  // Prompt J Run 4 follow-up (H3-1) — analytics consent writes (grant /
  // withdraw) from anonymous visitors: 20/hr per IP. The choice is a
  // low-value write, but an open endpoint that appends rows still needs
  // a bound; 20/hr is far above any legitimate visitor changing their
  // mind. Authenticated users share the same bucket (the route is public
  // and the visitor id is the subject, not the account).
  | "ANALYTICS_CONSENT"
  // Society feasibility form document uploads (23 Dec 2026): bounded per
  // enquiry (the hard cap is 5 documents, enforced atomically by the
  // slot reservation in routes/society-enquiries.ts) and per IP.
  | "SOCIETY_ENQUIRY_DOCUMENT"
  // Prompt J Run 2 follow-up, Task 8 (B4) — logged-in password change.
  // Counted the same way as LOGIN (failures only, see recordAuthFailure):
  // a stolen session must not be usable to brute-force the current
  // password and lock the victim out.
  | "CHANGE_PASSWORD";

export type AuthRateLimitPolicy = {
  limit: number;
  windowMs: number;
};

// Single source of truth for every rate-limited action, including the
// Phase B privacy endpoints. authRateLimits.action is a varchar, so adding
// an action here needs no migration.
export const AUTH_RATE_LIMIT_POLICIES: Record<
  AuthRateLimitAction,
  AuthRateLimitPolicy
> = {
  REGISTER: { limit: 5, windowMs: 60 * 60 * 1000 },
  VERIFY_EMAIL: { limit: 10, windowMs: 10 * 60 * 1000 },
  RESEND_VERIFICATION: { limit: 3, windowMs: 60 * 60 * 1000 },
  FORGOT_PASSWORD: { limit: 5, windowMs: 60 * 60 * 1000 },
  LOGIN: { limit: 10, windowMs: 15 * 60 * 1000 },
  PRIVACY_REQUEST: { limit: 5, windowMs: 60 * 60 * 1000 },
  PRIVACY_VERIFY: { limit: 10, windowMs: 10 * 60 * 1000 },
  // Prompt J Run 2, B7 — privacy status reads. Two buckets, same pattern
  // as PRIVACY_VERIFY: per IP (10x) + per presented status token (below,
  // in routes/privacy.ts). The window is the status-token TTL (7 days),
  // so the per-token bucket is effectively a lifetime attempt cap: a token
  // gets 10 reads, successful or not, and a successful read ROTATES the
  // token, which starts a fresh bucket under the new token's hash. A
  // brute-force guesser therefore gets at most 10 guesses per stolen or
  // guessed token value before a 429.
  PRIVACY_STATUS: {
    limit: PRIVACY_STATUS_MAX_ATTEMPTS,
    windowMs: PRIVACY_STATUS_TOKEN_TTL_MS,
  },
  // Prompt H, Task 5 — the public enquiry limit (F5). Two buckets, same
  // mechanism as the auth routes (see rateLimitAuthRequest in routes/auth.ts
  // and rateLimitPrivacyRequest in routes/privacy.ts):
  // - ENQUIRY_SUBMIT (per IP, 20/hour): one IP rotating email addresses
  //   can submit at most 20 enquiries an hour. The fingerprint cap (5/hour
  //   per IP+email, in routes/enquiries.ts) still applies on top of this.
  // - ENQUIRY_SUBMIT_GLOBAL (all IPs, 100/hour): caps what a distributed
  //   flood can trigger — each accepted enquiry creates 2 Resend emails.
  // Both numbers are chosen values for a pre-launch site whose real enquiry
  // volume is a handful a day; change them here (one place) if the volume
  // grows. The limits run BEFORE the enquiry transaction, so a rate-limited
  // request never creates an enquiry, a consent event or an email job.
  ENQUIRY_SUBMIT: { limit: 20, windowMs: 60 * 60 * 1000 },
  ENQUIRY_SUBMIT_GLOBAL: { limit: 100, windowMs: 60 * 60 * 1000 },
  // Prompt L — standard (non-auth) tier and feasibility quotas. The numbers
  // are chosen values for a pre-launch site whose real traffic is a handful
  // of requests a day; change them here (one place) if the volume grows.
  // - STANDARD_REQUEST (per IP, 100/min): the Reel's standard tier. A human
  //   session makes a few dozen requests a minute at most; 100/min bounds a
  //   single-IP flood to 100 DB writes a minute.
  // - STANDARD_REQUEST_GLOBAL (all IPs, 1000/min): 10x the per-IP tier.
  //   Bounds a distributed flood; legitimate traffic never reaches it.
  // - FEASIBILITY_CREATE (per society, 5/day; per IP, 50/day): a society
  //   creates a feasibility request once per redevelopment cycle — 5 a day
  //   is far above any legitimate need. The per-IP bucket is 10x, same
  //   pattern as the auth actions. The rate bounds creations per day; the
  //   total is bounded by the open-request cap (5 open per society,
  //   MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY in
  //   lib/feasibility-policy.ts, enforced in routes/feasibility.ts).
  // - FEASIBILITY_DOCUMENT (per request, 20/day): burst protection for
  //   uploads. The hard cap is the same number (20 documents per request),
  //   enforced atomically by the slot reservation in
  //   routes/feasibility.ts — the bucket bounds bursts, the reservation
  //   is the cap.
  // - RESET_PASSWORD (per token, 5/hr; per IP, 50/hr): the token is 32–256
  //   chars so brute force is infeasible; the limit bounds token-guessing
  //   floods and DB load. A legitimate user uses one link once.
  STANDARD_REQUEST: { limit: 100, windowMs: 60 * 1000 },
  STANDARD_REQUEST_GLOBAL: { limit: 1000, windowMs: 60 * 1000 },
  FEASIBILITY_CREATE: { limit: 5, windowMs: 24 * 60 * 60 * 1000 },
  FEASIBILITY_DOCUMENT: { limit: 20, windowMs: 24 * 60 * 60 * 1000 },
  RESET_PASSWORD: { limit: 5, windowMs: 60 * 60 * 1000 },
  // Prompt J Run 4 (N3) — opportunity creation mirrors FEASIBILITY_CREATE
  // exactly (5/day per society, 50/day per IP): a society posts an
  // opportunity once per redevelopment cycle, so 5 a day is far above any
  // legitimate need. The rate bounds creations per day; the open cap in
  // routes/opportunities.ts bounds the total.
  OPPORTUNITY_CREATE: { limit: 5, windowMs: 24 * 60 * 60 * 1000 },
  // Prompt J Run 4 (H3-1) — analytics consent writes from anonymous
  // visitors: 20/hr per IP (see the action comment above).
  ANALYTICS_CONSENT: { limit: 20, windowMs: 60 * 60 * 1000 },
  // Society document uploads: 20/day per enquiry (10x that per IP at the
  // call site) — far above the 5-document cap, so legitimate retries
  // never hit it; it bounds token-holder upload floods.
  SOCIETY_ENQUIRY_DOCUMENT: { limit: 20, windowMs: 24 * 60 * 60 * 1000 },
  // Prompt J Run 2 follow-up, Task 8 (B4) — same budget as LOGIN: a
  // logged-in password change is a credential check, and the per-account
  // bucket (10 failures / 15 min) is what stops a stolen session being
  // used to guess the current password.
  CHANGE_PASSWORD: { limit: 10, windowMs: 15 * 60 * 1000 },
};

export function authRateLimitSubject(ip: string, email: string): string {
  return createHash("sha256")
    .update(`${ip.trim().toLowerCase()}|${email.trim().toLowerCase()}`)
    .digest("hex");
}

export function rateLimitWindowStart(now: Date, windowMs: number): Date {
  return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
}

// Single construction site for the 429 refusal, so every limiter answers
// with the same generic body ("Too many requests. Please try again later.")
// and no limiter invents its own wording.
export type RateLimitedError = Error & {
  status: number;
  code: string;
  retryAfterSeconds: number;
};

// Seconds until the current fixed window rolls over — the honest
// Retry-After for a bucket refusal. Bounded to [1, window].
export function retryAfterSecondsForWindow(
  policy: AuthRateLimitPolicy,
  now = new Date(),
): number {
  const windowEnd =
    rateLimitWindowStart(now, policy.windowMs).getTime() + policy.windowMs;
  return Math.min(
    Math.ceil(policy.windowMs / 1000),
    Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000)),
  );
}

export function tooManyRequestsError(retryAfterSeconds = 60): RateLimitedError {
  const error = new Error("Too many requests. Please try again later.");
  Object.assign(error, {
    status: 429,
    code: "RATE_LIMITED",
    retryAfterSeconds: Math.max(1, Math.trunc(retryAfterSeconds)),
  });
  return error as RateLimitedError;
}

export async function enforceAuthRateLimit(
  database: AppDb,
  action: AuthRateLimitAction,
  subjectHash: string,
  policy: AuthRateLimitPolicy,
  now = new Date(),
): Promise<void> {
  const requestCount = await incrementAuthRateLimit(
    database,
    action,
    subjectHash,
    policy,
    now,
  );
  if (requestCount > policy.limit) {
    throw tooManyRequestsError(retryAfterSecondsForWindow(policy, now));
  }
}

// Shared upsert behind enforceAuthRateLimit and recordAuthFailure: one
// increment, returning the bucket's new count. Callers that refuse on the
// count decide their own refusal (429, or the challenge refusal).
async function incrementAuthRateLimit(
  database: AppDb,
  action: AuthRateLimitAction,
  subjectHash: string,
  policy: AuthRateLimitPolicy,
  now = new Date(),
): Promise<number> {
  const [bucket] = await database
    .insert(authRateLimits)
    .values({
      action,
      subjectHash,
      windowStartedAt: rateLimitWindowStart(now, policy.windowMs),
      requestCount: 1,
    })
    .onConflictDoUpdate({
      target: [
        authRateLimits.action,
        authRateLimits.subjectHash,
        authRateLimits.windowStartedAt,
      ],
      set: {
        requestCount: sql`${authRateLimits.requestCount} + 1`,
        updatedAt: now,
      },
    })
    .returning({ requestCount: authRateLimits.requestCount });

  return bucket?.requestCount ?? policy.limit + 1;
}

// Prompt J Run 2 follow-up, Task 7 (B1) — count only FAILED credential /
// OTP attempts toward the per-account bucket.
//
// The old shape counted every attempt before any credential check, so
// anyone who knew a victim's email could exhaust the victim's login
// (10/15 min), OTP verification (10/10 min) and resend/forgot budgets
// without knowing anything else. The fix moves the per-account increment
// to AFTER the credential check, and only for a real failure:
//
// - a successful sign-in / verification / password change does not consume
//   the bucket — and clears it (clearAuthFailures), so a victim who signs
//   in resets the attacker's accumulated failures;
// - a rejection that happens before any credential is checked (unknown
//   email, already-verified account, expired or missing token, malformed
//   body) does not consume it;
// - a wrong password / wrong OTP / wrong current password consumes exactly
//   one.
//
// The caller decides the refusal from the returned count: above the policy
// limit the request is refused (429); at or above the challenge threshold
// the CAPTCHA hook (lib/auth-challenge.ts) may refuse first. A correct
// credential ALWAYS succeeds, whatever the count — the bucket bounds
// guessing, it never locks the account owner out.
//
// The per-IP bucket (10x the policy limit) still runs BEFORE the check, in
// rateLimitAuthRequest — it bounds floods from one IP and cannot target a
// single account. Resend / forgot-password / registration keep their
// pre-check per-account buckets: they send email (or create an account),
// so the bucket there is the email-flood protection, and the B1 harm for
// them is closed differently — a resend re-sends the live code instead of
// rotating it, and a forgot keeps the live reset link valid.
// Security audit 2026-12-21 (H1): charge the per-account bucket BEFORE
// the credential check, so parallel guesses are all counted and the
// budget is enforced before any password/OTP comparison runs. Callers
// clear the bucket on success (clearAuthFailures), so a legitimate
// sign-in does not consume it; once the budget is spent, further
// attempts are refused (429) until the window passes. Same bucket and
// subject as recordAuthFailure — only the timing changes.
export async function chargeAuthAttempt(
  database: AppDb,
  action: AuthRateLimitAction,
  email: string,
  policy: AuthRateLimitPolicy,
  now = new Date(),
): Promise<number> {
  return incrementAuthRateLimit(
    database,
    action,
    authRateLimitSubject("account", email),
    policy,
    now,
  );
}

export async function recordAuthFailure(
  database: AppDb,
  action: AuthRateLimitAction,
  email: string,
  policy: AuthRateLimitPolicy,
  now = new Date(),
): Promise<number> {
  return incrementAuthRateLimit(
    database,
    action,
    authRateLimitSubject("account", email),
    policy,
    now,
  );
}

// A successful credential check resets the per-account failure count for
// the current window, so failures accumulated by an attacker do not linger
// after the owner signs in. Best-effort by design — callers swallow errors
// and log, never fail a good sign-in over a rate-limit cleanup.
export async function clearAuthFailures(
  database: AppDb,
  action: AuthRateLimitAction,
  email: string,
  policy: AuthRateLimitPolicy,
  now = new Date(),
): Promise<void> {
  await database
    .delete(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, action),
        eq(authRateLimits.subjectHash, authRateLimitSubject("account", email)),
        eq(
          authRateLimits.windowStartedAt,
          rateLimitWindowStart(now, policy.windowMs),
        ),
      ),
    );
}
