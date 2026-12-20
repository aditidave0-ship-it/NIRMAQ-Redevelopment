import test from "node:test";
import assert from "node:assert/strict";
import {
  buildAdminEnquiryQuery,
  enquiryHistoryLabel,
  enquirySourceLabel,
  mergeEnquiryUpdate,
} from "../src/platform/admin-enquiries.ts";

const item = {
  id: "e1",
  reference: "REQ-2026-ABC",
  name: "Society Secretary",
  organizationName: "Example CHS",
  email: "secretary@example.com",
  phone: "+91 98765 43210",
  city: "Mumbai",
  actorType: "Housing Society",
  experienceYears: null,
  message: "Please review our feasibility.",
  source: "FEASIBILITY_PRELIMINARY",
  status: "NEW",
  assignedToUserId: null,
  assignedToName: null,
  closedAt: null,
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
};

test("partial PATCH response merges without wiping enquiry fields", () => {
  const merged = mergeEnquiryUpdate(item, {
    id: "e1",
    reference: "REQ-2026-ABC",
    status: "IN_REVIEW",
    assignedToUserId: "admin-1",
  });
  assert.equal(merged.status, "IN_REVIEW");
  assert.equal(merged.name, "Society Secretary");
  assert.equal(merged.message, "Please review our feasibility.");
  assert.equal(merged.email, "secretary@example.com");
});

test("preliminary and detailed feasibility sources are labelled distinctly", () => {
  assert.equal(
    enquirySourceLabel("FEASIBILITY_PRELIMINARY"),
    "Preliminary feasibility",
  );
  assert.equal(
    enquirySourceLabel("FEASIBILITY_DETAILED"),
    "Detailed feasibility",
  );
  assert.equal(enquirySourceLabel("WEBSITE"), "Website enquiry");
});

test("history labels surface discussion notes and status changes", () => {
  assert.equal(
    enquiryHistoryLabel({
      id: "h1",
      actorUserId: "a1",
      actorName: "Team Member",
      action: "ENQUIRY_UPDATED",
      metadata: { note: "Spoke to secretary; documents awaited." },
      createdAt: item.createdAt,
    }),
    "Note: Spoke to secretary; documents awaited.",
  );
  assert.equal(
    enquiryHistoryLabel({
      id: "h2",
      actorUserId: "a1",
      actorName: "Team Member",
      action: "ENQUIRY_UPDATED",
      metadata: { status: "CONTACTED", assignedToUserId: null },
      createdAt: item.createdAt,
    }),
    "Status → CONTACTED · Unassigned",
  );
  assert.match(
    enquiryHistoryLabel({
      id: "h3",
      actorUserId: null,
      actorName: null,
      action: "ENQUIRY_CREATED",
      metadata: { source: "FEASIBILITY_DETAILED" },
      createdAt: item.createdAt,
    }),
    /Detailed feasibility/,
  );
});

test("filter query only includes set filters and trims search", () => {
  assert.equal(
    buildAdminEnquiryQuery({ status: "", source: "", search: "  " }),
    "",
  );
  assert.equal(
    buildAdminEnquiryQuery({
      status: "NEW",
      source: "FEASIBILITY_DETAILED",
      search: " Chembur ",
    }),
    "?status=NEW&source=FEASIBILITY_DETAILED&search=Chembur",
  );
});
