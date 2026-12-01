import { auditLogs, type AppDb } from "@workspace/db";
import { logger } from "./logger";

// Prompt J Run 3 follow-up — audit-trail gaps (Run 3 low).
//
// audit_logs is the accountability record, but auth events, profile
// updates, retention-policy administration and email-job processing wrote
// nothing to it: after a suspected credential compromise there was no row
// for the login, the password change, or the retention-policy change.
// Every security-relevant mutation below now writes one row naming the
// actor, the action and the target.
//
// Conventions (matching the existing feasibility/enquiry writers):
//   * action is SCREAMING_SNAKE, entityType names the target table's
//     subject (USER, ORGANIZATION, RETENTION_POLICY, ENQUIRY_EMAIL_JOB);
//   * metadata is a JSON string, never containing a secret, token or
//     password;
//   * inside a transaction, use writeAuditLog so the change and its audit
//     row commit or roll back together; after a request has already
//     succeeded, use writeAuditLogBestEffort so a failed audit write is
//     logged and never fails the user's request.
//
// AUDIT_LOG retention: there is deliberately no delete/purge endpoint for
// audit_logs anywhere in the codebase, so an AUDIT_LOG retention policy
// cannot purge audit rows by code today. The policy change that would one
// day make rows eligible IS audited here (RETENTION_POLICY_CREATE /
// RETENTION_POLICY_UPDATE), so a purge can never be silently enabled.

export type AuditEntry = {
  actorUserId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
};

// A live database handle or a transaction handle: both expose insert().
export type AuditDb =
  | AppDb
  | Parameters<Parameters<AppDb["transaction"]>[0]>[0];

export async function writeAuditLog(
  database: AuditDb,
  entry: AuditEntry,
): Promise<void> {
  await database.insert(auditLogs).values({
    actorUserId: entry.actorUserId ?? null,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
  });
}

export async function writeAuditLogBestEffort(
  database: AuditDb,
  entry: AuditEntry,
): Promise<void> {
  try {
    await writeAuditLog(database, entry);
  } catch (error) {
    logger.warn(
      { operation: "audit-log", action: entry.action, error },
      "Audit log write failed; continuing without an audit row",
    );
  }
}
