export const OPPORTUNITY_STATUSES = [
  "DRAFT",
  "PUBLISHED",
  "UNDER_REVIEW",
  "CLOSED",
] as const;

export type OpportunityStatus = (typeof OPPORTUNITY_STATUSES)[number];

// Prompt J Run 4 follow-up (N3) — the open-opportunity cap, mirroring
// the feasibility cap (MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY = 5).
// A society posts an opportunity once per redevelopment cycle; 5 open
// (DRAFT, UNDER_REVIEW or PUBLISHED — every status except CLOSED) is far
// above any legitimate need. Enforced in-transaction with the society row
// locked, next to the 5/day rate (OPPORTUNITY_CREATE) — see
// routes/opportunities.ts.
export const MAX_OPEN_OPPORTUNITIES_PER_SOCIETY = 5;

function conflict(message: string): never {
  const error = new Error(message);
  Object.assign(error, { status: 409 });
  throw error;
}

export function assertOpportunityEditable(status: OpportunityStatus): void {
  if (status !== "DRAFT") conflict("Only draft opportunities can be edited");
}

// Prompt J Run 4 follow-up (N3) — publish is now a review gate, not a
// client flag. A society SUBMITS a draft for review (DRAFT ->
// UNDER_REVIEW, via the society publish endpoint); only an ADMIN
// publishes it (UNDER_REVIEW -> PUBLISHED, via POST
// /admin/opportunities/:id/publish). These two assertions are the two
// halves of that gate.
export function assertOpportunitySubmittable(status: OpportunityStatus): void {
  if (status !== "DRAFT")
    conflict("Only draft opportunities can be submitted for review");
}

export function assertOpportunityPublishable(status: OpportunityStatus): void {
  if (status !== "UNDER_REVIEW")
    conflict("Only opportunities under review can be published");
}

export function assertOpportunityClosable(status: OpportunityStatus): void {
  if (status === "CLOSED") conflict("This opportunity is already closed");
}

export function interestStateForReview(
  reviewStatus: "RECEIVED" | "REVIEWING" | "SHORTLISTED" | "DECLINED",
): "PENDING" | "ACCEPTED" | "DECLINED" {
  if (reviewStatus === "SHORTLISTED") return "ACCEPTED";
  if (reviewStatus === "DECLINED") return "DECLINED";
  return "PENDING";
}
