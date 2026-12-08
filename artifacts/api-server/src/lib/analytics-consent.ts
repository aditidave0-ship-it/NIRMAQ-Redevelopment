import { and, desc, eq } from "drizzle-orm";
import { auditLogs, type AppDb } from "@workspace/db";
import { writeAuditLog, type AuditDb } from "./audit";
import { CONSENT_VERSION } from "./consent-policy";

// Prompt J Run 4 follow-up (H3-1) — server-side analytics consent for
// ANONYMOUS visitors.
//
// The Phase B consent ledger (privacy_consent_events) cannot hold an
// anonymous visitor: its subject model is ENQUIRY | ACCOUNT and its email
// column is NOT NULL, and an anonymous visitor has neither an account nor
// an email. Inventing a fake email, or adding a VISITOR subject type,
// would need a migration — and the Phase B migration baseline forbids
// generating one. So anonymous analytics consent is recorded server-side
// in audit_logs instead: append-only, indexed by (entityType, entityId),
// and the latest row for a visitor id IS their current choice. Identified
// (signed-in) visitors are recorded in the ledger (ACCOUNT + ANALYTICS
// purpose, see lib/consent-policy.ts analyticsConsentEvent) AND here —
// the audit row is the browser-state source of truth the banner
// reconciles against, the ledger row is the DPDP record.
//
// The visitor id is a random UUID the browser generates and keeps in
// localStorage (see artifacts/renova/src/lib/analytics.ts). It identifies
// a browser, not a person: no email, no account, nothing linkable to a
// named individual is stored with it.
export const ANALYTICS_VISITOR_ENTITY_TYPE = "ANALYTICS_VISITOR";

export type AnalyticsConsentChoice = "granted" | "denied";

export function analyticsConsentAuditAction(
  choice: AnalyticsConsentChoice,
): string {
  return choice === "granted"
    ? "ANALYTICS_CONSENT_GRANTED"
    : "ANALYTICS_CONSENT_WITHDRAWN";
}

export function analyticsConsentChoiceFromAction(
  action: string,
): AnalyticsConsentChoice | null {
  if (action === "ANALYTICS_CONSENT_GRANTED") return "granted";
  if (action === "ANALYTICS_CONSENT_WITHDRAWN") return "denied";
  return null;
}

// Record an anonymous visitor's analytics choice. Append-only: a change
// of mind is a new row, never an edit.
export async function recordAnonymousAnalyticsConsent(
  database: AuditDb,
  visitorId: string,
  choice: AnalyticsConsentChoice,
): Promise<void> {
  await writeAuditLog(database, {
    actorUserId: null,
    action: analyticsConsentAuditAction(choice),
    entityType: ANALYTICS_VISITOR_ENTITY_TYPE,
    entityId: visitorId,
    metadata: { choice, consentVersion: CONSENT_VERSION },
  });
}

// The visitor's current server-side choice, or null if they never chose.
// Latest row wins.
export async function latestAnonymousAnalyticsConsent(
  database: AppDb,
  visitorId: string,
): Promise<AnalyticsConsentChoice | null> {
  const [latest] = await database
    .select({ action: auditLogs.action })
    .from(auditLogs)
    .where(
      and(
        eq(auditLogs.entityType, ANALYTICS_VISITOR_ENTITY_TYPE),
        eq(auditLogs.entityId, visitorId),
      ),
    )
    .orderBy(desc(auditLogs.createdAt))
    .limit(1);
  if (!latest) return null;
  return analyticsConsentChoiceFromAction(latest.action);
}
