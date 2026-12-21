import assert from "node:assert/strict";
import test from "node:test";
import { parseEmptyBody, phoneSchema } from "./validation";
import { enquirySchema, adminEnquiryQuerySchema } from "../routes/enquiries";

// Security audit 2026-12-21 (input validation sweep).
test("phone schema accepts Indian/international formats, rejects junk", () => {
  for (const phone of [
    "+91 98765 43210",
    "9876543210",
    "022-4890-1234",
    "(022) 4890 1234",
    "+1 (415) 555-0132",
  ])
    assert.equal(phoneSchema.safeParse(phone).success, true, phone);
  for (const phone of [
    "call-me-maybe",
    "12345",
    "+91 98765 43210 ext 9",
    "<script>alert(1)</script>",
    "9".repeat(16),
    "",
  ])
    assert.equal(phoneSchema.safeParse(phone).success, false, phone);
});

test("empty-body guard accepts absent/empty, rejects smuggled fields", () => {
  parseEmptyBody(undefined);
  parseEmptyBody({});
  assert.throws(() => parseEmptyBody({ status: "PUBLISHED" }));
  assert.throws(() => parseEmptyBody("publish"));
  assert.throws(() => parseEmptyBody([1]));
});

test("enquiry body rejects unknown fields and bad phones", () => {
  const valid = {
    name: "Society Secretary",
    organizationName: "Example Cooperative Housing Society",
    email: "secretary@example.com",
    phone: "+91 98765 43210",
    city: "Mumbai",
    actorType: "Housing Society" as const,
    message: "Please help us understand how to begin a feasibility review.",
    consent: true as const,
  };
  assert.equal(enquirySchema.safeParse(valid).success, true);
  assert.equal(
    enquirySchema.safeParse({ ...valid, role: "ADMIN" }).success,
    false,
  );
  assert.equal(
    enquirySchema.safeParse({ ...valid, phone: "not-a-phone" }).success,
    false,
  );
});

test("admin enquiry query rejects unknown params and bad pagination", () => {
  assert.equal(
    adminEnquiryQuerySchema.safeParse({ limit: "50", offset: "0" }).success,
    true,
  );
  assert.equal(
    adminEnquiryQuerySchema.safeParse({ debug: "1" }).success,
    false,
  );
  assert.equal(
    adminEnquiryQuerySchema.safeParse({ limit: "1e2" }).success,
    false,
  );
  assert.equal(
    adminEnquiryQuerySchema.safeParse({ offset: "99999999" }).success,
    false,
  );
});
