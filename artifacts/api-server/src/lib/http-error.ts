// Security audit 2026-12-21 — error-message allowlist for <500s.
//
// The central error handler used to pass `error.message` straight to the
// client for every status below 500. Most of those messages are crafted
// for users, but nothing enforced that: a library error carrying a
// status (body-parser, a future dependency, a database error annotated
// with 400) would leak its raw internal wording. Now only messages on
// this allowlist — every crafted client-facing message in the codebase —
// are shown; anything else becomes a generic per-status message. Adding
// a new user-facing error means adding its message here, deliberately.

const SAFE_CLIENT_ERROR_MESSAGES = new Set([
  "A withdrawn interest cannot be reviewed",
  "Additional verification is required. Please complete the verification challenge and try again.",
  "An approved sandbox service price is not available",
  "Assessment cannot be edited in this status",
  "Complete your Society profile before requesting feasibility",
  "Create a society profile before posting an opportunity",
  "Documents cannot be added in this status",
  "Documents reviewed must be documents uploaded for this request",
  "Feasibility request not found",
  "Idempotency key already used for another product",
  "Interest is already withdrawn",
  "Interest not found",
  "Invalid webhook signature",
  "Only draft opportunities can be edited",
  "Only draft opportunities can be submitted for review",
  "Only opportunities under review can be published",
  "Opportunity is no longer available",
  "Opportunity status changed. Reload before continuing.",
  "Order already paid by another payment",
  "Organization required",
  "Payment does not match the order",
  "Payment was not confirmed by the sandbox provider",
  "Receipt not found",
  "Record a professional assessment before publishing",
  "Request status changed. Reload before editing.",
  "Sandbox order needs reconciliation. Do not retry with a different key.",
  "Sandbox order not found",
  "This opportunity is already closed",
  "This request is under a legal, financial or security hold and cannot be fulfilled",
  "Too many requests. Please try again later.",
  "Unknown consent purpose",
  "Verify the requester's identity before fulfilling this request",
  "Webhook event payload changed",
  "Webhook requires the original request body",
  "You do not have permission to access this profile",
  "Your organization has already expressed interest",
]);

// Crafted messages that interpolate enum values only (never user input).
const SAFE_CLIENT_ERROR_PATTERNS = [
  /^Status cannot move from [A-Z_]+ to [A-Z_]+$/,
  /^Cannot move a privacy request from [A-Z_]+ to [A-Z_]+$/,
];

const GENERIC_MESSAGES: Record<number, string> = {
  400: "Invalid request",
  401: "Authentication required",
  403: "You do not have permission for this action",
  404: "Not found",
  409: "The request conflicts with the current state",
  413: "Request body is too large",
  415: "Unsupported media type",
  429: "Too many requests. Please try again later.",
};

export function clientErrorMessage(error: unknown, status: number): string {
  const message =
    error instanceof Error && typeof error.message === "string"
      ? error.message
      : "";
  if (
    message &&
    (SAFE_CLIENT_ERROR_MESSAGES.has(message) ||
      SAFE_CLIENT_ERROR_PATTERNS.some((pattern) => pattern.test(message)))
  )
    return message;
  return GENERIC_MESSAGES[status] ?? "Invalid request";
}
