import assert from "node:assert/strict";
import test from "node:test";
import {
  checkReadiness,
  requiredSchemaColumns,
  resetReadinessCacheForTests,
} from "./health";

test("readiness covers authentication, marketplace, feasibility, and audit storage", () => {
  const targets = new Set(
    requiredSchemaColumns.map(([table, column]) => `${table}.${column}`),
  );

  for (const target of [
    "users.email_verified_at",
    "auth_tokens.id",
    "enquiries.id",
    "enquiry_email_jobs.id",
    "professional_profiles.id",
    "redevelopment_opportunities.id",
    "opportunity_interests.review_status",
    "feasibility_requests.status",
    "feasibility_documents.id",
    "feasibility_assessments.id",
    "feasibility_status_history.id",
    "audit_logs.id",
  ]) {
    assert.equal(targets.has(target), true, `${target} should block readiness`);
  }
});

test("readiness result is cached for 30s (H5)", async () => {
  resetReadinessCacheForTests();
  const first = await checkReadiness();
  const second = await checkReadiness(Date.now() + 1_000);
  assert.equal(first.fresh, true);
  assert.equal(second.fresh, false);
  assert.equal(second.ready, first.ready);
  resetReadinessCacheForTests();
});
