export const FEASIBILITY_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "IN_REVIEW",
  "MORE_INFORMATION_REQUIRED",
  "ASSESSMENT_READY",
  "CLOSED",
] as const;

export type FeasibilityStatus = (typeof FEASIBILITY_STATUSES)[number];

const transitions: Record<FeasibilityStatus, readonly FeasibilityStatus[]> = {
  DRAFT: ["SUBMITTED", "CLOSED"],
  SUBMITTED: ["IN_REVIEW", "MORE_INFORMATION_REQUIRED", "CLOSED"],
  IN_REVIEW: ["MORE_INFORMATION_REQUIRED", "ASSESSMENT_READY", "CLOSED"],
  MORE_INFORMATION_REQUIRED: ["SUBMITTED", "IN_REVIEW", "CLOSED"],
  ASSESSMENT_READY: ["CLOSED"],
  CLOSED: [],
};

export function assertFeasibilityOwnership(
  requestSocietyId: string,
  accountSocietyId: string | null,
): void {
  if (!accountSocietyId || requestSocietyId !== accountSocietyId) {
    const error = new Error("Feasibility request not found");
    Object.assign(error, { status: 404 });
    throw error;
  }
}

export function assertFeasibilityTransition(
  from: FeasibilityStatus,
  to: FeasibilityStatus,
): void {
  if (!transitions[from].includes(to)) {
    const error = new Error(`Status cannot move from ${from} to ${to}`);
    Object.assign(error, { status: 409 });
    throw error;
  }
}

export function canSocietyEditFeasibility(status: FeasibilityStatus): boolean {
  return status === "DRAFT" || status === "MORE_INFORMATION_REQUIRED";
}

// Prompt J Run 2 follow-up, Task 11 (C4) — the feasibility creation cap.
// Prompt L added a 5/day per-society creation rate, but no cap on how many
// requests a society can accumulate: 5 a day forever is ~150 open requests
// a month, each creating request + property-data + history rows plus admin
// triage work. The cap is on OPEN requests, so a society that finishes (or
// abandons) a request frees its slot:
// - OPEN is every status except CLOSED, including ASSESSMENT_READY (ready,
//   but still awaiting the admin close) and DRAFT (a draft still counts
//   until it is submitted or auto-closed as stale — see
//   lib/feasibility-maintenance.ts).
// - The number 5 matches the daily creation rate: a society can hold at
//   most one day's worth of creations open at once. A society doing genuine
//   repeat redevelopment work closes finished requests and reopens slots.
export const MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY = 5;

// Prompt J Run 2 follow-up, Task 11 (C4) — stale DRAFTs. A DRAFT with no
// activity for this long is abandoned, not in progress: the auto-close in
// lib/feasibility-maintenance.ts closes it (DRAFT -> CLOSED, history row,
// closedAt set) so it stops holding one of the 5 open slots. 30 days is
// far above any genuine pause between starting a draft and submitting it.
export const STALE_FEASIBILITY_DRAFT_DAYS = 30;

export function isOpenFeasibilityStatus(status: FeasibilityStatus): boolean {
  return status !== "CLOSED";
}

export function requiresMissingInformation(status: FeasibilityStatus): boolean {
  return status === "MORE_INFORMATION_REQUIRED";
}

// Audit 20 Dec 2026 (workstream C) — every assessment text field is
// optional in the schema, so an assessment row can exist with no
// substantive content at all. Publishing must require at least one
// non-empty professional field; otherwise the society is told
// "Assessment ready" and shown an empty assessment. Assumptions and
// documents-reviewed alone do not count: they support an assessment,
// they are not one.
export const ASSESSMENT_CONTENT_FIELDS = [
  "existingProperty",
  "plotInformation",
  "existingBuiltUpArea",
  "applicablePlanningInputs",
  "potentialDevelopmentInputs",
  "rehabilitationRequirement",
  "potentialSaleComponent",
  "parkingAmenityConsiderations",
  "keyConstraints",
  "professionalNotes",
] as const;

export type AssessmentContentField =
  (typeof ASSESSMENT_CONTENT_FIELDS)[number];

export function assessmentHasPublishableContent(
  assessment: Partial<Record<AssessmentContentField, string | null>>,
): boolean {
  return ASSESSMENT_CONTENT_FIELDS.some((field) => {
    const value = assessment[field];
    return typeof value === "string" && value.trim().length > 0;
  });
}

export function documentContentMatchesType(
  bytes: Uint8Array,
  contentType: string,
): boolean {
  if (contentType === "application/pdf")
    return bytes.length >= 5 && String.fromCharCode(...bytes.slice(0, 5)) === "%PDF-";
  if (contentType === "image/jpeg")
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (contentType === "image/png")
    return bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((value, index) => bytes[index] === value);
  return false;
}
