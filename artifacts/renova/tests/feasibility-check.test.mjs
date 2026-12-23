import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  EMPTY_SOCIETY_ENQUIRY,
  ROAD_WIDTH_PRESETS,
  buildSocietyEnquiryPayload,
  isGoogleLocationLink,
  societyTotals,
  submitSocietyEnquiry,
  validateSocietyDocuments,
  validateSocietyEnquiry,
  validateSocietyEnquiryFields,
} from "../src/experience/feasibility-check.ts";
import { MAHARASHTRA_DISTRICTS } from "../src/data/maharashtra-locations.ts";

const mumbaiCity = MAHARASHTRA_DISTRICTS.find(
  (district) => district.talukas.length === 0,
);
const withTalukas = MAHARASHTRA_DISTRICTS.find(
  (district) => district.talukas.length > 0,
);

const FILLED = {
  ...EMPTY_SOCIETY_ENQUIRY,
  societyName: "Shanti Sagar CHS",
  ctsNumber: "1234/5",
  districtCode: withTalukas.code,
  talukaCode: withTalukas.talukas[0].code,
  villageLocality: "Andheri West",
  address: "Shanti Sagar CHS, Andheri West, Mumbai 400053",
  plotAreaSqm: "1672",
  roadWidth: "12",
  buildingAgeYears: "32",
  residentialMembers: "36",
  commercialMembers: "4",
  residentialCarpetSqft: "18000",
  commercialCarpetSqft: "2000",
  remarks: "Committee is ready to talk.",
  contactName: "Anita Desai",
  phone: "98200 12345",
  email: "secretary@society.in",
  consent: true,
};

test("defaults: consent and marketing unticked, commercial members 0, nothing prefilled", () => {
  assert.equal(EMPTY_SOCIETY_ENQUIRY.consent, false);
  assert.equal(EMPTY_SOCIETY_ENQUIRY.marketingConsent, false);
  assert.equal(EMPTY_SOCIETY_ENQUIRY.commercialMembers, "0");
  for (const [field, value] of Object.entries(EMPTY_SOCIETY_ENQUIRY)) {
    if (field === "commercialMembers" || typeof value === "boolean") continue;
    assert.equal(value, "", field);
  }
});

test("validation passes with only the required fields plus address", () => {
  assert.deepEqual(validateSocietyEnquiry(FILLED, MAHARASHTRA_DISTRICTS), []);
  const minimal = {
    ...EMPTY_SOCIETY_ENQUIRY,
    societyName: "Shanti Sagar CHS",
    districtCode: mumbaiCity.code,
    googleLocation: "https://maps.app.goo.gl/abc123",
    residentialMembers: "36",
    contactName: "Anita Desai",
    phone: "98200 12345",
    consent: true,
  };
  assert.deepEqual(validateSocietyEnquiry(minimal, MAHARASHTRA_DISTRICTS), []);
});

test("address OR Google location: at least one is required, bad links rejected", () => {
  const neither = validateSocietyEnquiryFields(
    { ...FILLED, address: "", googleLocation: "" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.match(neither.address, /at least one is needed/);

  const googleOnly = validateSocietyEnquiryFields(
    { ...FILLED, address: "", googleLocation: "https://www.google.com/maps/place/X" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.deepEqual(googleOnly, {});

  const badLink = validateSocietyEnquiryFields(
    { ...FILLED, googleLocation: "https://google.com.evil.example/maps" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.ok(badLink.googleLocation);
  assert.equal(isGoogleLocationLink("https://maps.google.co.in/?q=x"), true);
  assert.equal(isGoogleLocationLink("http://maps.app.goo.gl/abc"), false);
  assert.equal(isGoogleLocationLink("https://www.google.com/search?q=x"), false);
});

test("district/taluka: codes must belong together; zero-taluka district needs none", () => {
  assert.ok(mumbaiCity, "a zero-taluka district exists in the data");
  const wrongTaluka = validateSocietyEnquiryFields(
    { ...FILLED, talukaCode: "not-a-taluka" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.ok(wrongTaluka.talukaCode);

  const cityWithTaluka = validateSocietyEnquiryFields(
    { ...FILLED, districtCode: mumbaiCity.code, talukaCode: withTalukas.talukas[0].code },
    MAHARASHTRA_DISTRICTS,
  );
  assert.match(cityWithTaluka.talukaCode, /no talukas/);

  const noDistrict = validateSocietyEnquiryFields(
    { ...FILLED, districtCode: "", talukaCode: "" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.ok(noDistrict.districtCode);
});

test("road widths: approved presets, Other needs a number, Not sure allowed", () => {
  assert.deepEqual([...ROAD_WIDTH_PRESETS], [6, 7.5, 9, 12, 13, 15, 18, 24, 30, 45, 60]);
  assert.deepEqual(buildSocietyEnquiryPayload(FILLED).roadWidth, {
    kind: "preset",
    metres: 12,
  });
  assert.deepEqual(
    buildSocietyEnquiryPayload({ ...FILLED, roadWidth: "7.5" }).roadWidth,
    { kind: "preset", metres: 7.5 },
  );
  assert.deepEqual(
    buildSocietyEnquiryPayload({ ...FILLED, roadWidth: "not_sure" }).roadWidth,
    { kind: "not_sure" },
  );
  assert.equal(buildSocietyEnquiryPayload({ ...FILLED, roadWidth: "" }).roadWidth, null);
  assert.deepEqual(
    buildSocietyEnquiryPayload({ ...FILLED, roadWidth: "other", roadWidthOther: "10.5" })
      .roadWidth,
    { kind: "other", metres: 10.5 },
  );
  const otherBlank = validateSocietyEnquiryFields(
    { ...FILLED, roadWidth: "other", roadWidthOther: "" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.ok(otherBlank.roadWidthOther);
  const notAPreset = validateSocietyEnquiryFields(
    { ...FILLED, roadWidth: "8" },
    MAHARASHTRA_DISTRICTS,
  );
  assert.ok(notAPreset.roadWidth);
});

test("payload: exact API body, optionals omitted, marketing separate from consent", () => {
  const payload = buildSocietyEnquiryPayload(FILLED);
  assert.equal(payload.societyName, "Shanti Sagar CHS");
  assert.equal(payload.ctsNumber, "1234/5");
  assert.equal(payload.districtCode, withTalukas.code);
  assert.equal(payload.talukaCode, withTalukas.talukas[0].code);
  assert.equal(payload.plotAreaSqm, 1672);
  assert.equal(payload.residentialMembers, 36);
  assert.equal(payload.commercialMembers, 4);
  assert.equal(payload.consent, true);
  assert.equal(payload.marketingConsent, false);
  assert.equal(payload.website, "");

  const minimal = buildSocietyEnquiryPayload({
    ...EMPTY_SOCIETY_ENQUIRY,
    societyName: "Shanti Sagar CHS",
    districtCode: mumbaiCity.code,
    address: "Andheri West, Mumbai",
    residentialMembers: "36",
    contactName: "Anita Desai",
    phone: "98200 12345",
    consent: true,
    marketingConsent: true,
  });
  assert.equal(minimal.commercialMembers, 0);
  assert.equal(minimal.marketingConsent, true);
  for (const omitted of [
    "ctsNumber",
    "talukaCode",
    "villageLocality",
    "googleLocation",
    "plotAreaSqm",
    "buildingAgeYears",
    "residentialCarpetSqft",
    "commercialCarpetSqft",
    "remarks",
    "email",
  ])
    assert.equal(omitted in minimal, false, omitted);
  assert.throws(
    () => buildSocietyEnquiryPayload({ ...FILLED, consent: false }),
    /Consent is required/,
  );
});

test("live totals add members and carpet area", () => {
  assert.deepEqual(societyTotals(FILLED), {
    totalMembers: 40,
    totalCarpetSqft: 20000,
    hasCarpetArea: true,
  });
  assert.deepEqual(societyTotals(EMPTY_SOCIETY_ENQUIRY), {
    totalMembers: 0,
    totalCarpetSqft: 0,
    hasCarpetArea: false,
  });
});

test("documents: PDF/JPG/PNG only, 10 MB per file, at most 5, none is fine", () => {
  assert.equal(validateSocietyDocuments([]), null);
  assert.equal(
    validateSocietyDocuments([{ name: "plan.pdf", size: 1024, type: "application/pdf" }]),
    null,
  );
  assert.match(
    validateSocietyDocuments([{ name: "plan.docx", size: 1024, type: "" }]),
    /not an accepted/,
  );
  assert.match(
    validateSocietyDocuments([
      { name: "big.pdf", size: 11 * 1024 * 1024, type: "application/pdf" },
    ]),
    /too large/,
  );
  assert.match(
    validateSocietyDocuments(
      Array.from({ length: 6 }, (_, i) => ({
        name: `f${i}.png`,
        size: 10,
        type: "image/png",
      })),
    ),
    /at most 5/,
  );
});

test("submit: POST with idempotency key, then per-file uploads, then success", async () => {
  const calls = [];
  const result = await submitSocietyEnquiry(
    FILLED,
    [
      { name: "plan.pdf", size: 10, type: "application/pdf", lastModified: 1 },
      { name: "photo.jpg", size: 10, type: "image/jpeg", lastModified: 2 },
    ],
    {
      idempotencyKey: "test-key-1234",
      fetcher: async (url, init) => {
        calls.push(["POST", url, init]);
        return {
          ok: true,
          status: 201,
          json: async () => ({
            reference: "NIR-2026-ABC123",
            uploadToken: "token-xyz",
            totalMembers: 40,
            totalCarpetSqft: 20000,
          }),
        };
      },
      uploadDocument: async (reference, token, file, onProgress) => {
        calls.push(["PUT", reference, token, file.name]);
        onProgress(50);
        onProgress(100);
      },
    },
  );
  assert.equal(result.reference, "NIR-2026-ABC123");
  assert.equal(result.totalMembers, 40);
  assert.equal(calls[0][1], "/api/society-enquiries");
  assert.equal(calls[0][2].method, "POST");
  assert.equal(calls[0][2].headers["Idempotency-Key"], "test-key-1234");
  assert.equal(calls[0][2].headers["Content-Type"], "application/json");
  assert.equal(JSON.parse(calls[0][2].body).societyName, "Shanti Sagar CHS");
  assert.deepEqual(calls.slice(1), [
    ["PUT", "NIR-2026-ABC123", "token-xyz", "plan.pdf"],
    ["PUT", "NIR-2026-ABC123", "token-xyz", "photo.jpg"],
  ]);
});

test("submit: POST failure and upload failure are honest, never fake success", async () => {
  await assert.rejects(
    submitSocietyEnquiry(FILLED, [], {
      fetcher: async () => ({
        ok: false,
        status: 429,
        json: async () => ({ message: "Too many requests." }),
      }),
    }),
    /Too many requests/,
  );
  await assert.rejects(
    submitSocietyEnquiry(
      FILLED,
      [{ name: "plan.pdf", size: 10, type: "application/pdf", lastModified: 1 }],
      {
        fetcher: async () => ({
          ok: true,
          status: 201,
          json: async () => ({
            reference: "NIR-2026-ABC123",
            uploadToken: "token-xyz",
            totalMembers: 40,
            totalCarpetSqft: 20000,
          }),
        }),
        uploadDocument: async () => {
          throw new Error('"plan.pdf" could not be uploaded (error 500).');
        },
      },
    ),
    /saved with reference NIR-2026-ABC123/,
  );
});

test("page: six numbered sections, no Step wording, upload uses XHR PUT with token", () => {
  const page = readFileSync(
    new URL("../src/experience/FeasibilityCheck.tsx", import.meta.url),
    "utf8",
  );
  const logic = readFileSync(
    new URL("../src/experience/feasibility-check.ts", import.meta.url),
    "utf8",
  );
  for (const title of [
    "Society information",
    "Location",
    "Building details",
    "Members and carpet area",
    "Remarks and documents",
    "Your contact",
  ])
    assert.match(page, new RegExp(title), title);
  assert.doesNotMatch(page, /Step 0?1/);
  assert.doesNotMatch(page, /e\.g\./);
  assert.match(page, /MAHARASHTRA_DISTRICTS/);
  assert.match(page, /has no talukas/);
  assert.match(page, /Fields marked/);
  assert.match(page, /role="progressbar"/);
  assert.match(logic, /new XMLHttpRequest\(\)/);
  assert.match(logic, /xhr\.open\("PUT", url\)/);
  assert.match(logic, /x-upload-token/);
  assert.match(logic, /documents\?filename=/);
  assert.match(logic, /Idempotency-Key/);
});
