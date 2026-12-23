import assert from "node:assert/strict";
import test from "node:test";
import {
  CONSENT_VERSION,
  analyticsConsentEvent,
  assertConsentPurpose,
  consentEventForEnquiry,
  marketingConsentEventForEnquiry,
  consentWithdrawalEvent,
} from "./consent-policy";

test("the enquiry-response consent purpose is valid", () => {
  assertConsentPurpose("ENQUIRY_RESPONSE");
});

test("an unknown consent purpose is rejected with a 400", () => {
  assert.throws(
    () => assertConsentPurpose("MARKETING_BLASTS"),
    (error: { status?: number; message: string }) =>
      error.status === 400 && /Unknown consent purpose/.test(error.message),
  );
});

test("marketing is a valid consent purpose (society form, 23 Dec 2026)", () => {
  assertConsentPurpose("MARKETING");
});

test("a consent withdrawal appends a WITHDRAWN event and deletes nothing", () => {
  const event = consentWithdrawalEvent({
    subjectType: "ENQUIRY",
    subjectId: "00000000-0000-0000-0000-000000000001",
    email: "society@example.invalid",
    purpose: "ENQUIRY_RESPONSE",
    reason: "TEST ONLY no longer wants follow-up",
  });
  assert.deepEqual(event, {
    subjectType: "ENQUIRY",
    subjectId: "00000000-0000-0000-0000-000000000001",
    email: "society@example.invalid",
    purpose: "ENQUIRY_RESPONSE",
    consentVersion: CONSENT_VERSION,
    action: "WITHDRAWN",
    actor: "SUBJECT",
    metadata: {
      withdrawnVia: "consent-withdrawal-api",
      reason: "TEST ONLY no longer wants follow-up",
    },
  });
});

test("an account consent withdrawal records the account as its subject", () => {
  const event = consentWithdrawalEvent({
    subjectType: "ACCOUNT",
    subjectId: "00000000-0000-0000-0000-000000000002",
    email: "member@example.invalid",
    purpose: "ENQUIRY_RESPONSE",
  });
  assert.equal(event.subjectType, "ACCOUNT");
  assert.equal(event.action, "WITHDRAWN");
  assert.equal(event.metadata.withdrawnVia, "consent-withdrawal-api");
});

test("an enquiry consent event records who, what and which version", () => {
  const event = consentEventForEnquiry({
    id: "00000000-0000-0000-0000-000000000001",
    email: "society@example.invalid",
    source: "WEBSITE",
    reference: "REQ-2026-ABCDEF1234",
  });
  assert.deepEqual(event, {
    subjectType: "ENQUIRY",
    subjectId: "00000000-0000-0000-0000-000000000001",
    email: "society@example.invalid",
    purpose: "ENQUIRY_RESPONSE",
    consentVersion: CONSENT_VERSION,
    action: "GIVEN",
    actor: "SUBJECT",
    metadata: { source: "WEBSITE", reference: "REQ-2026-ABCDEF1234" },
  });
});

// Prompt J Run 4 (H3-1): analytics is a real consent purpose with a
// withdrawal path. An analytics consent event is a ledger row with the
// same shape as any other consent event — purpose ANALYTICS, action
// GIVEN or WITHDRAWN — so the ledger proves the choice either way.
test("an analytics consent event records the choice and its version", () => {
  const granted = analyticsConsentEvent({
    subjectType: "ACCOUNT",
    subjectId: "00000000-0000-0000-0000-000000000003",
    email: "member@example.invalid",
    choice: "granted",
  });
  assert.equal(granted.purpose, "ANALYTICS");
  assert.equal(granted.action, "GIVEN");
  assert.equal(granted.consentVersion, CONSENT_VERSION);
  assert.equal(granted.actor, "SUBJECT");
  const withdrawn = analyticsConsentEvent({
    subjectType: "ACCOUNT",
    subjectId: "00000000-0000-0000-0000-000000000003",
    email: "member@example.invalid",
    choice: "denied",
  });
  assert.equal(withdrawn.purpose, "ANALYTICS");
  assert.equal(withdrawn.action, "WITHDRAWN");
});

test("an analytics purpose is a valid purpose, not a marketing one", () => {
  assertConsentPurpose("ANALYTICS");
  assert.throws(
    () => assertConsentPurpose("ANALYTICS_TRACKING"),
    (error: { status?: number }) => error.status === 400,
  );
});

test("a marketing choice is its own ledger event, recorded either way", () => {
  const given = marketingConsentEventForEnquiry({
    id: "00000000-0000-0000-0000-000000000004",
    email: null,
    reference: "SOC-2026-ABCDEF1234",
    marketingConsent: true,
  });
  assert.equal(given.purpose, "MARKETING");
  assert.equal(given.action, "GIVEN");
  assert.equal(given.email, null);
  const declined = marketingConsentEventForEnquiry({
    id: "00000000-0000-0000-0000-000000000004",
    email: "society@example.invalid",
    reference: "SOC-2026-ABCDEF1234",
    marketingConsent: false,
  });
  assert.equal(declined.purpose, "MARKETING");
  assert.equal(declined.action, "WITHDRAWN");
});
