import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_OPEN_OPPORTUNITIES_PER_SOCIETY,
  assertOpportunityClosable,
  assertOpportunityEditable,
  assertOpportunityPublishable,
  assertOpportunitySubmittable,
  interestStateForReview,
} from "./opportunity-policy";

test("only draft opportunities can be edited and submitted", () => {
  assert.doesNotThrow(() => assertOpportunityEditable("DRAFT"));
  assert.doesNotThrow(() => assertOpportunitySubmittable("DRAFT"));
  assert.throws(() => assertOpportunityEditable("PUBLISHED"), /draft/);
  assert.throws(() => assertOpportunitySubmittable("CLOSED"), /draft/);
});

// Prompt J Run 4 (N3): publish:true on create and the society publish
// endpoint no longer publish straight to public — they submit for
// review (UNDER_REVIEW). Only an Admin publishes, and only an
// UNDER_REVIEW opportunity can be published.
test("only an under-review opportunity can be published by an admin", () => {
  assert.doesNotThrow(() => assertOpportunityPublishable("UNDER_REVIEW"));
  assert.throws(() => assertOpportunityPublishable("DRAFT"), /under review/);
  assert.throws(() => assertOpportunityPublishable("CLOSED"), /under review/);
  assert.equal(MAX_OPEN_OPPORTUNITIES_PER_SOCIETY, 5);
});

test("an opportunity cannot be closed twice", () => {
  assert.doesNotThrow(() => assertOpportunityClosable("PUBLISHED"));
  assert.throws(() => assertOpportunityClosable("CLOSED"), /already closed/);
});

test("interest workflow keeps database and review states aligned", () => {
  assert.equal(interestStateForReview("RECEIVED"), "PENDING");
  assert.equal(interestStateForReview("REVIEWING"), "PENDING");
  assert.equal(interestStateForReview("SHORTLISTED"), "ACCEPTED");
  assert.equal(interestStateForReview("DECLINED"), "DECLINED");
});
