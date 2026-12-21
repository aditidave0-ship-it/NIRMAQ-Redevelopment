import test from "node:test";
import assert from "node:assert/strict";
import {
  buildRequirementEnquiryPayload,
  sendRequirementEnquiry,
} from "../src/experience/requirement-enquiry.ts";

const details = {
  societyName: "Harbour View CHS",
  location: "Chembur, Mumbai",
  societyType: "Co-operative Housing Society",
  memberCount: 52,
  buildingAge: 38,
  landType: "Leasehold",
  plotArea: 1200,
  conveyanceStatus: "In progress",
  structuralAudit: "Not sure",
  services: ["Feasibility review", "PMC support"],
  timeline: "Within 3 months",
  brief: "Committee is collecting information.",
  contactName: "Test Contact",
  contactRole: "Secretary",
  phone: "9876543210",
  email: "test@example.com",
  consent: true,
};

test("society requirements map to the existing enquiry payload", () => {
  const payload = buildRequirementEnquiryPayload(details);
  assert.equal(payload.name, "Test Contact");
  assert.equal(payload.organizationName, "Harbour View CHS");
  assert.equal(payload.city, "Chembur, Mumbai");
  assert.equal(payload.actorType, "Housing Society");
  assert.equal(payload.consent, true);
  assert.match(payload.message, /Member households: 52/);
  assert.match(
    payload.message,
    /Services requested: Feasibility review, PMC support/,
  );
  assert.match(payload.message, /Committee contact role: Secretary/);
});

test("requirements cannot be submitted without the enquiry consent", () => {
  assert.throws(
    () => buildRequirementEnquiryPayload({ ...details, consent: false }),
    /Consent is required/,
  );
});

test("submission delivers via Web3Forms and returns the enquiry reference", async () => {
  let requestUrl = "";
  let requestInit;
  const reference = await sendRequirementEnquiry(details, async (url, init) => {
    requestUrl = url;
    requestInit = init;
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
  assert.equal(requestUrl, "https://api.web3forms.com/submit");
  assert.equal(requestInit.method, "POST");
  const body = JSON.parse(requestInit.body);
  assert.equal(body.botcheck, false);
  assert.equal(body.replyto, "test@example.com");
  assert.match(reference, /^REQ-\d{4}-[A-Z0-9]{6}$/);
  assert.ok(body.subject.includes(reference));
});

test("honeypot value is passed through as botcheck", async () => {
  let body;
  await sendRequirementEnquiry(
    { ...details, website: "https://spam.example" },
    async (url, init) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    },
  );
  assert.equal(body.botcheck, true);
});

test("failed delivery rejects instead of reporting local success", async () => {
  await assert.rejects(
    sendRequirementEnquiry(
      details,
      async () =>
        new Response(JSON.stringify({ success: false, message: "Delivery unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        }),
    ),
    /Delivery unavailable/,
  );
});
