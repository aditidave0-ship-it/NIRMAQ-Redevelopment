// NIRMAQ Phase B — consent ledger policy.
//
// The consent ledger is append-only: consent is recorded as an event, and a
// withdrawal is a new event. Nothing here updates or deletes an event, and
// no code path may treat a checkbox as a record — the event row is the
// record. Consent is versioned: CONSENT_VERSION identifies the wording the
// subject agreed to, so a wording change is a new version, not a silent
// reinterpretation of old consent.
export const CONSENT_VERSION = "v1";

// Prompt J Run 4 follow-up (H3-1): ANALYTICS joins ENQUIRY_RESPONSE.
// The purpose column is a free varchar(80), so adding a purpose needs no
// migration. Analytics consent is recorded in the same append-only ledger
// (see analyticsConsentEvent below) for identified subjects; anonymous
// visitors are recorded server-side too, in audit_logs keyed by their
// browser visitor id (see lib/analytics-consent.ts) — the ledger's
// subject model is ENQUIRY | ACCOUNT with a NOT NULL email, which an
// anonymous visitor has neither of, and inventing a fake email or a new
// subject type would need a migration the Phase B baseline forbids.
export const CONSENT_PURPOSES = ["ENQUIRY_RESPONSE", "ANALYTICS"] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];

export type ConsentAction = "GIVEN" | "WITHDRAWN";
export type ConsentSubjectType = "ENQUIRY" | "ACCOUNT";

function badRequest(message: string): never {
  const error = new Error(message);
  Object.assign(error, { status: 400 });
  throw error;
}

export function assertConsentPurpose(
  purpose: string,
): asserts purpose is ConsentPurpose {
  if (!(CONSENT_PURPOSES as readonly string[]).includes(purpose))
    badRequest(`Unknown consent purpose: ${purpose}`);
}

// The consent event recorded when an enquiry is accepted. Written in the
// same database transaction as the enquiry itself: either both persist or
// neither does.
export function consentEventForEnquiry(enquiry: {
  id: string;
  email: string;
  source: string;
  reference: string;
}) {
  return {
    subjectType: "ENQUIRY" as const,
    subjectId: enquiry.id,
    email: enquiry.email,
    purpose: "ENQUIRY_RESPONSE" as const,
    consentVersion: CONSENT_VERSION,
    action: "GIVEN" as const,
    actor: "SUBJECT",
    metadata: { source: enquiry.source, reference: enquiry.reference },
  };
}

// Prompt J Run 2, F7 — consent withdrawal. A withdrawal appends a
// WITHDRAWN event only: it never updates or deletes any row (not the
// enquiry, not the earlier GIVEN event, not the subject's account).
// Erasure is a separate path — K's deletion request (Option A: a verified
// request to the admin queue, team review, legal hold documented) — and a
// withdrawal must never be treated as one.
export function consentWithdrawalEvent(subject: {
  subjectType: ConsentSubjectType;
  subjectId: string;
  email: string;
  purpose: ConsentPurpose;
  reason?: string;
}) {
  return {
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    email: subject.email,
    purpose: subject.purpose,
    consentVersion: CONSENT_VERSION,
    action: "WITHDRAWN" as const,
    actor: "SUBJECT",
    metadata: {
      withdrawnVia: "consent-withdrawal-api",
      ...(subject.reason ? { reason: subject.reason } : {}),
    },
  };
}

// Prompt J Run 4 follow-up (H3-1) — analytics consent, same ledger,
// same rules: a grant appends GIVEN, a withdrawal appends WITHDRAWN;
// nothing is ever updated or deleted. Used only for identified subjects
// (signed-in users: subjectType ACCOUNT, subjectId the user id). The
// grant/withdrawal of analytics consent is also an audit event — the
// route records PRIVACY_CONSENT_GIVEN / PRIVACY_CONSENT_WITHDRAWN in
// audit_logs alongside the ledger row, so the consent history is visible
// from /privacy/consent/me (ledger) and from the audit trail.
export function analyticsConsentEvent(subject: {
  subjectType: ConsentSubjectType;
  subjectId: string;
  email: string;
  choice: "granted" | "denied";
}) {
  return {
    subjectType: subject.subjectType,
    subjectId: subject.subjectId,
    email: subject.email,
    purpose: "ANALYTICS" as const,
    consentVersion: CONSENT_VERSION,
    action: (subject.choice === "granted" ? "GIVEN" : "WITHDRAWN") as
      | "GIVEN"
      | "WITHDRAWN",
    actor: "SUBJECT",
    metadata: {
      recordedVia: "analytics-consent-api",
    },
  };
}
