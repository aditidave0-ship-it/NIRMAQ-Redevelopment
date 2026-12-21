import { createHmac, timingSafeEqual } from "node:crypto";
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
  bound = false,
): Promise<void> {
  await writeAuditLog(database, {
    actorUserId: null,
    action: analyticsConsentAuditAction(choice),
    entityType: ANALYTICS_VISITOR_ENTITY_TYPE,
    entityId: visitorId,
    metadata: { choice, consentVersion: CONSENT_VERSION, bound },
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

// ---------------------------------------------------------------------------
// Signed-cookie binding (security audit 2026-12-21)
//
// The visitor id is a browser-generated UUID; anyone who learned it
// could read or flip that visitor's server-side choice. When a choice
// is recorded, the server now also sets an httpOnly cookie carrying an
// HMAC of the visitor id (keyed by RENOVA_AUTH_TOKEN_SECRET, the same
// server secret that protects email OTPs — domain-separated by the
// "ANALYTICS_VISITOR:" prefix). Records written with a cookie are
// marked bound in their audit metadata; afterwards, reading or
// changing a bound record requires presenting the matching cookie
// (signed-in requests are exempt: the identified ledger row is the
// record that matters, and the actor is audited). Records written
// before binding existed are unbound and bind on their next write, so
// no existing visitor is locked out by the migration. If the secret
// is not configured, binding is unavailable and behaviour is exactly
// as before — the choice is still recorded.
export const ANALYTICS_VISITOR_COOKIE = "nirmaq_analytics_visitor";

function analyticsBindingSecret(
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const value = env.RENOVA_AUTH_TOKEN_SECRET?.trim();
  return value && value.length >= 32 ? value : null;
}

export function analyticsBindingAvailable(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return analyticsBindingSecret(env) !== null;
}

export function issueAnalyticsVisitorCookie(
  visitorId: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const secret = analyticsBindingSecret(env);
  if (!secret) return null;
  const signature = createHmac("sha256", secret)
    .update(`ANALYTICS_VISITOR:${visitorId}`)
    .digest("hex");
  return `v1.${visitorId}.${signature}`;
}

export function analyticsVisitorCookieValid(
  value: unknown,
  visitorId: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (typeof value !== "string" || value.length > 256) return false;
  const expected = issueAnalyticsVisitorCookie(visitorId, env);
  if (!expected) return false;
  const left = Buffer.from(value, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

export type AnonymousAnalyticsConsentRecord = {
  choice: AnalyticsConsentChoice;
  bound: boolean;
};

// Latest record including whether it was written under cookie binding.
export async function latestAnonymousAnalyticsConsentRecord(
  database: AppDb,
  visitorId: string,
): Promise<AnonymousAnalyticsConsentRecord | null> {
  const [latest] = await database
    .select({ action: auditLogs.action, metadata: auditLogs.metadata })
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
  const choice = analyticsConsentChoiceFromAction(latest.action);
  if (!choice) return null;
  let bound = false;
  try {
    bound =
      (JSON.parse(latest.metadata ?? "{}") as { bound?: unknown }).bound ===
      true;
  } catch {
    bound = false;
  }
  return { choice, bound };
}
