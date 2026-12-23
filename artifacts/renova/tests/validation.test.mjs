// Shared frontend validation (2026-12-21): enquiry forms must validate
// properly in client code before Web3Forms — not HTML5 attributes
// alone — with inline per-field errors, focus-first-error, consent,
// honeypot and double-submit guards. Also covers the privacy
// duplicate neutral response and the zero-emoji rule.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isValidEmail,
  isValidHttpsUrl,
  isValidPhone,
  validateEnquiryFields,
  validateFileSelection,
  validateNumericField,
  validateTextField,
} from "../src/lib/validation.ts";
import {
  EMPTY_SOCIETY_ENQUIRY,
  validateSocietyEnquiryFields,
} from "../src/experience/feasibility-check.ts";
import { validateIntakeFormFields } from "../src/experience/intake-form.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

const validEnquiry = {
  name: "Anita Desai",
  email: "secretary@society.in",
  phone: "98200 12345",
  organizationName: "Shanti Sagar CHS",
  city: "Mumbai",
  actorType: "Housing Society",
  subject: "Feasibility enquiry",
  message: "Please contact our society about redevelopment.",
  consent: true,
};

test("enquiry validation: a complete valid enquiry passes", () => {
  assert.deepEqual(validateEnquiryFields(validEnquiry), {});
  assert.deepEqual(
    validateEnquiryFields({ ...validEnquiry, phone: "+91 98200 12345" }),
    {},
  );
  assert.deepEqual(
    validateEnquiryFields({ ...validEnquiry, phone: "+44 20 7946 0958" }),
    {},
  );
});

test("enquiry validation: every required field is reported per-field", () => {
  const errors = validateEnquiryFields({
    name: "",
    email: "",
    phone: "",
    organizationName: "",
    city: "",
    actorType: "",
    subject: "",
    message: "",
    consent: false,
  });
  for (const field of [
    "name",
    "email",
    "phone",
    "organizationName",
    "city",
    "actorType",
    "subject",
    "message",
    "consent",
  ])
    assert.ok(errors[field], field);
  assert.match(errors.consent, /Consent is required/);
});

test("enquiry validation: name/organisation/city caps and control chars", () => {
  assert.ok(validateEnquiryFields({ ...validEnquiry, name: "A" }).name);
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, name: "x".repeat(161) }).name,
  );
  assert.ok(
    validateEnquiryFields({
      ...validEnquiry,
      name: "Anita\r\nBcc: victim@example.com",
    }).name,
  );
  assert.ok(
    validateEnquiryFields({
      ...validEnquiry,
      organizationName: "x".repeat(221),
    }).organizationName,
  );
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, city: "x".repeat(161) }).city,
  );
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, subject: "x".repeat(201) })
      .subject,
  );
});

test("enquiry validation: email format", () => {
  for (const ok of ["a@b.in", "first.last+tag@society.co.in"])
    assert.equal(isValidEmail(ok), true, ok);
  for (const bad of [
    "not-an-email",
    "a@b",
    "a b@c.in",
    "@society.in",
    "a@society..in",
    "a@society.in\r\nBcc: x@y.z",
    `${"x".repeat(310)}@society.in`,
    "",
    null,
  ])
    assert.equal(isValidEmail(bad), false, String(bad));
});

test("enquiry validation: Indian and international phone formats", () => {
  for (const ok of [
    "9820012345",
    "98200 12345",
    "+91 98200 12345",
    "+919820012345",
    "09820012345",
    "919820012345",
    "022 1234 5678",
    "+44 20 7946 0958",
    "+1 (415) 555-0132",
  ])
    assert.equal(isValidPhone(ok), true, ok);
  for (const bad of [
    "12345",
    "call me maybe",
    "+91 12345",
    "+91 58200 12345", // Indian mobile must start 6-9
    "98200abcde",
    "+9198200123456789",
    "98200 12345 ext 9",
    "",
    null,
  ])
    assert.equal(isValidPhone(bad), false, String(bad));
});

test("enquiry validation: message min/max and experience range", () => {
  assert.ok(validateEnquiryFields({ ...validEnquiry, message: "short" }).message);
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, message: "x".repeat(5001) })
      .message,
  );
  assert.deepEqual(
    validateEnquiryFields(
      { ...validEnquiry, message: "x".repeat(4800) },
      { messageMax: 4800 },
    ),
    {},
  );
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, experienceYears: 81 })
      .experienceYears,
  );
  assert.ok(
    validateEnquiryFields({ ...validEnquiry, experienceYears: "" })
      .experienceYears,
  );
  assert.deepEqual(
    validateEnquiryFields({ ...validEnquiry, experienceYears: 8 }),
    {},
  );
});

test("validation helpers: https URLs, numeric ranges, text caps", () => {
  assert.equal(isValidHttpsUrl("https://example.com/page"), true);
  for (const bad of [
    "http://example.com",
    "javascript:alert(1)",
    "data:text/html,hi",
    "https://user:pass@example.com",
    "//example.com",
    "example.com",
  ])
    assert.equal(isValidHttpsUrl(bad), false, bad);
  assert.equal(
    validateNumericField("1,672", { label: "area", min: 0, max: 10000 }),
    null,
  );
  assert.ok(validateNumericField("12abc", { label: "area", max: 100 }));
  assert.ok(
    validateNumericField("2.5", { label: "count", max: 100, integer: true }),
  );
  assert.ok(validateNumericField("-1", { label: "count", min: 0, max: 100 }));
  assert.ok(validateTextField("a\u0007b", { label: "name", max: 10 }));
  assert.equal(
    validateTextField("line one\nline two", {
      label: "message",
      max: 100,
      multiline: true,
    }),
    null,
  );
});

test("validation helpers: file type/size/count", () => {
  const options = {
    label: "document",
    extensions: [".pdf", ".jpg", ".jpeg", ".png"],
    mimeTypes: ["application/pdf", "image/jpeg", "image/png"],
    maxBytes: 10 * 1024 * 1024,
    maxCount: 2,
  };
  assert.equal(
    validateFileSelection(
      [{ name: "card.pdf", size: 1024, type: "application/pdf" }],
      options,
    ),
    null,
  );
  assert.match(
    validateFileSelection(
      [{ name: "evil.exe", size: 1024, type: "application/pdf" }],
      options,
    ),
    /not an accepted/,
  );
  assert.match(
    validateFileSelection(
      [{ name: "card.pdf", size: 1024, type: "text/html" }],
      options,
    ),
    /not an accepted/,
  );
  assert.match(
    validateFileSelection(
      [{ name: "big.pdf", size: 11 * 1024 * 1024, type: "application/pdf" }],
      options,
    ),
    /too large/,
  );
  assert.match(validateFileSelection([], options), /choose/);
  assert.match(
    validateFileSelection(
      Array.from({ length: 3 }, (_, i) => ({
        name: `f${i}.pdf`,
        size: 10,
        type: "application/pdf",
      })),
      options,
    ),
    /at most 2/,
  );
});

test("society details form: per-field errors use shared contact rules", () => {
  const errors = validateSocietyEnquiryFields({
    ...EMPTY_SOCIETY_ENQUIRY,
    plotAreaSqm: "abc",
    residentialMembers: "36",
    commercialMembers: "4",
    buildingAgeYears: "999",
    societyName: "Shanti Sagar CHS",
    contactName: "Anita Desai",
    phone: "12345",
    email: "not-an-email",
    consent: false,
  });
  assert.ok(errors.plotAreaSqm);
  assert.ok(errors.buildingAgeYears);
  assert.ok(errors.districtCode);
  assert.ok(errors.address);
  assert.ok(errors.phone);
  assert.ok(errors.email);
  assert.ok(errors.consent);
});

test("intake: per-field errors cover contact and numeric ranges", () => {
  const errors = validateIntakeFormFields({
    societyName: "",
    registrationNumber: "x".repeat(121),
    address: "",
    wardCts: "",
    landOwnership: "",
    plotArea: "-5",
    plotUnit: "sqm",
    roadWidth: "",
    roadReservation: "",
    buildingAge: "35",
    structureType: "",
    residentialFlats: "40",
    commercialUnits: "",
    totalCarpet: "",
    avgCarpet: "",
    extraAreaPct: "",
    corpusPerSqft: "lots",
    rentPerSqft: "",
    parking: "",
    sellingPrice: "",
    documents: ["not_a_document"],
    contactName: "Anita Desai",
    contactRole: "",
    contactPhone: "call me",
    contactEmail: "secretary@society.in",
    consent: true,
    website: "",
  });
  for (const field of [
    "societyName",
    "registrationNumber",
    "plotArea",
    "totalCarpet",
    "corpusPerSqft",
    "documents",
    "contactPhone",
  ])
    assert.ok(errors[field], field);
});

test("all enquiry forms validate inline, focus first error, guard double submit", () => {
  const forms = {
    "src/experience/ContactForm.tsx": /validateEnquiryFields/,
    "src/App.tsx": /validateEnquiryFields/,
    "src/experience/FeasibilityCheck.tsx": /validateSocietyEnquiryFields/,
    "src/experience/IntakeForm.tsx": /validateIntakeFormFields/,
    "src/experience/FeasibilityDashboard.tsx": /validateDashboardSendFields/,
    "src/experience/FeasibilityDocuments.tsx": /validateDocumentsSendFields/,
  };
  for (const [rel, validator] of Object.entries(forms)) {
    const source = read(rel);
    assert.match(source, validator, rel);
    assert.match(source, /focusFirstFieldError/, rel);
    assert.match(source, /submittingRef/, rel);
    assert.match(source, /fieldError\(/, rel);
    assert.match(source, /aria-invalid/, rel);
    assert.match(source, /name="website"/, `${rel} honeypot`);
    assert.match(source, /noValidate/, rel);
  }
  // Web3Forms helper itself uses the shared validation module.
  assert.match(read("src/lib/web3forms.ts"), /from ".\/validation\.ts"/);
});

test("privacy duplicate: reference null with 2xx is neutral, not an error", () => {
  const page = read("src/experience/PrivacyRequestPage.tsx");
  assert.match(page, /result\?\.reference !== null/);
  assert.match(
    page,
    /If a request already exists for this email, check your inbox/,
  );
  assert.match(page, /reference: string \| null/);
  // Normal reference flow is kept.
  assert.match(page, /Reference: <strong>\{submitted\.reference\}<\/strong>/);
});

test("no emojis or pictographic glyphs in frontend source; Lucide icons used", () => {
  const emoji =
    /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{25A0}-\u{25FF}]/u;
  const offenders = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(tsx?|css|html)$/.test(entry)) {
        const text = readFileSync(full, "utf8");
        if (emoji.test(text)) offenders.push(path.relative(root, full));
      }
    }
  };
  walk(path.join(root, "src"));
  assert.deepEqual(offenders, []);
  // The former play glyph is a Lucide icon now, decorative.
  assert.match(read("src/experience/Home.tsx"), /<Play size=\{16\} aria-hidden="true" \/>/);
  assert.match(read("package.json"), /"lucide-react"/);
  assert.doesNotMatch(read("src/experience/Home.tsx"), /react-icons/);
});

test("live validation: regexes for name, city, organisation", async () => {
  const {
    isValidPersonName,
    isValidCityName,
    isValidOrganizationName,
  } = await import("../src/lib/validation.ts");
  for (const ok of ["Anita Desai", "A. B. Desai", "Mary-Jane O'Brien", "José D'Souza"])
    assert.equal(isValidPersonName(ok), true, ok);
  for (const bad of ["Anita123", "Anita@Desai", "A", "", "Anita<script>"])
    assert.equal(isValidPersonName(bad), false, bad);
  assert.equal(isValidCityName("Navi Mumbai"), true);
  assert.equal(isValidCityName("Mumbai400001"), false);
  for (const ok of ["Shanti Sagar CHS", "ABC Developers Pvt. Ltd.", "A & B Associates (LLP)"])
    assert.equal(isValidOrganizationName(ok), true, ok);
  assert.equal(isValidOrganizationName("Org<script>"), false);
  // Enquiry validator enforces the same regexes.
  assert.ok(validateEnquiryFields({ ...validEnquiry, name: "Anita123" }).name);
  assert.ok(validateEnquiryFields({ ...validEnquiry, city: "Mumbai1" }).city);
});

test("live validation: sanitisers filter as the user types", async () => {
  const { sanitizeFieldValue } = await import("../src/lib/validation.ts");
  assert.equal(sanitizeFieldValue("phone", "+91 abc 98200-12345"), "+91  98200-12345");
  assert.equal(sanitizeFieldValue("phone", "98+200"), "98200");
  assert.equal(sanitizeFieldValue("name", "Anita123 Desai!"), "Anita Desai");
  assert.equal(sanitizeFieldValue("city", "Mumbai400001"), "Mumbai");
  assert.equal(sanitizeFieldValue("email", " a b@c.in "), "ab@c.in");
  assert.equal(sanitizeFieldValue("experience", "8 years"), "8");
  assert.equal(sanitizeFieldValue("experience", "123"), "12");
  assert.equal(sanitizeFieldValue("message", "hi\u0007there\nline"), "hithere\nline");
  assert.equal(sanitizeFieldValue("subject", "hi\r\nBcc: x"), "hiBcc: x");
});

test("live validation: submit disabled until valid, consent and honeypot gate", async () => {
  const { validateLiveEnquiry, isFormValid, characterCounter } =
    await import("../src/lib/validation.ts");
  // Empty form: invalid, submit must stay disabled.
  let live = validateLiveEnquiry({
    name: "", email: "", phone: "", organizationName: "", city: "",
    actorType: "", subject: "", message: "", consent: false, website: "",
  });
  assert.equal(live.isValid, false);
  assert.ok(Object.keys(live.errors).length >= 8);
  // Fixing fields one by one clears errors live; consent still gates.
  live = validateLiveEnquiry({ ...validEnquiry, consent: false, website: "" });
  assert.equal(live.isValid, false);
  assert.deepEqual(Object.keys(live.errors), ["consent"]);
  // All valid + consent + empty honeypot: enabled.
  live = validateLiveEnquiry({ ...validEnquiry, website: "" });
  assert.equal(live.isValid, true);
  assert.deepEqual(live.errors, {});
  // Filled honeypot keeps submit disabled even when fields are valid.
  live = validateLiveEnquiry({ ...validEnquiry, website: "spam" });
  assert.equal(live.isValid, false);
  assert.equal(isFormValid({}, ""), true);
  assert.equal(isFormValid({}, "x"), false);
  assert.equal(isFormValid({ name: "err" }, ""), false);
  // Counter state.
  assert.deepEqual(characterCounter("hello", 5000), {
    count: 5, max: 5000, remaining: 4995, nearLimit: false,
  });
  assert.equal(characterCounter("x".repeat(4600), 5000).nearLimit, true);
});

test("live validation: all four enquiry forms wire live state and disabled submit", () => {
  const forms = [
    "src/experience/ContactForm.tsx",
    "src/App.tsx",
    "src/experience/IntakeForm.tsx",
    "src/experience/FeasibilityCheck.tsx",
  ];
  for (const rel of forms) {
    const source = read(rel);
    assert.match(source, /useLiveValidation/, rel);
    assert.match(source, /onBlurCapture=\{live\.onBlurCapture\}/, rel);
    assert.match(source, /!live\.isValid/, `${rel} disabled until valid`);
    assert.match(source, /submit-hint/, `${rel} disabled reason hint`);
    assert.match(source, /aria-live="polite"/, `${rel} live errors`);
    assert.match(source, /sanitizeFieldValue/, `${rel} input filtering`);
    assert.match(source, /markAllTouched/, `${rel} submit backstop`);
  }
  // Character counters on message fields.
  assert.match(read("src/experience/ContactForm.tsx"), /field-counter/);
  assert.match(read("src/App.tsx"), /field-counter/);
});
