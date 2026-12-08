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
  assert.equal(
    analyticsConsentChoiceFromAction("ENQUIRY_CREATED"),
    null,
  );
});
