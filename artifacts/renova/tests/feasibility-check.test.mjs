import test from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_SOCIETY_STEP1,
  buildSocietyStep1EnquiryPayload,
  sendSocietyStep1Enquiry,
  validateSocietyStep1,
} from "../src/experience/feasibility-check.ts";

const FILLED = {
  ...EMPTY_SOCIETY_STEP1,
  plotAreaSqm: "1672",
  totalMembers: "40",
  residentialMembers: "36",
  commercialMembers: "4",
  totalAreaSqm: "1858",
  residentialAreaSqm: "1672",
  commercialAreaSqm: "186",
  buildingAgeYears: "32",
  societyName: "Shanti Sagar CHS",
  contactName: "Anita Desai",
  phone: "98200 12345",
  email: "secretary@society.in",
  consent: true,
};

test("Step 1 validation passes when bifurcations reconcile with totals", () => {
  assert.deepEqual(validateSocietyStep1(FILLED), []);
});

test("Step 1 validation blocks empty, unreconciled and consent-free submissions", () => {
  assert.ok(validateSocietyStep1(EMPTY_SOCIETY_STEP1).length > 0);

  const memberMismatch = validateSocietyStep1({
    ...FILLED,
    commercialMembers: "5",
  });
  assert.ok(
    memberMismatch.some((error) => error.includes("add up to the total")),
  );

  const areaMismatch = validateSocietyStep1({
    ...FILLED,
    commercialAreaSqm: "200",
  });
  assert.ok(
    areaMismatch.some((error) =>
      error.includes("add up to the total area consumed"),
    ),
  );

  const noConsent = validateSocietyStep1({ ...FILLED, consent: false });
  assert.ok(noConsent.some((error) => error.includes("consent")));
});

test("Step 1 enquiry payload carries her six fields in sq.m, no figures promised", () => {
  const payload = buildSocietyStep1EnquiryPayload(FILLED);
  assert.equal(payload.organizationName, "Shanti Sagar CHS");
  assert.equal(payload.actorType, "Housing Society");
  assert.equal(payload.source, "FEASIBILITY_PRELIMINARY");
  assert.equal(payload.consent, true);
  assert.match(payload.message, /Plot area: 1672 sq\.m/);
  assert.match(
    payload.message,
    /Number of existing members: 40 \(36 residential, 4 commercial\)/,
  );
  assert.match(
    payload.message,
    /Total area consumed by existing members: 1858 sq\.m \(1672 sq\.m residential, 186 sq\.m commercial\)/,
  );
  assert.match(payload.message, /Age of building: 32 years/);
  assert.doesNotMatch(payload.message, /₹/);
  assert.doesNotMatch(payload.message, /FSI/);
  assert.doesNotMatch(payload.message, /guarantee/i);
});

test("Step 1 send delivers via Web3Forms and returns the reference; failure is honest", async () => {
  let seenUrl = null;
  let seenBody = null;
  const reference = await sendSocietyStep1Enquiry(FILLED, async (url, init) => {
    seenUrl = url;
    seenBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({ success: true }),
    };
  });
  assert.match(reference, /^REQ-\d{4}-[A-Z0-9]{6}$/);
  assert.equal(seenUrl, "https://api.web3forms.com/submit");
  assert.equal(seenBody.organization, "Shanti Sagar CHS");
  assert.equal(seenBody.botcheck, false);

  await assert.rejects(
    sendSocietyStep1Enquiry(FILLED, async () => ({
      ok: false,
      json: async () => ({ success: false, message: "Too many requests." }),
    })),
    /Too many requests/,
  );
});
