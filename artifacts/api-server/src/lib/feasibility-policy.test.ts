import assert from "node:assert/strict";
import test from "node:test";
import {
  assessmentHasPublishableContent,
  assertFeasibilityOwnership,
  assertFeasibilityTransition,
  canSocietyEditFeasibility,
  documentContentMatchesType,
  FEASIBILITY_STATUSES,
  isOpenFeasibilityStatus,
  MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY,
  requiresMissingInformation,
  STALE_FEASIBILITY_DRAFT_DAYS,
} from "./feasibility-policy";

test("feasibility uses only the approved workflow statuses", () => {
  assert.deepEqual(FEASIBILITY_STATUSES, [
    "DRAFT",
    "SUBMITTED",
    "IN_REVIEW",
    "MORE_INFORMATION_REQUIRED",
    "ASSESSMENT_READY",
    "CLOSED",
  ]);
});

test("societies may edit drafts and requests returned for information", () => {
  assert.equal(canSocietyEditFeasibility("DRAFT"), true);
  assert.equal(canSocietyEditFeasibility("MORE_INFORMATION_REQUIRED"), true);
  assert.equal(canSocietyEditFeasibility("IN_REVIEW"), false);
  assert.equal(canSocietyEditFeasibility("ASSESSMENT_READY"), false);
});

test("invalid status jumps are rejected", () => {
  assert.doesNotThrow(() => assertFeasibilityTransition("DRAFT", "SUBMITTED"));
  assert.doesNotThrow(() =>
    assertFeasibilityTransition("IN_REVIEW", "ASSESSMENT_READY"),
  );
  assert.throws(
    () => assertFeasibilityTransition("DRAFT", "ASSESSMENT_READY"),
    /Status cannot move/,
  );
});

test("ownership failures are indistinguishable from a missing request", () => {
  assert.doesNotThrow(() =>
    assertFeasibilityOwnership("society-a", "society-a"),
  );
  assert.throws(
    () => assertFeasibilityOwnership("society-b", "society-a"),
    /not found/,
  );
  assert.equal(requiresMissingInformation("MORE_INFORMATION_REQUIRED"), true);
});

test("document type validation checks file signatures rather than trusting headers", () => {
  assert.equal(documentContentMatchesType(Buffer.from("%PDF-1.7"), "application/pdf"), true);
  assert.equal(documentContentMatchesType(Buffer.from("not a pdf"), "application/pdf"), false);
  assert.equal(documentContentMatchesType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"), true);
  assert.equal(documentContentMatchesType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png"), true);
});

// Prompt J Run 2 follow-up, Task 11 (C4) — the open-request cap and the
// stale-DRAFT window are decided numbers, pinned so a quiet edit cannot
// reopen unlimited accumulation: 5 open requests per society (one day's
// worth of creations), stale after 30 days with no activity.
test("the open-request cap is 5 per society and stale drafts close after 30 days", () => {
  assert.equal(MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY, 5);
  assert.equal(STALE_FEASIBILITY_DRAFT_DAYS, 30);
  for (const status of FEASIBILITY_STATUSES)
    assert.equal(
      isOpenFeasibilityStatus(status),
      status !== "CLOSED",
      `${status} should ${status === "CLOSED" ? "not " : ""}count as open`,
    );
});

// Audit 20 Dec 2026 (workstream C) — an assessment row with every
// optional field empty must not be publishable to the society.
test("an empty assessment is not publishable, one substantive field is", () => {
  assert.equal(assessmentHasPublishableContent({}), false);
  assert.equal(
    assessmentHasPublishableContent({
      existingProperty: null,
      professionalNotes: "   ",
      keyConstraints: "",
    }),
    false,
  );
  assert.equal(
    assessmentHasPublishableContent({
      professionalNotes: "TEST ONLY professional assessment",
    }),
    true,
  );
  assert.equal(
    assessmentHasPublishableContent({ keyConstraints: "TEST ONLY constraint" }),
    true,
  );
});
