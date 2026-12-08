import assert from "node:assert/strict";
import test from "node:test";
import {
  EMAIL_OTP_MAX_ATTEMPTS,
  deriveEmailOtp,
  emailOtpForLiveToken,
  hashEmailOtp,
  hashAuthToken,
  issueEmailOtp,
  isUsableAuthToken,
  issueAuthToken,
  verifyEmailOtpHash,
} from "./auth-tokens";

test("email verification OTPs are six digits, HMAC protected, and expire after 10 minutes", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const issued = issueEmailOtp("user-123", now, "test-secret");
  assert.match(issued.otp, /^\d{6}$/);
  assert.notEqual(issued.otp, issued.tokenHash);
  assert.equal(
    issued.tokenHash,
    hashEmailOtp("user-123", issued.otp, "test-secret"),
  );
  assert.equal(issued.expiresAt.toISOString(), "2026-01-01T00:10:00.000Z");
  assert.equal(
    verifyEmailOtpHash("user-123", issued.otp, issued.tokenHash, "test-secret"),
    true,
  );
  assert.equal(
    verifyEmailOtpHash(
      "other-user",
      issued.otp,
      issued.tokenHash,
      "test-secret",
    ),
    false,
  );
  assert.equal(
    isUsableAuthToken(
      {
        purpose: "EMAIL_VERIFICATION",
        expiresAt: issued.expiresAt,
        usedAt: null,
        failedAttempts: EMAIL_OTP_MAX_ATTEMPTS - 1,
      },
      "EMAIL_VERIFICATION",
      now,
    ),
    true,
  );
  // Prompt J Run 4 (N2): wrong guesses no longer kill the live code.
  // The token stays usable at and beyond the old 5-attempt cap — guessing
  // is bounded by the VERIFY_EMAIL rate limiters, not by this check.
  assert.equal(
    isUsableAuthToken(
      {
        purpose: "EMAIL_VERIFICATION",
        expiresAt: issued.expiresAt,
        usedAt: null,
        failedAttempts: EMAIL_OTP_MAX_ATTEMPTS,
      },
      "EMAIL_VERIFICATION",
      now,
    ),
    true,
  );
  assert.equal(
    isUsableAuthToken(
      {
        purpose: "EMAIL_VERIFICATION",
        expiresAt: issued.expiresAt,
        usedAt: null,
        failedAttempts: EMAIL_OTP_MAX_ATTEMPTS + 100,
      },
      "EMAIL_VERIFICATION",
      now,
    ),
    true,
  );
});

test("password reset tokens expire after one hour and cannot be reused", () => {
  const now = new Date("2026-01-01T00:00:00Z");
  const issued = issueAuthToken("PASSWORD_RESET", now);
  assert.equal(issued.expiresAt.toISOString(), "2026-01-01T01:00:00.000Z");
  assert.equal(
    isUsableAuthToken(
      { purpose: "PASSWORD_RESET", expiresAt: issued.expiresAt, usedAt: now },
      "PASSWORD_RESET",
      now,
    ),
    false,
  );
  assert.equal(
    isUsableAuthToken(
      { purpose: "PASSWORD_RESET", expiresAt: issued.expiresAt, usedAt: null },
      "PASSWORD_RESET",
      issued.expiresAt,
    ),
    false,
  );
  assert.equal(
    isUsableAuthToken(
      { purpose: "PASSWORD_RESET", expiresAt: issued.expiresAt, usedAt: null },
      "EMAIL_VERIFICATION",
      now,
    ),
    false,
  );
});

// Prompt J Run 2 follow-up, Task 7 (B1) — the verification code is
// deterministic per (user, expiry), so a resend of a still-live token
// reproduces the code already in the user's inbox, while a rotation (new
// expiry) always yields a different code.
test("a resend of a live token reproduces its code; a rotation changes it", () => {
  const secret = "test-secret";
  const first = issueEmailOtp("user-123", new Date("2026-01-01T00:00:00Z"), secret);
  // Same user, same expiry -> same code (the resend path).
  assert.equal(
    deriveEmailOtp("user-123", first.expiresAt, secret),
    first.otp,
  );
  assert.equal(
    emailOtpForLiveToken(
      "user-123",
      { tokenHash: first.tokenHash, expiresAt: first.expiresAt },
      secret,
    ),
    first.otp,
  );
  // A different user with the same expiry gets a different code.
  assert.notEqual(
    deriveEmailOtp("other-user", first.expiresAt, secret),
    first.otp,
  );
  // A rotation (issued after the first code expired) gets a new code.
  const rotated = issueEmailOtp(
    "user-123",
    new Date("2026-01-01T00:11:00Z"),
    secret,
  );
  assert.notEqual(rotated.otp, first.otp);
  assert.equal(rotated.expiresAt.toISOString(), "2026-01-01T00:21:00.000Z");
  // A token row from before the deterministic format (its hash does not
  // match the derived code) reports null, so the resend path rotates
  // instead of sending a code that would not verify.
  assert.equal(
    emailOtpForLiveToken(
      "user-123",
      { tokenHash: "0".repeat(64), expiresAt: first.expiresAt },
      secret,
    ),
    null,
  );
});
