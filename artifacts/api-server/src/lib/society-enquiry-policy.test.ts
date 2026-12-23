import assert from "node:assert/strict";
import test from "node:test";
import { MAHARASHTRA_DISTRICTS } from "./maharashtra-locations";
import {
  checkSocietyLocation,
  idempotencyKeySchema,
  isGoogleLocationUrl,
  societyDocumentNameMatchesType,
  societyEnquiryPayloadHash,
  societyEnquirySchema,
  societyEnquiryTotals,
} from "./society-enquiry-policy";

const validSubmission = {
  societyName: "Example Cooperative Housing Society",
  ctsNumber: "CTS 1234",
  districtCode: "483", // Mumbai Suburban
  talukaCode: "7179", // Andheri
  villageLocality: "Andheri West",
  address: "Example Road, Andheri West, Mumbai",
  googleLocation: "https://maps.app.goo.gl/example",
  plotAreaSqm: 2500.5,
  roadWidth: { kind: "preset", metres: 13 },
  buildingAgeYears: 42,
  residentialMembers: 80,
  commercialMembers: 4,
  residentialCarpetSqft: 52000,
  commercialCarpetSqft: 3000,
  remarks: "Please guide us on redevelopment.",
  contactName: "Society Secretary",
  phone: "+91 98765 43210",
  email: "SECRETARY@EXAMPLE.COM",
  consent: true,
  marketingConsent: false,
  website: "",
};

test("a complete society submission parses and normalises", () => {
  const parsed = societyEnquirySchema.parse(validSubmission);
  assert.equal(parsed.email, "secretary@example.com");
  assert.equal(parsed.website, null);
  assert.deepEqual(parsed.roadWidth, { kind: "preset", metres: 13 });
});

test("optional fields may be absent, null or blank", () => {
  const parsed = societyEnquirySchema.parse({
    societyName: "Example Society",
    districtCode: "482", // Mumbai (no talukas in LGD)
    address: "",
    googleLocation: "https://www.google.com/maps/place/Example",
    residentialMembers: 10,
    commercialMembers: 0,
    contactName: "Secretary",
    phone: "9876543210",
    email: "",
    consent: true,
    marketingConsent: true,
  });
  assert.equal(parsed.ctsNumber, null);
  assert.equal(parsed.talukaCode, null);
  assert.equal(parsed.address, null);
  assert.equal(parsed.email, null);
  assert.equal(parsed.roadWidth, null);
  assert.equal(parsed.plotAreaSqm, null);
});

test("address or a Google location is required", () => {
  const {
    address: _address,
    googleLocation: _google,
    ...rest
  } = validSubmission;
  assert.equal(societyEnquirySchema.safeParse(rest).success, false);
  assert.equal(
    societyEnquirySchema.safeParse({ ...rest, address: "  " }).success,
    false,
  );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...rest,
      googleLocation: "https://maps.google.co.in/?q=example",
    }).success,
    true,
  );
});

test("only Google https links count as a Google location", () => {
  assert.equal(isGoogleLocationUrl("https://maps.app.goo.gl/abc"), true);
  assert.equal(isGoogleLocationUrl("https://goo.gl/maps/abc"), true);
  assert.equal(isGoogleLocationUrl("https://www.google.com/maps"), true);
  assert.equal(isGoogleLocationUrl("https://maps.google.co.in/maps"), true);
  assert.equal(isGoogleLocationUrl("http://maps.app.goo.gl/abc"), false);
  assert.equal(isGoogleLocationUrl("https://example.com/maps"), false);
  assert.equal(isGoogleLocationUrl("https://google.com.evil.example/"), false);
  assert.equal(isGoogleLocationUrl("not a url"), false);
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      googleLocation: "https://example.com/place",
    }).success,
    false,
  );
});

test("road width presets are the approved list; other/not_sure pass", () => {
  for (const metres of [6, 7.5, 9, 12, 13, 15, 18, 24, 30, 45, 60])
    assert.equal(
      societyEnquirySchema.safeParse({
        ...validSubmission,
        roadWidth: { kind: "preset", metres },
      }).success,
      true,
      `preset ${metres}`,
    );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      roadWidth: { kind: "preset", metres: 10 },
    }).success,
    false,
  );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      roadWidth: { kind: "other", metres: 10.5 },
    }).success,
    true,
  );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      roadWidth: { kind: "other", metres: 0 },
    }).success,
    false,
  );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      roadWidth: { kind: "not_sure" },
    }).success,
    true,
  );
  assert.equal(
    societyEnquirySchema.safeParse({
      ...validSubmission,
      roadWidth: { kind: "not_sure", metres: 12 },
    }).success,
    false,
  );
});

test("members are non-negative integers and areas non-negative", () => {
  for (const patch of [
    { residentialMembers: -1 },
    { commercialMembers: 1.5 },
    { plotAreaSqm: -10 },
    { residentialCarpetSqft: -1 },
    { commercialCarpetSqft: Number.NaN },
    { buildingAgeYears: -2 },
  ])
    assert.equal(
      societyEnquirySchema.safeParse({ ...validSubmission, ...patch }).success,
      false,
      JSON.stringify(patch),
    );
});

test("phone, email, consent, marketing and honeypot are enforced", () => {
  for (const patch of [
    { phone: "call me" },
    { phone: "123" },
    { email: "not-an-email" },
    { consent: false },
    { marketingConsent: undefined },
    { website: "https://spam.example" },
    { unknownField: true },
  ])
    assert.equal(
      societyEnquirySchema.safeParse({ ...validSubmission, ...patch }).success,
      false,
      JSON.stringify(patch),
    );
});

test("district and taluka must exist and belong together", () => {
  assert.deepEqual(checkSocietyLocation(MAHARASHTRA_DISTRICTS, "483", "7179"), {
    ok: true,
    districtName: "Mumbai Suburban",
    talukaName: "Andheri",
  });
  assert.deepEqual(checkSocietyLocation(MAHARASHTRA_DISTRICTS, "482", null), {
    ok: true,
    districtName: "Mumbai",
    talukaName: null,
  });
  const wrongDistrict = checkSocietyLocation(
    MAHARASHTRA_DISTRICTS,
    "482",
    "7179",
  );
  assert.equal(wrongDistrict.ok, false);
  if (!wrongDistrict.ok) assert.equal(wrongDistrict.field, "talukaCode");
  const unknown = checkSocietyLocation(MAHARASHTRA_DISTRICTS, "9999", null);
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.field, "districtCode");
});

test("idempotency key must be a bounded token", () => {
  assert.equal(
    idempotencyKeySchema.safeParse("550e8400-e29b-41d4-a716-446655440000")
      .success,
    true,
  );
  assert.equal(idempotencyKeySchema.safeParse(undefined).success, false);
  assert.equal(idempotencyKeySchema.safeParse("short").success, false);
  assert.equal(
    idempotencyKeySchema.safeParse("has spaces in it........").success,
    false,
  );
});

test("payload hash is stable across key order and blank spellings", () => {
  const first = societyEnquirySchema.parse(validSubmission);
  const second = societyEnquirySchema.parse({
    ...validSubmission,
    email: "secretary@example.com",
    website: undefined,
  });
  assert.equal(
    societyEnquiryPayloadHash(first),
    societyEnquiryPayloadHash(second),
  );
  const changed = societyEnquirySchema.parse({
    ...validSubmission,
    residentialMembers: 81,
  });
  assert.notEqual(
    societyEnquiryPayloadHash(first),
    societyEnquiryPayloadHash(changed),
  );
});

test("totals are computed server-side from the parts", () => {
  assert.deepEqual(
    societyEnquiryTotals({
      residentialMembers: 80,
      commercialMembers: 4,
      residentialCarpetSqft: 52000,
      commercialCarpetSqft: 3000,
    }),
    { totalMembers: 84, totalCarpetSqft: 55000 },
  );
  assert.deepEqual(
    societyEnquiryTotals({
      residentialMembers: 10,
      commercialMembers: 0,
      residentialCarpetSqft: null,
      commercialCarpetSqft: null,
    }),
    { totalMembers: 10, totalCarpetSqft: null },
  );
  assert.deepEqual(
    societyEnquiryTotals({
      residentialMembers: 10,
      commercialMembers: 0,
      residentialCarpetSqft: null,
      commercialCarpetSqft: 500,
    }),
    { totalMembers: 10, totalCarpetSqft: 500 },
  );
});

test("document file name must match its content type", () => {
  assert.equal(
    societyDocumentNameMatchesType("property-card.pdf", "application/pdf"),
    true,
  );
  assert.equal(societyDocumentNameMatchesType("scan.JPG", "image/jpeg"), true);
  assert.equal(societyDocumentNameMatchesType("scan.jpeg", "image/jpeg"), true);
  assert.equal(societyDocumentNameMatchesType("scan.png", "image/png"), true);
  assert.equal(societyDocumentNameMatchesType("scan.pdf", "image/png"), false);
  assert.equal(societyDocumentNameMatchesType("scan.gif", "image/gif"), false);
});
