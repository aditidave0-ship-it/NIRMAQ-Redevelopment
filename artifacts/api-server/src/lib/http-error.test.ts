import assert from "node:assert/strict";
import test from "node:test";
import { clientErrorMessage } from "./http-error";

// Security audit 2026-12-21: <500 error messages are allowlisted.
test("crafted client messages pass through", () => {
  assert.equal(
    clientErrorMessage(new Error("Feasibility request not found"), 404),
    "Feasibility request not found",
  );
  assert.equal(
    clientErrorMessage(
      new Error("Status cannot move from DRAFT to CLOSED"),
      409,
    ),
    "Status cannot move from DRAFT to CLOSED",
  );
});

test("raw internal messages never leak under a <500 status", () => {
  assert.equal(
    clientErrorMessage(
      new Error(
        'duplicate key value violates unique constraint "users_email_key"',
      ),
      409,
    ),
    "The request conflicts with the current state",
  );
  assert.equal(
    clientErrorMessage(new Error("connect ECONNREFUSED 10.0.0.1:5432"), 400),
    "Invalid request",
  );
  assert.equal(clientErrorMessage("not an error", 404), "Not found");
  assert.equal(
    clientErrorMessage(new Error("Unknown consent purpose: <script>"), 400),
    "Invalid request",
  );
});
