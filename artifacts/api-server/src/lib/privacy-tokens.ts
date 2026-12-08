import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// NIRMAQ Phase B — privacy-request tokens.
//
// Two tokens, one request:
//   * verification token — proves the requester controls the email address.
//     Single-use, 1-hour expiry, 5 failed attempts. Issued at submission.
//   * status token — lets the requester check progress later without an
//     account. Issued when the verification token is consumed. 7-day
//     expiry (Prompt J Run 2, B7 — was 90 days), read-only, reveals only
//     that request's own status/history. It is ROTATED on every successful
//     status read (the old token stops working), and failed status reads
//     are capped per token by the PRIVACY_STATUS rate limit (10 attempts
//     per token per 7-day window — see lib/auth-rate-limit.ts). The
//     effective expiry is also capped at 7 days from verification (see
//     routes/privacy.ts), so tokens issued under the old 90-day TTL stop
//     working 7 days after verification, not 90.
//
// Only SHA-256 hashes are stored. A database read never reveals a token,
// and tokens are never written to logs.
export const PRIVACY_VERIFICATION_TTL_MS = 60 * 60 * 1000;
export const PRIVACY_VERIFICATION_MAX_ATTEMPTS = 5;
// Prompt J Run 2, B7: was 90 days. A week is ample for a requester to check
// progress (they are emailed on every status change) and bounds the window
// a leaked bearer token stays useful.
export const PRIVACY_STATUS_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Prompt J Run 4, boundary-(c): a dual-control verification request
// (VERIFY_REQUESTED) lives 72h. After that the requesting admin must
// re-request: a stale request — made days or weeks ago, perhaps for a
// reason that no longer holds — must not stay confirmable by a different
// admin indefinitely. The confirm step rejects an older pending request
// with 410 VERIFY_REQUEST_EXPIRED.
export const PRIVACY_VERIFY_REQUEST_TTL_MS = 72 * 60 * 60 * 1000;
// Failed status-token reads allowed per token before the rate limiter
// refuses with 429 (mirrored in AUTH_RATE_LIMIT_POLICIES.PRIVACY_STATUS).
export const PRIVACY_STATUS_MAX_ATTEMPTS = 10;

export function hashPrivacyToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issuePrivacyToken(ttlMs: number, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashPrivacyToken(token),
    expiresAt: new Date(now.getTime() + ttlMs),
  };
}

export function verifyPrivacyTokenHash(
  token: string,
  expectedHash: string,
): boolean {
  let actual: Buffer;
  let expected: Buffer;
  try {
    actual = Buffer.from(hashPrivacyToken(token), "hex");
    expected = Buffer.from(expectedHash, "hex");
  } catch {
    return false;
  }
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function privacyReference(): string {
  return `PRV-${new Date().getUTCFullYear()}-${randomBytes(5).toString("hex").toUpperCase()}`;
}
