import assert from "node:assert/strict";
import test from "node:test";
import {
  analyticsConsentAuditAction,
  analyticsConsentChoiceFromAction,
} from "./analytics-consent";

// Prompt J Run 4 (H3-1): anonymous analytics consent lives in
// audit_logs, where a choice and its withdrawal are the same mapping in
// both directions — "granted" becomes GIVEN, "denied" becomes WITHDRAWN,
// and reading a row back gives the same choice that was written.
// (The test names below are the lib's exported names; an earlier draft
// of this test used shorter names that the lib never exported, so the
// file failed to load until the imports were aligned.)
test("an analytics choice maps to a ledger action and back again", () => {
  assert.equal(
    analyticsConsentAuditAction("granted"),
    "ANALYTICS_CONSENT_GRANTED",
  );
  assert.equal(
    analyticsConsentAuditAction("denied"),
    "ANALYTICS_CONSENT_WITHDRAWN",
  );
  assert.equal(
    analyticsConsentChoiceFromAction("ANALYTICS_CONSENT_GRANTED"),
    "granted",
  );
  assert.equal(
    analyticsConsentChoiceFromAction("ANALYTICS_CONSENT_WITHDRAWN"),
    "denied",
  );
  assert.equal(analyticsConsentChoiceFromAction("ENQUIRY_CREATED"), null);
});

// Security audit 2026-12-21: signed-cookie binding.
import {
  analyticsVisitorCookieValid,
  issueAnalyticsVisitorCookie,
} from "./analytics-consent";

test("analytics visitor cookie binds to one visitor id only", () => {
  const env = { RENOVA_AUTH_TOKEN_SECRET: "s".repeat(40) };
  const visitorId = "123e4567-e89b-12d3-a456-426614174000";
  const cookie = issueAnalyticsVisitorCookie(visitorId, env);
  assert.ok(cookie);
  assert.equal(analyticsVisitorCookieValid(cookie, visitorId, env), true);
  assert.equal(
    analyticsVisitorCookieValid(
      cookie,
      "123e4567-e89b-12d3-a456-426614174001",
      env,
    ),
    false,
  );
  assert.equal(
    analyticsVisitorCookieValid("v1.forged.sig", visitorId, env),
    false,
  );
  assert.equal(analyticsVisitorCookieValid(undefined, visitorId, env), false);
  // No secret configured: binding unavailable, nothing validates.
  assert.equal(issueAnalyticsVisitorCookie(visitorId, {}), null);
  assert.equal(analyticsVisitorCookieValid(cookie, visitorId, {}), false);
});
