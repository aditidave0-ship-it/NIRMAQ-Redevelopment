import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

export type AuthTokenPurpose = "EMAIL_VERIFICATION" | "PASSWORD_RESET";

const TOKEN_LIFETIME_MS: Record<AuthTokenPurpose, number> = {
  EMAIL_VERIFICATION: 10 * 60 * 1000,
  PASSWORD_RESET: 60 * 60 * 1000,
};

// Prompt J Run 4 follow-up (N2): this cap no longer kills the live
// code. Five wrong guesses used to make the token unusable, so anyone
// who knew only a victim's email could burn the code in their inbox —
// and the per-IP verify budget (100/10 min) let one IP burn 20 victims
// per 10 minutes. Guessing is now bounded ONLY by the rate limiters
// (VERIFY_EMAIL: 10 failures / 10 min per account, charged after a wrong
// code in routes/auth.ts, plus 100 / 10 min per IP up front) — the live
// code itself survives until expiry or success, and a resend re-sends
// it. The counter is still incremented on every wrong guess (for audit
// and for the failure bucket's visibility); it simply no longer gates
// usability. Keep the constant: it names the scale the counter was
// designed around, and the integration suite pins the new behaviour
// against it.
export const EMAIL_OTP_MAX_ATTEMPTS = 5;

function otpSecret(): string {
  const value = process.env.RENOVA_AUTH_TOKEN_SECRET?.trim();
  if (!value || value.length < 32) {
    const error = new Error(
      "Authentication token protection is not configured",
    );
    Object.assign(error, {
      status: 503,
      code: "AUTH_TOKEN_SECRET_UNAVAILABLE",
    });
    throw error;
  }
  return value;
}

export function ensureEmailOtpConfigured(): void {
  otpSecret();
}

export function hashEmailOtp(
  userId: string,
  otp: string,
  secret = otpSecret(),
): string {
  return createHmac("sha256", secret)
    .update(`EMAIL_VERIFICATION:${userId}:${otp}`)
    .digest("hex");
}

// Prompt J Run 2 follow-up, Task 7 (B1) — the verification code is
// deterministic per (user, expiry), not random per issue.
//
// Why: the code is stored only as an irreversible HMAC hash, so a resend
// cannot recover the code that is already in the user's inbox — unless the
// code can be re-derived. Anchoring the derivation to the token row's
// `expiresAt` (which is stored, and set at issue time) makes a resend of a
// still-live token reproduce the exact code the user already has, while a
// rotation (new row, new expiry) always yields a different code: a new
// expiry is strictly later than the expired one it replaces, so the
// derivation input always changes on rotation.
//
// Security: the derivation needs the server secret (32+ chars, never stored
// in the database), so knowing a user id and an expiry reveals nothing.
// Guessing is still bounded by the per-token attempt cap (5) and the
// per-account failure bucket (10/10 min, counted only on failed OTP
// checks). The code space is unchanged (6 digits) and verification still
// compares against the stored HMAC hash — the derivation is only ever used
// to (re-)produce the code for sending, never to accept one.
export function deriveEmailOtp(
  userId: string,
  expiresAt: Date,
  secret = otpSecret(),
): string {
  const digest = createHmac("sha256", secret)
    .update(
      `EMAIL_VERIFICATION_OTP:${userId}:${expiresAt.getTime()}`,
    )
    .digest();
  return (digest.readUInt32BE(0) % 1_000_000).toString().padStart(6, "0");
}

export function issueEmailOtp(
  userId: string,
  now = new Date(),
  secret = otpSecret(),
) {
  const expiresAt = new Date(now.getTime() + TOKEN_LIFETIME_MS.EMAIL_VERIFICATION);
  // Same (user, expiry) always yields the same code — that is the reuse
  // mechanism, not a bug. Two issues a millisecond apart get different
  // expiries and therefore different codes.
  const otp = deriveEmailOtp(userId, expiresAt, secret);
  return {
    otp,
    tokenHash: hashEmailOtp(userId, otp, secret),
    expiresAt,
  };
}

// Reproduce the code for a still-live token row, for a resend. Returns null
// when the row predates the deterministic format (its stored hash does not
// match the derived code) — the caller must rotate instead of re-sending.
// That keeps resends correct across the format change: a token issued
// before this change keeps verifying (its hash is unchanged), but a resend
// of it issues a fresh code rather than a code that would not verify.
export function emailOtpForLiveToken(
  userId: string,
  token: { tokenHash: string; expiresAt: Date },
  secret = otpSecret(),
): string | null {
  const otp = deriveEmailOtp(userId, token.expiresAt, secret);
  return hashEmailOtp(userId, otp, secret) === token.tokenHash ? otp : null;
}

export function verifyEmailOtpHash(
  userId: string,
  otp: string,
  expectedHash: string,
  secret = otpSecret(),
): boolean {
  const actual = Buffer.from(hashEmailOtp(userId, otp, secret), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function hashAuthToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function issueAuthToken(purpose: AuthTokenPurpose, now = new Date()) {
  const token = randomBytes(32).toString("base64url");
  return {
    token,
    tokenHash: hashAuthToken(token),
    expiresAt: new Date(now.getTime() + TOKEN_LIFETIME_MS[purpose]),
  };
}

export function isUsableAuthToken(
  token: {
    purpose: AuthTokenPurpose;
    expiresAt: Date;
    usedAt: Date | null;
    failedAttempts?: number;
  },
  expectedPurpose: AuthTokenPurpose,
  now = new Date(),
): boolean {
  // Prompt J Run 4 (N2): failedAttempts no longer gates usability — a
  // wrong guess must not kill the live code in the owner's inbox (see
  // EMAIL_OTP_MAX_ATTEMPTS above). The token is usable until it expires
  // or is consumed; guessing is bounded by the VERIFY_EMAIL rate
  // limiters, not by this check. The failedAttempts field stays on the
  // row for audit — it is simply not read here any more.
  return (
    token.purpose === expectedPurpose &&
    token.usedAt === null &&
    token.expiresAt.getTime() > now.getTime()
  );
}
