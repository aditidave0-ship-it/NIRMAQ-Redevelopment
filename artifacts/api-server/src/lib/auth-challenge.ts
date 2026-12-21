// Prompt J Run 2 follow-up, Task 7 (B1) — CAPTCHA hook after repeated
// auth failures.
//
// STATUS: extension point + rate-limit tightening ONLY. No CAPTCHA provider
// is integrated, and none is invented here. The flag below is OFF by
// default and must stay off until the team wires a real provider into
// verifyAuthChallengeToken() (Cloudflare Turnstile or hCaptcha — the token
// arrives on the `x-renova-auth-challenge` header and is verified
// server-side against the provider, never trusted from the client).
//
// What exists today, without a provider:
//
// - `RENOVA_AUTH_CHALLENGE_ENABLED=true` turns the per-account failure
//   budget into a TIGHTENED one: once an account has
//   `RENOVA_AUTH_CHALLENGE_THRESHOLD` (default 5) failed credential / OTP
//   attempts in the current window, further failed attempts are refused
//   with 429 `AUTH_CHALLENGE_REQUIRED` instead of 401 — the refusal is the
//   tightening, and its body tells a future frontend to render the
//   challenge widget.
// - `verifyAuthChallengeToken()` is the single integration point: today it
//   always reports `configured: false`, so a presented challenge token can
//   never pass. Once a provider is wired it returns
//   `{ configured: true, verified: <provider verdict> }`, and a verified
//   challenge lets the attempt through at the normal (untightened) budget.
//
// DO NOT enable the flag before a provider is wired: with no provider
// there is no way for a legitimate user to pass the challenge, so the
// tightened refusal would lock the account until the window passes — the
// exact availability harm B1 removes. With the flag off (the default) the
// failure budget is the plain policy limit (10), and a correct password /
// OTP always succeeds whatever the failure count.
//
// Env:
// - RENOVA_AUTH_CHALLENGE_ENABLED — "true" to enable. Default: off.
// - RENOVA_AUTH_CHALLENGE_THRESHOLD — failures in one window before the
//   challenge refusal applies. Default: 5 (half the LOGIN limit of 10, so
//   the challenge bites before the hard limit does).

export const AUTH_CHALLENGE_DEFAULT_THRESHOLD = 5;

export const AUTH_CHALLENGE_HEADER = "x-renova-auth-challenge";

export function authChallengeThreshold(): number {
  const parsed = Number.parseInt(
    process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD ?? "",
    10,
  );
  if (!Number.isFinite(parsed) || parsed < 1)
    return AUTH_CHALLENGE_DEFAULT_THRESHOLD;
  return parsed;
}

export function isAuthChallengeEnabled(): boolean {
  return process.env.RENOVA_AUTH_CHALLENGE_ENABLED === "true";
}

// True once an account's failure count reaches the threshold — and only
// when the flag is on. The caller has already recorded the failure; this
// decides whether that failure is answered with the challenge refusal.
export function authChallengeRequired(failureCount: number): boolean {
  return isAuthChallengeEnabled() && failureCount >= authChallengeThreshold();
}

export type AuthChallengeVerification = {
  // False until a provider is wired: no token can verify, by design.
  configured: boolean;
  verified: boolean;
};

// Single integration point for the CAPTCHA provider. Today there is none:
// the function always reports unconfigured, so callers must treat the
// challenge as failed. To wire a provider, verify `token` here against
// the provider's server-side endpoint (Turnstile siteverify / hCaptcha
// siteverify) using a server-only secret, and return
// `{ configured: true, verified: <provider verdict> }`. Never accept a
// token the client merely claims is valid, and never log the token.
export async function verifyAuthChallengeToken(
  _token: string | undefined,
): Promise<AuthChallengeVerification> {
  // Oversized tokens are refused without ever reaching a provider.
  if (_token !== undefined && _token.length > 4096)
    return { configured: false, verified: false };
  return { configured: false, verified: false };
}

// The 429 refusal for the challenge state. The production error handler
// renders the message (it does not surface `code` in the JSON body), so
// the message itself names the challenge — a future frontend keys the
// widget off it until the response shape carries the code.
export function authChallengeRequiredError(): Error & {
  status: number;
  code: string;
} {
  const error = new Error(
    "Additional verification is required. Please complete the verification challenge and try again.",
  );
  Object.assign(error, {
    status: 429,
    code: "AUTH_CHALLENGE_REQUIRED",
    retryAfterSeconds: 60,
  });
  return error as Error & { status: number; code: string };
}
