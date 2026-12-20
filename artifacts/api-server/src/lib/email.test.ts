import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  adminEnquiryNotificationEmail,
  breachNotificationBoardEmail,
  breachNotificationUserEmail,
  enquiryAcknowledgementEmail,
  getEmailBrand,
  getEmailConfigStatus,
  isEmailDeliveryConfigured,
  isValidEmailSender,
  passwordResetEmail,
  verificationEmail,
  welcomeEmail,
} from "./email";

const brand = {
  productName: "Example Platform",
  appUrl: "https://example.test",
  from: "Example <onboarding@resend.dev>",
};

test("verification template uses configurable neutral branding and a ten-minute OTP", () => {
  const message = verificationEmail(brand, "123456");
  assert.match(message.subject, /Example Platform/);
  assert.match(message.text, /123456/);
  assert.match(message.text, /10 minutes/);
  assert.doesNotMatch(message.text, /#verify=/);
  assert.doesNotMatch(message.text, /RENOVA/);
});

test("welcome template confirms activation without claiming provider delivery", () => {
  const message = welcomeEmail(brand);
  assert.match(message.subject, /Welcome to Example Platform/);
  assert.match(message.text, /account is active/);
  assert.match(message.text, /https:\/\/example\.test\/platform\/live/);
});

test("enquiry templates use the saved reference and neutral branding", () => {
  const acknowledgement = enquiryAcknowledgementEmail(brand, {
    name: "Society Contact",
    reference: "REQ-2026-ABC123",
  });
  const notification = adminEnquiryNotificationEmail(brand, {
    reference: "REQ-2026-ABC123",
    organizationName: "Example Society",
    source: "FEASIBILITY",
  });
  assert.match(acknowledgement.text, /REQ-2026-ABC123/);
  assert.match(acknowledgement.text, /received your enquiry/);
  assert.match(notification.text, /Example Society/);
  assert.match(notification.text, /FEASIBILITY/);
});

test("password reset template documents its one-hour expiry", () => {
  const message = passwordResetEmail(brand, "reset-token");
  assert.match(message.text, /#reset=reset-token/);
  assert.match(message.text, /1 hour/);
});

// Prompt K Task 3 — breach-notification templates (DRAFTS pending Indian
// privacy counsel review). Both render with a reference, a breach summary
// and contact details, and both are labelled as drafts.
test("breach notification to affected users renders reference, summary and contact, as a draft", () => {
  const message = breachNotificationUserEmail(brand, {
    reference: "BRCH-2026-0001",
    breachSummary: "TEST ONLY unauthorised access to the enquiry store",
    dataInvolved: "Names and email addresses from enquiries",
    whatToDo: "Watch for suspicious email and reset your password",
    contactEmail: "privacy@example.invalid",
  });
  assert.match(message.subject, /BRCH-2026-0001/);
  assert.match(message.text, /BRCH-2026-0001/);
  assert.match(message.text, /TEST ONLY unauthorised access/);
  assert.match(message.text, /Names and email addresses/);
  assert.match(message.text, /reset your password/);
  assert.match(message.text, /privacy@example\.invalid/);
  assert.match(message.text, /DRAFT/);
  assert.match(message.text, /pending Indian privacy counsel review/);
  assert.match(message.html, /DRAFT/);
});

test("breach notification to the Data Protection Board renders the 72-hour detailed report, as a draft", () => {
  const message = breachNotificationBoardEmail(brand, {
    reference: "BRCH-2026-0001",
    breachSummary: "TEST ONLY unauthorised access to the enquiry store",
    dataCategories: "Contact details and enquiry messages",
    approximatePeopleAffected: "Approximately 40 people",
    likelyConsequences:
      "TEST ONLY risk of phishing using names and email addresses",
    measuresTaken: "TEST ONLY access revoked and passwords rotated",
    contactEmail: "privacy@example.invalid",
  });
  assert.match(message.subject, /BRCH-2026-0001/);
  assert.match(message.text, /BRCH-2026-0001/);
  assert.match(message.text, /TEST ONLY unauthorised access/);
  assert.match(message.text, /Contact details and enquiry messages/);
  assert.match(message.text, /Approximately 40 people/);
  assert.match(message.text, /risk of phishing/);
  assert.match(message.text, /access revoked/);
  assert.match(message.text, /72 hours/);
  assert.match(message.text, /privacy@example\.invalid/);
  assert.match(message.text, /DRAFT/);
  assert.match(message.text, /pending Indian privacy counsel review/);
});

test("breach templates have no sending path: no code outside email.ts calls them", () => {
  const roots = [
    new URL("./", import.meta.url),
    new URL("../routes/", import.meta.url),
  ];
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (
        !/\.(ts|tsx|mjs|js)$/.test(entry) ||
        entry === "email.ts" ||
        entry === "email.test.ts"
      )
        continue;
      const source = readFileSync(path, "utf8");
      if (
        source.includes("breachNotificationUserEmail") ||
        source.includes("breachNotificationBoardEmail")
      )
        hits.push(path);
    }
  };
  for (const root of roots) walk(root.pathname);
  assert.deepEqual(hits, [], "breach templates must have no caller");
});

// Audit 2026-12-20 (email): names-only config status, sender validation,
// RESEND_FROM_EMAIL fallback alias, full-config alignment. No real email
// is sent anywhere in these tests; values below are test-only fixtures.
const validEmailEnv = {
  NODE_ENV: "production",
  RENOVA_EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "TEST-ONLY-no-real-provider-key",
  RENOVA_EMAIL_FROM: "NIRMAQ <info@example.invalid>",
  RENOVA_APP_URL: "https://example.invalid",
  RENOVA_PRODUCT_NAME: "NIRMAQ",
  RENOVA_ADMIN_ENQUIRY_EMAIL: "info@example.invalid",
};

test("email config status reports a fully configured core without leaking values", () => {
  const status = getEmailConfigStatus(validEmailEnv);
  assert.equal(status.configured, true);
  assert.equal(status.fromSource, "RENOVA_EMAIL_FROM");
  assert.deepEqual(status.missing, []);
  assert.deepEqual(status.invalid, []);
  assert.equal(status.variables.RENOVA_ADMIN_ENQUIRY_EMAIL.valid, true);
  const serialized = JSON.stringify(status);
  for (const value of Object.values(validEmailEnv))
    assert.equal(serialized.includes(value), false, `leaked ${value}`);
  assert.equal(isEmailDeliveryConfigured(validEmailEnv), true);
});

test("email config status names missing variables and provider+key alone is not configured", () => {
  const status = getEmailConfigStatus({
    RENOVA_EMAIL_PROVIDER: "resend",
    RESEND_API_KEY: "TEST-ONLY-no-real-provider-key",
  });
  assert.equal(status.configured, false);
  assert.deepEqual(status.missing, ["RENOVA_EMAIL_FROM", "RENOVA_APP_URL"]);
  assert.equal(status.fromSource, null);
  assert.equal(
    isEmailDeliveryConfigured({
      RENOVA_EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "TEST-ONLY-no-real-provider-key",
    }),
    false,
  );
  assert.deepEqual(getEmailConfigStatus({}).missing, [
    "RENOVA_EMAIL_PROVIDER",
    "RESEND_API_KEY",
    "RENOVA_EMAIL_FROM",
    "RENOVA_APP_URL",
  ]);
});

test("RESEND_FROM_EMAIL is a reported fallback alias, RENOVA_EMAIL_FROM wins", () => {
  const { RENOVA_EMAIL_FROM: _omitted, ...withoutCanonical } = validEmailEnv;
  const alias = getEmailConfigStatus({
    ...withoutCanonical,
    RESEND_FROM_EMAIL: "NIRMAQ <info@example.invalid>",
  });
  assert.equal(alias.configured, true);
  assert.equal(alias.fromSource, "RESEND_FROM_EMAIL");
  assert.equal(alias.variables.RENOVA_EMAIL_FROM.present, false);
  assert.equal(alias.variables.RESEND_FROM_EMAIL.valid, true);
  assert.equal(
    getEmailBrand({
      ...withoutCanonical,
      RESEND_FROM_EMAIL: "NIRMAQ <info@example.invalid>",
    }).from,
    "NIRMAQ <info@example.invalid>",
  );
  const both = getEmailConfigStatus({
    ...validEmailEnv,
    RESEND_FROM_EMAIL: "Other <other@example.invalid>",
  });
  assert.equal(both.fromSource, "RENOVA_EMAIL_FROM");
});

test("an invalid sender is invalid config, not a provider attempt", () => {
  for (const sender of [
    "not-an-address",
    "NIRMAQ <not-an-address>",
    "<info@example.invalid>",
    "NIRMAQ info@example.invalid",
    "NIRMAQ <info @example.invalid>",
  ]) {
    assert.equal(isValidEmailSender(sender), false, sender);
    const status = getEmailConfigStatus({
      ...validEmailEnv,
      RENOVA_EMAIL_FROM: sender,
    });
    assert.equal(status.configured, false, sender);
    assert.deepEqual(status.invalid, ["RENOVA_EMAIL_FROM"], sender);
    assert.throws(
      () => getEmailBrand({ ...validEmailEnv, RENOVA_EMAIL_FROM: sender }),
      /not configured/,
    );
  }
  assert.equal(isValidEmailSender("info@example.invalid"), true);
  assert.equal(isValidEmailSender("NIRMAQ <info@example.invalid>"), true);
});
