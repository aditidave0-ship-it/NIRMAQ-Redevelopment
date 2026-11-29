import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTH_CHALLENGE_DEFAULT_THRESHOLD,
  authChallengeRequired,
  authChallengeRequiredError,
  authChallengeThreshold,
  isAuthChallengeEnabled,
  verifyAuthChallengeToken,
} from "./auth-challenge";

// Prompt J Run 2 follow-up, Task 7 (B1) — CAPTCHA hook after repeated
// failures. Extension point + rate-limit tightening only: no CAPTCHA
// provider is integrated, so the flag is OFF by default and a presented
// challenge token can never verify until a provider is wired.
test("the auth challenge hook is disabled by default", () => {
  delete process.env.RENOVA_AUTH_CHALLENGE_ENABLED;
  delete process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD;
  assert.equal(isAuthChallengeEnabled(), false);
  assert.equal(authChallengeThreshold(), AUTH_CHALLENGE_DEFAULT_THRESHOLD);
  assert.equal(AUTH_CHALLENGE_DEFAULT_THRESHOLD, 5);
  // With the flag off, no failure count ever requires a challenge.
  assert.equal(authChallengeRequired(100), false);
});

test("the challenge threshold is configurable and never below one", () => {
  const previous = process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD;
  try {
    process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = "3";
    assert.equal(authChallengeThreshold(), 3);
    process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = "0";
    assert.equal(authChallengeThreshold(), AUTH_CHALLENGE_DEFAULT_THRESHOLD);
    process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = "not-a-number";
    assert.equal(authChallengeThreshold(), AUTH_CHALLENGE_DEFAULT_THRESHOLD);
  } finally {
    if (previous === undefined)
      delete process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD;
    else process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = previous;
  }
});

test("with the flag on, the challenge bites at the threshold, not before", () => {
  const previousEnabled = process.env.RENOVA_AUTH_CHALLENGE_ENABLED;
  const previousThreshold = process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD;
  try {
    process.env.RENOVA_AUTH_CHALLENGE_ENABLED = "true";
    process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = "5";
    assert.equal(authChallengeRequired(4), false);
    assert.equal(authChallengeRequired(5), true);
    assert.equal(authChallengeRequired(10), true);
    process.env.RENOVA_AUTH_CHALLENGE_ENABLED = "yes";
    assert.equal(isAuthChallengeEnabled(), false);
    assert.equal(authChallengeRequired(10), false);
  } finally {
    if (previousEnabled === undefined)
      delete process.env.RENOVA_AUTH_CHALLENGE_ENABLED;
    else process.env.RENOVA_AUTH_CHALLENGE_ENABLED = previousEnabled;
    if (previousThreshold === undefined)
      delete process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD;
    else process.env.RENOVA_AUTH_CHALLENGE_THRESHOLD = previousThreshold;
  }
});

test("no challenge token can verify until a provider is wired", async () => {
  // The extension point reports unconfigured for every input — including
  // a plausible-looking token — so enabling the flag without wiring a
  // provider can never be bypassed by presenting a token.
  assert.deepEqual(await verifyAuthChallengeToken(undefined), {
    configured: false,
    verified: false,
  });
  assert.deepEqual(await verifyAuthChallengeToken("any-token-value"), {
    configured: false,
    verified: false,
  });
});

test("the challenge refusal is a 429 with its own code and message", () => {
  const error = authChallengeRequiredError();
  assert.equal(error.status, 429);
  assert.equal(error.code, "AUTH_CHALLENGE_REQUIRED");
  assert.match(error.message, /verification challenge/i);
});
