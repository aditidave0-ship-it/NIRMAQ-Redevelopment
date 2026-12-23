import { Router, type IRouter } from "express";
import { z } from "@workspace/api-zod";
import {
  and,
  count,
  desc,
  eq,
  gt,
  ilike,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import {
  auditLogs,
  authSessions,
  authTokens,
  enquiries,
  feasibilityDocuments,
  privacyConsentEvents,
  privacyRequestEvents,
  privacyRequests,
  privacyRetentionPolicies,
  requireDb,
} from "@workspace/db";
import {
  readSession,
  requireAuth,
  requireRole,
  sessionCookieSecure,
} from "../lib/session";
import {
  parseAdminListPagination,
  paginationLimit,
  paginationOffset,
  ADMIN_PAGE_LIMIT_MAX,
} from "../lib/pagination";
import { parseEmptyBody } from "../lib/validation";
import {
  assertConsentPurpose,
  analyticsConsentEvent,
  consentWithdrawalEvent,
  type ConsentPurpose,
} from "../lib/consent-policy";
import {
  ANALYTICS_VISITOR_COOKIE,
  analyticsBindingAvailable,
  analyticsVisitorCookieValid,
  issueAnalyticsVisitorCookie,
  latestAnonymousAnalyticsConsentRecord,
  recordAnonymousAnalyticsConsent,
} from "../lib/analytics-consent";
import {
  enforceAuthRateLimit,
  authRateLimitSubject,
  AUTH_RATE_LIMIT_POLICIES,
  type AuthRateLimitAction,
} from "../lib/auth-rate-limit";
import {
  ADMIN_SETTABLE_STATUSES,
  PRIVACY_REQUEST_STATUSES,
  PRIVACY_REQUEST_TYPES,
  PRIVACY_TERMINAL_STATUSES,
  RETENTION_CATEGORIES,
  assertFulfillable,
  assertPrivacyStatusTransition,
  isPrivacySchemaUnavailable,
  type PrivacyRequestStatus,
  type RetentionCategory,
} from "../lib/privacy-policy";
import {
  PRIVACY_STATUS_TOKEN_TTL_MS,
  PRIVACY_VERIFICATION_MAX_ATTEMPTS,
  PRIVACY_VERIFICATION_TTL_MS,
  PRIVACY_VERIFY_REQUEST_TTL_MS,
  hashPrivacyToken,
  issuePrivacyToken,
  privacyReference,
  verifyPrivacyTokenHash,
} from "../lib/privacy-tokens";
import {
  getEmailBrand,
  getEmailProvider,
  privacyRequestStatusEmail,
  privacyRequestVerificationEmail,
} from "../lib/email";
import { logger } from "../lib/logger";
import { writeAuditLog, writeAuditLogBestEffort } from "../lib/audit";

const router: IRouter = Router();

// Security audit 2026-12-21 (H6): cap unauthenticated verification-link
// reissues per request per rolling day (duplicate-submission refresh
// and status/reissue combined, counted from the event log).
const PRIVACY_REISSUE_MAX_PER_DAY = 3;
const PRIVACY_REISSUE_WINDOW_MS = 24 * 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// Schemas
// ---------------------------------------------------------------------------
// References are minted as PRV-<year>-<10 uppercase hex/alnum chars>
// (lib/privacy-tokens.ts); anything else is malformed, not a lookup.
const privacyReferenceSchema = z
  .string()
  .regex(/^PRV-\d{4}-[0-9A-Z]{10}$/, "Invalid privacy request reference");

const privacyRequestSubmitSchema = z
  .object({
    email: z
      .string()
      .trim()
      .email()
      .max(320)
      .transform((value) => value.toLowerCase()),
    type: z.enum(PRIVACY_REQUEST_TYPES),
    details: z.string().trim().min(2).max(2000).optional(),
  })
  .strict();
const privacyVerifySchema = z
  .object({
    token: z.string().min(32).max(256),
  })
  .strict();
const consentWithdrawSchema = z
  .object({
    subjectType: z.enum(["ENQUIRY", "ACCOUNT"]),
    subjectId: z.string().uuid(),
    purpose: z.string().trim().min(1).max(80).optional(),
    reason: z.string().trim().min(2).max(500).optional(),
  })
  .strict();
const adminConsentEventsQuerySchema = z
  .object({
    action: z.enum(["GIVEN", "WITHDRAWN"]).optional(),
    subjectType: z.enum(["ENQUIRY", "ACCOUNT"]).optional(),
    search: z.string().trim().min(1).max(160).optional(),
    limit: paginationLimit(ADMIN_PAGE_LIMIT_MAX),
    offset: paginationOffset,
  })
  .strict();
const adminPrivacyRequestQuerySchema = z
  .object({
    status: z.enum(PRIVACY_REQUEST_STATUSES).optional(),
    type: z.enum(PRIVACY_REQUEST_TYPES).optional(),
    search: z.string().trim().min(1).max(160).optional(),
    // Video-22 checklist (paginate long lists): see routes/enquiries.ts.
    limit: paginationLimit(ADMIN_PAGE_LIMIT_MAX),
    offset: paginationOffset,
  })
  .strict();
const adminPrivacyRequestUpdateSchema = z
  .object({
    status: z.enum(ADMIN_SETTABLE_STATUSES).optional(),
    note: z.string().trim().min(2).max(2000).optional(),
    holdReason: z.string().trim().min(2).max(500).optional(),
    holdReleased: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.status !== undefined ||
      value.note !== undefined ||
      value.holdReason !== undefined ||
      value.holdReleased !== undefined,
    "Provide at least one privacy request update",
  )
  .refine(
    (value) => !(value.holdReason !== undefined && value.holdReleased),
    "Set a hold reason or release the hold, not both",
  );
const adminPrivacyNoteSchema = z
  .object({
    note: z.string().trim().min(2).max(2000),
  })
  .strict();
// Prompt J Run 2, B7 — dual control (see the /verify route below). A
// verification needs TWO admins: the first requests it (confirm omitted
// or false), a DIFFERENT admin confirms it (confirm: true). A single
// free-text note no longer verifies anything on its own.
const adminPrivacyVerifySchema = z
  .object({
    note: z.string().trim().min(2).max(2000),
    confirm: z.boolean().optional(),
  })
  .strict();
const retentionPolicyCreateSchema = z
  .object({
    dataCategory: z.enum(RETENTION_CATEGORIES),
    retentionDays: z.number().int().min(0).max(36500).nullable(),
    description: z.string().trim().min(2).max(2000).optional(),
    legalBasis: z.string().trim().min(2).max(2000).optional(),
  })
  .strict();
const retentionPolicyUpdateSchema = z
  .object({
    retentionDays: z.number().int().min(0).max(36500).nullable().optional(),
    description: z.string().trim().min(2).max(2000).nullable().optional(),
    legalBasis: z.string().trim().min(2).max(2000).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.retentionDays !== undefined ||
      value.description !== undefined ||
      value.legalBasis !== undefined ||
      value.isActive !== undefined,
    "Provide at least one retention policy update",
  );

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
async function rateLimitPrivacyRequest(
  database: ReturnType<typeof requireDb>,
  request: { ip?: string },
  subject: string,
  action: "PRIVACY_REQUEST" | "PRIVACY_VERIFY",
) {
  const policy = AUTH_RATE_LIMIT_POLICIES[action];
  await enforceAuthRateLimit(
    database,
    action,
    authRateLimitSubject(request.ip || "unknown", "*"),
    { ...policy, limit: policy.limit * 10 },
  );
  await enforceAuthRateLimit(
    database,
    action,
    authRateLimitSubject("account", subject),
    policy,
  );
}

type PrivacyRequestRow = typeof privacyRequests.$inferSelect;
type PrivacyRequestEventRow = typeof privacyRequestEvents.$inferSelect;

// Prompt J Run 2, B7 — effective status-token expiry. The stored expiry
// is capped at 7 days from verification, so tokens issued under the old
// 90-day TTL stop working 7 days after verification instead of 90. The
// stored expiry still applies when it is sooner (it is, for every token
// issued after this change).
function statusTokenEffectiveExpiry(row: PrivacyRequestRow): Date | null {
  if (!row.statusTokenExpiresAt) return null;
  if (!row.verificationUsedAt) return row.statusTokenExpiresAt;
  const capped = new Date(
    row.verificationUsedAt.getTime() + PRIVACY_STATUS_TOKEN_TTL_MS,
  );
  return capped.getTime() < row.statusTokenExpiresAt.getTime()
    ? capped
    : row.statusTokenExpiresAt;
}

// Prompt J Run 2, B7 — privacy-specific rate limit for status reads.
// Per IP (10x the per-token policy, same pattern as the other privacy
// limiters) AND per presented token: the subject is a hash of the token's
// hash, so no token value ever lands in the rate-limit table. The window
// is the token TTL (7 days), so the per-token bucket is effectively a
// lifetime attempt cap — a successful read rotates the token, which
// starts a fresh bucket under the new token.
async function rateLimitPrivacyStatus(
  database: ReturnType<typeof requireDb>,
  request: { ip?: string },
  token: string | undefined,
) {
  const policy = AUTH_RATE_LIMIT_POLICIES["PRIVACY_STATUS"];
  await enforceAuthRateLimit(
    database,
    "PRIVACY_STATUS",
    authRateLimitSubject(request.ip || "unknown", "*"),
    { ...policy, limit: policy.limit * 10 },
  );
  if (token) {
    await enforceAuthRateLimit(
      database,
      "PRIVACY_STATUS",
      authRateLimitSubject("privacy-status-token", hashPrivacyToken(token)),
      policy,
    );
  }
}

function publicRequestView(row: PrivacyRequestRow) {
  return {
    id: row.id,
    reference: row.reference,
    email: row.email,
    type: row.type,
    status: row.status,
    details: row.details,
    underHold: row.holdReason !== null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    resolvedAt: row.resolvedAt,
    closedAt: row.closedAt,
  };
}

function adminRequestView(row: PrivacyRequestRow) {
  const now = new Date();
  const verificationStatus =
    row.verificationUsedAt !== null
      ? "VERIFIED"
      : row.verificationExpiresAt !== null &&
          row.verificationExpiresAt.getTime() <= now.getTime()
        ? "EXPIRED"
        : row.verificationTokenHash !== null
          ? "PENDING"
          : "NONE";
  return {
    ...publicRequestView(row),
    requesterUserId: row.requesterUserId,
    verificationStatus,
    verificationAttempts: row.verificationAttempts,
    holdReason: row.holdReason,
    holdByUserId: row.holdByUserId,
    resolvedByUserId: row.resolvedByUserId,
  };
}

// Events the requester may see. Admin notes and hold bookkeeping stay
// admin-only; the requester sees the lifecycle of their own request.
const SUBJECT_VISIBLE_ACTIONS = new Set([
  "SUBMITTED",
  "VERIFICATION_SENT",
  "VERIFIED",
  "STATUS_CHANGED",
  "FULFILLED",
  "REJECTED",
  "CLOSED",
  "MORE_INFORMATION_REQUIRED",
  // Prompt J Run 4 (N4): a status token re-issued after the requester
  // lost theirs — the requester sees that a fresh token was issued.
  "STATUS_TOKEN_REISSUED",
]);

function subjectEventView(event: PrivacyRequestEventRow) {
  return {
    id: event.id,
    action: event.action,
    createdAt: event.createdAt,
  };
}

function adminEventView(event: PrivacyRequestEventRow) {
  return {
    id: event.id,
    actorUserId: event.actorUserId,
    actorType: event.actorType,
    action: event.action,
    note: event.note,
    metadata: event.metadata,
    createdAt: event.createdAt,
  };
}

async function recordRequestEvent(
  tx: Parameters<Parameters<ReturnType<typeof requireDb>["transaction"]>[0]>[0],
  event: {
    requestId: string;
    actorUserId?: string | null;
    actorType: "SUBJECT" | "ADMIN" | "SYSTEM";
    action: string;
    note?: string | null;
    metadata?: Record<string, unknown>;
  },
) {
  const [row] = await tx
    .insert(privacyRequestEvents)
    .values({
      requestId: event.requestId,
      actorUserId: event.actorUserId ?? null,
      actorType: event.actorType,
      action: event.action,
      note: event.note ?? null,
      metadata: event.metadata ?? {},
    })
    .returning({ id: privacyRequestEvents.id });
  return row;
}

async function recordAudit(
  tx: Parameters<Parameters<ReturnType<typeof requireDb>["transaction"]>[0]>[0],
  entry: {
    actorUserId?: string | null;
    action: string;
    entityId: string;
    metadata: Record<string, unknown>;
  },
) {
  await tx.insert(auditLogs).values({
    actorUserId: entry.actorUserId ?? null,
    action: entry.action,
    entityType: "PRIVACY_REQUEST",
    entityId: entry.entityId,
    metadata: JSON.stringify(entry.metadata),
  });
}

// Email is best-effort everywhere in this module: a failed send is logged
// (without the address or any token) and never blocks the request itself.
async function sendVerificationEmail(
  email: string,
  reference: string,
  token: string,
): Promise<boolean> {
  try {
    const brand = getEmailBrand();
    await getEmailProvider(brand).send({
      to: email,
      ...privacyRequestVerificationEmail(brand, reference, token),
    });
    return true;
  } catch {
    logger.warn({ reference }, "Privacy verification email was not accepted");
    return false;
  }
}

async function sendStatusEmail(
  email: string,
  reference: string,
  status: string,
): Promise<boolean> {
  try {
    const brand = getEmailBrand();
    await getEmailProvider(brand).send({
      to: email,
      ...privacyRequestStatusEmail(brand, reference, status),
    });
    return true;
  } catch {
    logger.warn({ reference }, "Privacy status email was not accepted");
    return false;
  }
}

// ---------------------------------------------------------------------------
// Public: submit a privacy request
// ---------------------------------------------------------------------------
router.post("/privacy/requests", async (request, response, next) => {
  try {
    const input = privacyRequestSubmitSchema.parse(request.body);
    const database = requireDb();
    await rateLimitPrivacyRequest(
      database,
      request,
      input.email,
      "PRIVACY_REQUEST",
    );
    // An authenticated requester asking about their own account is already
    // identified by their session — no email round-trip is needed.
    let session: Awaited<ReturnType<typeof readSession>> = null;
    try {
      session = await readSession(request);
    } catch {
      session = null;
    }
    const selfRequest =
      session !== null &&
      session.email.toLowerCase() === input.email.toLowerCase();

    const result = await database.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(privacyRequests)
        .where(
          and(
            eq(privacyRequests.email, input.email),
            eq(privacyRequests.type, input.type),
            sql`${privacyRequests.status} NOT IN (${sql.join(
              PRIVACY_TERMINAL_STATUSES.map((status) => sql`${status}`),
              sql`, `,
            )})`,
          ),
        )
        .orderBy(desc(privacyRequests.createdAt))
        .limit(1);
      if (existing) {
        // Prompt J Run 2, C2 — duplicate protection: one open request per
        // email + type, answered NEUTRALLY. An unauthenticated probe must
        // not learn whether an open request exists, what its status is, or
        // anything about the victim's verification token:
        //   * the response is the same shape (and the same
        //     IDENTITY_PENDING wording) as a fresh submission;
        //   * a live verification token is NEVER rotated and no email is
        //     re-sent — re-submitting used to rotate the victim's token
        //     and invalidate the code in their inbox.
        // Two narrow exceptions, both owner-side, not prober-side:
        //   * the authenticated owner (selfRequest) may see their own
        //     real status, and may refresh their own token;
        //   * an already-EXPIRED token may be refreshed — the old token
        //     is dead, so the victim loses nothing, and a legitimate
        //     requester who lost the email is not locked out forever.
        //   * the requester's own email is the destination either way;
        //     no new information reaches the prober.
        const tokenExpired =
          !existing.verificationTokenHash ||
          !existing.verificationExpiresAt ||
          existing.verificationExpiresAt.getTime() <= Date.now();
        // H6: unauthenticated refreshes are capped per request/day.
        let reissueCapped = false;
        if (!selfRequest && existing.status === "IDENTITY_PENDING") {
          const [recent] = await tx
            .select({ value: count() })
            .from(privacyRequestEvents)
            .where(
              and(
                eq(privacyRequestEvents.requestId, existing.id),
                eq(privacyRequestEvents.action, "VERIFICATION_SENT"),
                gt(
                  privacyRequestEvents.createdAt,
                  new Date(Date.now() - PRIVACY_REISSUE_WINDOW_MS),
                ),
              ),
            );
          reissueCapped = (recent?.value ?? 0) > PRIVACY_REISSUE_MAX_PER_DAY;
        }
        if (
          existing.status === "IDENTITY_PENDING" &&
          (selfRequest || tokenExpired) &&
          !reissueCapped
        ) {
          const issued = issuePrivacyToken(PRIVACY_VERIFICATION_TTL_MS);
          const [refreshed] = await tx
            .update(privacyRequests)
            .set({
              verificationTokenHash: issued.tokenHash,
              verificationExpiresAt: issued.expiresAt,
              verificationUsedAt: null,
              // H6: never reset the attempt counter for an
              // unauthenticated duplicate; only the authenticated
              // owner refresh resets it.
              ...(selfRequest ? { verificationAttempts: 0 } : {}),
              updatedAt: new Date(),
            })
            .where(eq(privacyRequests.id, existing.id))
            .returning();
          await recordRequestEvent(tx, {
            requestId: existing.id,
            actorType: "SYSTEM",
            action: "VERIFICATION_SENT",
            metadata: {
              reason: selfRequest
                ? "owner-resubmission"
                : "duplicate-submission-expired-token",
            },
          });
          return {
            request: refreshed,
            verificationToken: issued.token,
            resend: true,
            duplicate: false,
            self: selfRequest,
          };
        }
        return {
          request: existing,
          verificationToken: null,
          resend: false,
          // Neutral duplicate: no rotation, no email, no status leak.
          duplicate: true,
          self: selfRequest,
        };
      }

      const reference = privacyReference();
      if (selfRequest && session) {
        const [created] = await tx
          .insert(privacyRequests)
          .values({
            reference,
            requesterUserId: session.userId,
            email: input.email,
            type: input.type,
            status: "SUBMITTED",
            details: input.details ?? null,
          })
          .returning();
        await recordRequestEvent(tx, {
          requestId: created.id,
          actorUserId: session.userId,
          actorType: "SUBJECT",
          action: "SUBMITTED",
          metadata: { type: input.type },
        });
        await recordRequestEvent(tx, {
          requestId: created.id,
          actorUserId: session.userId,
          actorType: "SUBJECT",
          action: "VERIFIED",
          metadata: { method: "session" },
        });
        return {
          request: created,
          verificationToken: null,
          resend: false,
          duplicate: false,
          self: true,
        };
      }

      const issued = issuePrivacyToken(PRIVACY_VERIFICATION_TTL_MS);
      const [created] = await tx
        .insert(privacyRequests)
        .values({
          reference,
          email: input.email,
          type: input.type,
          status: "IDENTITY_PENDING",
          details: input.details ?? null,
          verificationTokenHash: issued.tokenHash,
          verificationExpiresAt: issued.expiresAt,
          verificationAttempts: 0,
        })
        .returning();
      await recordRequestEvent(tx, {
        requestId: created.id,
        actorType: "SUBJECT",
        action: "SUBMITTED",
        metadata: { type: input.type },
      });
      await recordRequestEvent(tx, {
        requestId: created.id,
        actorType: "SYSTEM",
        action: "VERIFICATION_SENT",
        metadata: {},
      });
      return {
        request: created,
        verificationToken: issued.token,
        resend: false,
        duplicate: false,
        self: false,
      };
    });

    if (result.verificationToken) {
      await sendVerificationEmail(
        result.request.email,
        result.request.reference,
        result.verificationToken,
      );
    }
    // C2/H6: a duplicate from anyone but the authenticated owner gets
    // neutral wording, never the request's real status, and never its
    // reference — knowing an email must not disclose it.
    if (result.duplicate && !result.self) {
      return response.status(202).json({
        // H6: never return the existing request's reference to an
        // unauthenticated duplicate submission.
        reference: null,
        status: "IDENTITY_PENDING",
        message: "Check your email to verify this request",
      });
    }
    return response.status(202).json({
      // A refreshed duplicate (expired-token resend) is still an
      // unauthenticated duplicate: no reference (H6). Fresh submissions
      // and the authenticated owner keep theirs.
      reference:
        result.resend && !result.self ? null : result.request.reference,
      status: result.request.status,
      message:
        result.request.status === "IDENTITY_PENDING"
          ? "Check your email to verify this request"
          : "Your request has been submitted",
    });
  } catch (error) {
    if (isPrivacySchemaUnavailable(error))
      return response.status(503).json({
        error: "Privacy features are temporarily unavailable",
        code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
      });
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Public: verify a request with the emailed token
// ---------------------------------------------------------------------------
router.post(
  "/privacy/requests/:reference/verify",
  async (request, response, next) => {
    try {
      const reference = privacyReferenceSchema.parse(request.params.reference);
      const input = privacyVerifySchema.parse(request.body);
      const database = requireDb();
      await rateLimitPrivacyRequest(
        database,
        request,
        reference,
        "PRIVACY_VERIFY",
      );
      const verified = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(privacyRequests)
          .where(eq(privacyRequests.reference, reference))
          .limit(1)
          .for("update");
        if (!row) return { outcome: "NOT_FOUND" as const };
        // Prompt J Run 4 (N4) — status-token re-issue. A verified
        // requester who lost their status token has no re-issue path: the
        // admin verify route only acts on IDENTITY_PENDING requests, and
        // every status read rotates the token, so a lost rotated token
        // stranded them. The re-issue endpoint (POST .../status/reissue
        // below) emails a fresh verification link; presenting that fresh
        // token here — to an already-verified request — issues a fresh
        // status token instead of verifying again. The request's status
        // and verificationUsedAt are untouched, and the event is recorded
        // as STATUS_TOKEN_REISSUED, not VERIFIED. Anything else (wrong
        // or expired token, exhausted attempts) is the same neutral
        // outcome as before: no oracle about the request's state.
        if (row.status !== "IDENTITY_PENDING") {
          const now = new Date();
          if (
            row.verificationAttempts >= PRIVACY_VERIFICATION_MAX_ATTEMPTS ||
            !row.verificationTokenHash ||
            !row.verificationExpiresAt ||
            row.verificationExpiresAt.getTime() <= now.getTime()
          )
            return { outcome: "ALREADY_VERIFIED" as const };
          if (!verifyPrivacyTokenHash(input.token, row.verificationTokenHash)) {
            const attempts = row.verificationAttempts + 1;
            await tx
              .update(privacyRequests)
              .set({ verificationAttempts: attempts, updatedAt: now })
              .where(eq(privacyRequests.id, row.id));
            await recordRequestEvent(tx, {
              requestId: row.id,
              actorType: "SYSTEM",
              action: "VERIFICATION_FAILED",
              metadata: { attempts },
            });
            return { outcome: "INVALID" as const };
          }
          const statusToken = issuePrivacyToken(
            PRIVACY_STATUS_TOKEN_TTL_MS,
            now,
          );
          const [updated] = await tx
            .update(privacyRequests)
            .set({
              // Option B (Aditi, 9 Dec 2026): the verification link is
              // single-use — clear its hash on success so the same link
              // cannot be replayed; a replay gets the neutral 404.
              verificationTokenHash: null,
              verificationExpiresAt: null,
              statusTokenHash: statusToken.tokenHash,
              statusTokenExpiresAt: statusToken.expiresAt,
              updatedAt: now,
            })
            .where(eq(privacyRequests.id, row.id))
            .returning();
          await recordRequestEvent(tx, {
            requestId: row.id,
            actorType: "SUBJECT",
            action: "STATUS_TOKEN_REISSUED",
            metadata: { method: "email-token-reissue" },
          });
          const history = await tx
            .select()
            .from(privacyRequestEvents)
            .where(eq(privacyRequestEvents.requestId, row.id))
            .orderBy(desc(privacyRequestEvents.createdAt));
          return {
            outcome: "REISSUED" as const,
            request: updated,
            statusToken: statusToken.token,
            history: history
              .filter((event) => SUBJECT_VISIBLE_ACTIONS.has(event.action))
              .map(subjectEventView),
          };
        }
        const now = new Date();
        if (
          row.verificationAttempts >= PRIVACY_VERIFICATION_MAX_ATTEMPTS ||
          !row.verificationTokenHash ||
          !row.verificationExpiresAt ||
          row.verificationExpiresAt.getTime() <= now.getTime()
        )
          return { outcome: "EXPIRED" as const };
        if (!verifyPrivacyTokenHash(input.token, row.verificationTokenHash)) {
          const attempts = row.verificationAttempts + 1;
          await tx
            .update(privacyRequests)
            .set({ verificationAttempts: attempts, updatedAt: now })
            .where(eq(privacyRequests.id, row.id));
          await recordRequestEvent(tx, {
            requestId: row.id,
            actorType: "SYSTEM",
            action: "VERIFICATION_FAILED",
            metadata: { attempts },
          });
          return { outcome: "INVALID" as const };
        }
        const statusToken = issuePrivacyToken(PRIVACY_STATUS_TOKEN_TTL_MS, now);
        const [updated] = await tx
          .update(privacyRequests)
          .set({
            verificationUsedAt: now,
            // Option B (Aditi, 9 Dec 2026): clear the verification
            // token hash on success so the original emailed link
            // cannot be reused after verification.
            verificationTokenHash: null,
            verificationExpiresAt: null,
            status: "SUBMITTED",
            statusTokenHash: statusToken.tokenHash,
            statusTokenExpiresAt: statusToken.expiresAt,
            updatedAt: now,
          })
          .where(eq(privacyRequests.id, row.id))
          .returning();
        await recordRequestEvent(tx, {
          requestId: row.id,
          actorType: "SUBJECT",
          action: "VERIFIED",
          metadata: { method: "email-token" },
        });
        const history = await tx
          .select()
          .from(privacyRequestEvents)
          .where(eq(privacyRequestEvents.requestId, row.id))
          .orderBy(desc(privacyRequestEvents.createdAt));
        return {
          outcome: "VERIFIED" as const,
          request: updated,
          statusToken: statusToken.token,
          history: history
            .filter((event) => SUBJECT_VISIBLE_ACTIONS.has(event.action))
            .map(subjectEventView),
        };
      });
      // Prompt J Run 3 (privacy-reference oracle) — every failed
      // verification answers identically (404, same message), whether the
      // reference is unknown, already verified, expired, or the token is
      // wrong. The outcomes were 404/409/400 before, which told anyone
      // holding a reference whether it exists and whether it was verified.
      // The failed-attempt accounting above still runs for a wrong token.
      // A REISSUED outcome (N4) answers exactly like VERIFIED: the
      // caller proved ownership of the requester's inbox, so they get
      // the fresh status token.
      if (verified.outcome !== "VERIFIED" && verified.outcome !== "REISSUED")
        return response
          .status(404)
          .json({ error: "Privacy request not found" });
      return response.json({
        reference: verified.request.reference,
        status: verified.request.status,
        statusToken: verified.statusToken,
        history: verified.history,
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Public: email a fresh verification link to re-issue a lost status token
// ---------------------------------------------------------------------------
// Prompt J Run 4 (N4): status checks are effectively single-use — every
// successful read rotates the bearer, and there was no re-issue path once
// verified, so a requester who lost the rotated token could never check
// status again. This endpoint emails a fresh 1-hour verification link
// (same #verify= fragment form as the original, never a query string) to
// the request's email address; verifying with it issues a fresh status
// token (see the REISSUED branch in the verify endpoint above). The
// answer is neutral 202 whether or not the reference exists, so the
// endpoint cannot be used to probe for references. Rate-limited per
// reference (5/hr — the PRIVACY_REQUEST policy) so it cannot be used to
// flood the requester's inbox. For an IDENTITY_PENDING request this is
// simply a resend of the verification link (the fresh token replaces the
// pending one); for a verified request it is the re-issue path.
router.post(
  "/privacy/requests/:reference/status/reissue",
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const reference = privacyReferenceSchema.parse(request.params.reference);
      const database = requireDb();
      await rateLimitPrivacyRequest(
        database,
        request,
        reference,
        "PRIVACY_REQUEST",
      );
      const reissued = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(privacyRequests)
          .where(eq(privacyRequests.reference, reference))
          .limit(1)
          .for("update");
        if (!row) return null;
        // H6: terminal requests get no reissue, reissues are capped
        // per request/day, and the attempt counter is never reset by
        // this unauthenticated endpoint. All refusals keep the same
        // neutral 202, so none of this is an oracle.
        if (
          (PRIVACY_TERMINAL_STATUSES as readonly string[]).includes(row.status)
        )
          return null;
        const [recent] = await tx
          .select({ value: count() })
          .from(privacyRequestEvents)
          .where(
            and(
              eq(privacyRequestEvents.requestId, row.id),
              eq(privacyRequestEvents.action, "VERIFICATION_SENT"),
              gt(
                privacyRequestEvents.createdAt,
                new Date(Date.now() - PRIVACY_REISSUE_WINDOW_MS),
              ),
            ),
          );
        if ((recent?.value ?? 0) > PRIVACY_REISSUE_MAX_PER_DAY) return null;
        const now = new Date();
        const verification = issuePrivacyToken(
          PRIVACY_VERIFICATION_TTL_MS,
          now,
        );
        await tx
          .update(privacyRequests)
          .set({
            verificationTokenHash: verification.tokenHash,
            verificationExpiresAt: verification.expiresAt,
            updatedAt: now,
          })
          .where(eq(privacyRequests.id, row.id));
        await recordRequestEvent(tx, {
          requestId: row.id,
          actorType: "SYSTEM",
          action: "VERIFICATION_SENT",
          metadata: { method: "status-token-reissue" },
        });
        return { email: row.email, token: verification.token };
      });
      if (reissued) {
        await sendVerificationEmail(reissued.email, reference, reissued.token);
      }
      return response.status(202).json({
        message:
          "If we hold a request with this reference, a fresh verification link is on its way to the requester's email",
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Public: check a request's status with its status token
// ---------------------------------------------------------------------------
router.get(
  "/privacy/requests/:reference/status",
  async (request, response, next) => {
    try {
      const reference = privacyReferenceSchema.parse(request.params.reference);
      // Prompt J Run 4, fix-9 residual: the ?token= query fallback is
      // gone — the status token travels in the x-privacy-status-token
      // header only. PR #75 moved the verification token to a #verify=
      // fragment and the frontend migrated in the same PR, so zero
      // consumers of the query form remain; the backend comment claiming
      // the frontend still linked that way was stale, and PR #75's fix-9
      // decision (tokens do not belong in URLs) supersedes it. A token
      // in the query is ignored, never read — the response is the same
      // 401 as for a missing token.
      const headerToken = request.headers["x-privacy-status-token"];
      const token =
        typeof headerToken === "string" &&
        headerToken.length >= 32 &&
        headerToken.length <= 256
          ? headerToken
          : undefined;
      const database = requireDb();
      await rateLimitPrivacyStatus(database, request, token);
      // Prompt J Run 4 (N4): the read + rotation run in ONE transaction
      // with the row locked FOR UPDATE. The old code did a plain select
      // and a plain update while the comment claimed the token "is
      // replaced in the same transaction as the read" — there was no
      // transaction, so two concurrent reads could both pass the hash
      // check, both rotate, and the last writer won, stranding the first
      // caller with a dead token. Serialized, the second read sees the
      // rotated hash and is refused 401 instead of being handed a token
      // that is already dead.
      const result = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(privacyRequests)
          .where(eq(privacyRequests.reference, reference))
          .limit(1)
          .for("update");
        // Prompt J Run 3 (privacy-reference oracle) — an unknown reference
        // answers exactly like a known reference with a bad token (401, same
        // message), so the endpoint no longer tells a caller whether a
        // reference exists.
        if (!row) return { outcome: "UNAUTHORIZED" as const };
        const now = new Date();
        const effectiveExpiry = statusTokenEffectiveExpiry(row);
        if (
          !token ||
          !row.statusTokenHash ||
          !effectiveExpiry ||
          effectiveExpiry.getTime() <= now.getTime() ||
          !verifyPrivacyTokenHash(token, row.statusTokenHash)
        )
          return { outcome: "UNAUTHORIZED" as const };
        // B7: rotate on use. The token just presented is replaced in the
        // same transaction as the read, and the fresh token is returned —
        // the caller must store it for the next check. A leaked or
        // replayed old token is a 401 from here on.
        const rotated = issuePrivacyToken(PRIVACY_STATUS_TOKEN_TTL_MS, now);
        await tx
          .update(privacyRequests)
          .set({
            statusTokenHash: rotated.tokenHash,
            statusTokenExpiresAt: rotated.expiresAt,
            updatedAt: now,
          })
          .where(eq(privacyRequests.id, row.id));
        const history = await tx
          .select()
          .from(privacyRequestEvents)
          .where(eq(privacyRequestEvents.requestId, row.id))
          .orderBy(desc(privacyRequestEvents.createdAt));
        return {
          outcome: "OK" as const,
          row,
          statusToken: rotated.token,
          history,
        };
      });
      if (result.outcome === "UNAUTHORIZED")
        return response
          .status(401)
          .json({ error: "A valid status token is required" });
      return response.json({
        request: publicRequestView(result.row),
        history: result.history
          .filter((event) => SUBJECT_VISIBLE_ACTIONS.has(event.action))
          .map(subjectEventView),
        // The rotated token: store this and use it (in the header) next
        // time. The token just used no longer works.
        statusToken: result.statusToken,
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Authenticated: my own privacy requests
// ---------------------------------------------------------------------------
router.get(
  "/privacy/requests/me",
  requireAuth(),
  async (request, response, next) => {
    try {
      const database = requireDb();
      const rows = await database
        .select()
        .from(privacyRequests)
        .where(
          or(
            eq(privacyRequests.requesterUserId, request.auth!.userId),
            eq(privacyRequests.email, request.auth!.email.toLowerCase()),
          ),
        )
        .orderBy(desc(privacyRequests.createdAt))
        .limit(100);
      return response.json({ requests: rows.map(publicRequestView) });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Authenticated: withdraw my own consent (Prompt J Run 2, F7)
// ---------------------------------------------------------------------------
// A withdrawal appends a WITHDRAWN event to the append-only ledger and
// nothing else: it never deletes the enquiry, the earlier GIVEN event, or
// the account. Erasure stays on K's deletion-request path (Option A: a
// verified DELETION privacy request to the admin queue, team review, legal
// hold documented). Withdrawing consent is not a deletion request, and
// must never be treated as one — if the subject also wants erasure, they
// file a DELETION request (POST /privacy/requests).
router.post(
  "/privacy/consent/withdraw",
  requireAuth(),
  async (request, response, next) => {
    try {
      const input = consentWithdrawSchema.parse(request.body);
      const purpose = input.purpose ?? "ENQUIRY_RESPONSE";
      assertConsentPurpose(purpose);
      const database = requireDb();
      const email = request.auth!.email.toLowerCase();
      const withdrawn = await database.transaction(async (tx) => {
        let subjectEmail = email;
        if (input.subjectType === "ENQUIRY") {
          const [enquiry] = await tx
            .select({ id: enquiries.id, email: enquiries.email })
            .from(enquiries)
            .where(eq(enquiries.id, input.subjectId))
            .limit(1);
          // 404 either way: an authenticated user must not learn whether
          // another subject's enquiry id exists.
          // enquiry.email is nullable (society form, phone-only): a
          // phone-only enquiry has no email identity to match, so it
          // answers the same 404 as someone else's enquiry.
          if (!enquiry || enquiry.email?.toLowerCase() !== email)
            return { outcome: "NOT_FOUND" as const };
          subjectEmail = enquiry.email!.toLowerCase();
        } else {
          // ACCOUNT consent belongs to the caller and nobody else.
          if (input.subjectId !== request.auth!.userId)
            return { outcome: "FORBIDDEN" as const };
        }
        const [latest] = await tx
          .select()
          .from(privacyConsentEvents)
          .where(
            and(
              eq(privacyConsentEvents.subjectType, input.subjectType),
              eq(privacyConsentEvents.subjectId, input.subjectId),
              eq(privacyConsentEvents.purpose, purpose),
            ),
          )
          .orderBy(desc(privacyConsentEvents.createdAt))
          .limit(1);
        if (!latest) return { outcome: "NO_CONSENT" as const };
        if (latest.action === "WITHDRAWN")
          return { outcome: "ALREADY_WITHDRAWN" as const };
        const [event] = await tx
          .insert(privacyConsentEvents)
          .values(
            consentWithdrawalEvent({
              subjectType: input.subjectType,
              subjectId: input.subjectId,
              email: subjectEmail,
              purpose: purpose as ConsentPurpose,
              reason: input.reason,
            }),
          )
          .returning();
        await recordAudit(tx, {
          actorUserId: request.auth!.userId,
          action: "PRIVACY_CONSENT_WITHDRAWN",
          entityId: event.id,
          metadata: {
            subjectType: input.subjectType,
            subjectId: input.subjectId,
            purpose,
          },
        });
        return { outcome: "WITHDRAWN" as const, event };
      });
      if (withdrawn.outcome === "NOT_FOUND")
        return response.status(404).json({ error: "Enquiry not found" });
      if (withdrawn.outcome === "FORBIDDEN")
        return response
          .status(403)
          .json({ error: "You can only withdraw your own consent" });
      if (withdrawn.outcome === "NO_CONSENT")
        return response.status(409).json({
          error: "No consent on record for this subject and purpose",
        });
      if (withdrawn.outcome === "ALREADY_WITHDRAWN")
        return response
          .status(409)
          .json({ error: "Consent has already been withdrawn" });
      return response.status(201).json({
        event: {
          id: withdrawn.event.id,
          subjectType: withdrawn.event.subjectType,
          subjectId: withdrawn.event.subjectId,
          purpose: withdrawn.event.purpose,
          action: withdrawn.event.action,
          createdAt: withdrawn.event.createdAt,
        },
        message:
          "Consent withdrawn. Nothing was deleted: if you also want your data erased, file a deletion request and the team will review it.",
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// Authenticated: my own consent history (GIVEN and WITHDRAWN events).
router.get(
  "/privacy/consent/me",
  requireAuth(),
  async (request, response, next) => {
    try {
      const database = requireDb();
      const email = request.auth!.email.toLowerCase();
      const rows = await database
        .select()
        .from(privacyConsentEvents)
        .where(
          or(
            eq(privacyConsentEvents.email, email),
            and(
              eq(privacyConsentEvents.subjectType, "ACCOUNT"),
              eq(privacyConsentEvents.subjectId, request.auth!.userId),
            ),
          ),
        )
        .orderBy(desc(privacyConsentEvents.createdAt))
        .limit(100);
      return response.json({
        consentEvents: rows.map((event) => ({
          id: event.id,
          subjectType: event.subjectType,
          subjectId: event.subjectId,
          purpose: event.purpose,
          version: event.consentVersion,
          action: event.action,
          actor: event.actor,
          createdAt: event.createdAt,
        })),
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Public: analytics consent (grant / withdraw) + current choice
// ---------------------------------------------------------------------------
// Prompt J Run 4 (H3-1): GA4 consent had no withdrawal path — it lived
// only in the visitor's localStorage, with no server-side record, no way
// for the team to honour a withdrawal, and a privacy page silent on
// analytics and cookies. These endpoints are the server side of that
// path, and the CSP widening for the tag hosts (H3-2, vercel.json) exists
// only because they do — never widen the CSP without the withdrawal path.
//
// Two stores, one choice, no migration:
//   * Signed-in visitors: the Phase B consent ledger (ACCOUNT + ANALYTICS
//     purpose — the purpose column is a free varchar, so no migration).
//     The existing /privacy/consent/withdraw (purpose ANALYTICS) and
//     /privacy/consent/me endpoints then cover withdrawal + history for
//     them automatically.
//   * Anonymous visitors: audit_logs keyed by their browser visitor id
//     (see lib/analytics-consent.ts). The ledger cannot hold them — its
//     subject model is ENQUIRY | ACCOUNT with a NOT NULL email — and no
//     fake email is invented here.
// The banner and the privacy page POST the choice here (best-effort — the
// browser's localStorage gate still enforces it immediately) and GET the
// server choice on load, adopting it when present: a withdrawal honoured
// server-side survives the visitor clearing localStorage.
const analyticsConsentSchema = z
  .object({
    visitorId: z.string().uuid(),
    choice: z.enum(["granted", "denied"]),
  })
  .strict();
const analyticsConsentQuerySchema = z
  .object({ visitorId: z.string().uuid() })
  .strict();
router.post("/privacy/consent/analytics", async (request, response, next) => {
  try {
    const input = analyticsConsentSchema.parse(request.body);
    const database = requireDb();
    await enforceAuthRateLimit(
      database,
      "ANALYTICS_CONSENT",
      authRateLimitSubject(request.ip || "unknown", "*"),
      AUTH_RATE_LIMIT_POLICIES.ANALYTICS_CONSENT,
    );
    // Optional auth, never required: a signed-in visitor gets the
    // ledger row as well. A bad or missing session is simply anonymous.
    const auth = await readSession(request).catch(() => null);
    // Signed-cookie binding: a bound record may only be changed by
    // the browser holding the matching cookie (signed-in requests
    // are exempt — see lib/analytics-consent.ts).
    const bindingAvailable = analyticsBindingAvailable();
    if (bindingAvailable && !auth) {
      const existing = await latestAnonymousAnalyticsConsentRecord(
        database,
        input.visitorId,
      );
      if (
        existing?.bound &&
        !analyticsVisitorCookieValid(
          request.cookies?.[ANALYTICS_VISITOR_COOKIE],
          input.visitorId,
        )
      )
        return response.status(403).json({
          error: "Analytics consent is bound to another browser",
        });
    }
    const recorded = await database.transaction(async (tx) => {
      await recordAnonymousAnalyticsConsent(
        tx,
        input.visitorId,
        input.choice,
        bindingAvailable,
      );
      if (auth) {
        const [event] = await tx
          .insert(privacyConsentEvents)
          .values(
            analyticsConsentEvent({
              subjectType: "ACCOUNT",
              subjectId: auth.userId,
              email: auth.email.toLowerCase(),
              choice: input.choice,
            }),
          )
          .returning();
        await writeAuditLog(tx, {
          actorUserId: auth.userId,
          action:
            input.choice === "granted"
              ? "PRIVACY_CONSENT_GIVEN"
              : "PRIVACY_CONSENT_WITHDRAWN",
          // Prompt J Run 4 (H3-1) fix: AuditEntry requires entityType
          // (the prepared code omitted it and failed typecheck). The
          // target row is the consent ledger event, so it names that
          // table's subject, per lib/audit.ts's convention.
          entityType: "PRIVACY_CONSENT_EVENT",
          entityId: event.id,
          metadata: {
            subjectType: "ACCOUNT",
            subjectId: auth.userId,
            purpose: "ANALYTICS",
          },
        });
        return { source: "ledger" as const };
      }
      return { source: "server" as const };
    });
    const bindingCookie = issueAnalyticsVisitorCookie(input.visitorId);
    if (bindingCookie)
      response.cookie(ANALYTICS_VISITOR_COOKIE, bindingCookie, {
        httpOnly: true,
        sameSite: "lax",
        secure: sessionCookieSecure(),
        path: "/",
        maxAge: 180 * 24 * 60 * 60 * 1000,
      });
    return response.status(201).json({
      choice: input.choice,
      source: recorded.source,
      message:
        input.choice === "granted"
          ? "Analytics consent recorded."
          : "Analytics consent withdrawn. Nothing is collected, and a withdrawal never deletes anything else.",
    });
  } catch (error) {
    if (isPrivacySchemaUnavailable(error))
      return response.status(503).json({
        error: "Privacy features are temporarily unavailable",
        code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
      });
    return next(error);
  }
});

router.get("/privacy/consent/analytics", async (request, response, next) => {
  try {
    const { visitorId } = analyticsConsentQuerySchema.parse(request.query);
    const database = requireDb();
    // A signed-in visitor's ledger row is the DPDP record; the
    // browser-state (audit) row is what the banner reconciles
    // against. Prefer the ledger when both exist and disagree — the
    // identified record is the one the team acts on.
    const auth = await readSession(request).catch(() => null);
    if (auth) {
      const [latest] = await database
        .select({ action: privacyConsentEvents.action })
        .from(privacyConsentEvents)
        .where(
          and(
            eq(privacyConsentEvents.subjectType, "ACCOUNT"),
            eq(privacyConsentEvents.subjectId, auth.userId),
            eq(privacyConsentEvents.purpose, "ANALYTICS"),
          ),
        )
        .orderBy(desc(privacyConsentEvents.createdAt))
        .limit(1);
      if (latest)
        return response.json({
          choice: latest.action === "GIVEN" ? "granted" : "denied",
          source: "ledger",
        });
    }
    const record = await latestAnonymousAnalyticsConsentRecord(
      database,
      visitorId,
    );
    // A bound record is only readable by the browser holding the
    // matching cookie; anyone else learns nothing (choice: null,
    // exactly like a visitor who never chose).
    if (
      record?.bound &&
      !analyticsVisitorCookieValid(
        request.cookies?.[ANALYTICS_VISITOR_COOKIE],
        visitorId,
      )
    )
      return response.json({ choice: null, source: "server" });
    return response.json({ choice: record?.choice ?? null, source: "server" });
  } catch (error) {
    if (isPrivacySchemaUnavailable(error))
      return response.status(503).json({
        error: "Privacy features are temporarily unavailable",
        code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
      });
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Admin: privacy queue
// ---------------------------------------------------------------------------
router.get(
  "/admin/privacy-requests",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const query = adminPrivacyRequestQuerySchema.parse(request.query);
      const pagination = parseAdminListPagination({
        limit: query.limit,
        offset: query.offset,
      });
      const database = requireDb();
      const filters = [];
      if (query.status) filters.push(eq(privacyRequests.status, query.status));
      if (query.type) filters.push(eq(privacyRequests.type, query.type));
      if (query.search) {
        const pattern = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
        const searchFilter = or(
          ilike(privacyRequests.reference, pattern),
          ilike(privacyRequests.email, pattern),
        );
        if (searchFilter) filters.push(searchFilter);
      }
      const rows = await database
        .select()
        .from(privacyRequests)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(privacyRequests.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        requests: rows.map(adminRequestView),
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.get(
  "/admin/privacy-requests/:id",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const requestId = z.string().uuid().parse(request.params.id);
      const database = requireDb();
      const [row] = await database
        .select()
        .from(privacyRequests)
        .where(eq(privacyRequests.id, requestId))
        .limit(1);
      if (!row)
        return response
          .status(404)
          .json({ error: "Privacy request not found" });
      const history = await database
        .select()
        .from(privacyRequestEvents)
        .where(eq(privacyRequestEvents.requestId, row.id))
        .orderBy(desc(privacyRequestEvents.createdAt));
      // Sensitive-read audit (best-effort): who opened this request.
      await writeAuditLogBestEffort(database, {
        actorUserId: request.auth!.userId,
        action: "ADMIN_PRIVACY_REQUEST_READ",
        entityType: "PRIVACY_REQUEST",
        entityId: row.id,
      });
      return response.json({
        request: adminRequestView(row),
        history: history.map(adminEventView),
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// Admin: consent ledger view — the queue where WITHDRAWN events surface
// (F7). An admin sees every withdrawal (who, what subject, when) and
// handles it from here: stop using that consent, and if the subject also
// wants erasure, point them at (or file for them) a DELETION privacy
// request — a withdrawal itself never deletes anything.
router.get(
  "/admin/consent-events",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const query = adminConsentEventsQuerySchema.parse(request.query);
      const pagination = parseAdminListPagination({
        limit: query.limit,
        offset: query.offset,
      });
      const database = requireDb();
      const filters = [];
      if (query.action)
        filters.push(eq(privacyConsentEvents.action, query.action));
      if (query.subjectType)
        filters.push(eq(privacyConsentEvents.subjectType, query.subjectType));
      if (query.search) {
        const pattern = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
        filters.push(ilike(privacyConsentEvents.email, pattern));
      }
      const rows = await database
        .select()
        .from(privacyConsentEvents)
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(privacyConsentEvents.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        pagination: { ...pagination, returned: rows.length },
        consentEvents: rows.map((event) => ({
          id: event.id,
          subjectType: event.subjectType,
          subjectId: event.subjectId,
          email: event.email,
          purpose: event.purpose,
          version: event.consentVersion,
          action: event.action,
          actor: event.actor,
          metadata: event.metadata,
          createdAt: event.createdAt,
        })),
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.patch(
  "/admin/privacy-requests/:id",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const requestId = z.string().uuid().parse(request.params.id);
      const input = adminPrivacyRequestUpdateSchema.parse(request.body);
      const database = requireDb();
      const updated = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(privacyRequests)
          .where(eq(privacyRequests.id, requestId))
          .limit(1)
          .for("update");
        if (!row) return null;
        const now = new Date();
        const patch: Partial<PrivacyRequestRow> & { updatedAt: Date } = {
          updatedAt: now,
        };
        const events: Array<{
          action: string;
          note?: string | null;
          metadata?: Record<string, unknown>;
        }> = [];
        if (input.status !== undefined) {
          assertPrivacyStatusTransition(
            row.status as PrivacyRequestStatus,
            input.status,
          );
          if (input.status === "FULFILLED")
            // M9: evaluate the POST-patch hold state — a patch that
            // applies a hold and fulfils in one call must be refused,
            // and one that releases the hold and fulfils is allowed.
            assertFulfillable({
              status: row.status as PrivacyRequestStatus,
              holdReason:
                input.holdReason !== undefined
                  ? input.holdReason
                  : input.holdReleased
                    ? null
                    : row.holdReason,
            });
          patch.status = input.status;
          if (input.status === "FULFILLED" || input.status === "REJECTED") {
            patch.resolvedByUserId = request.auth!.userId;
            patch.resolvedAt = now;
          }
          if (input.status === "CLOSED") patch.closedAt = now;
          events.push({
            action:
              input.status === "MORE_INFORMATION_REQUIRED"
                ? "MORE_INFORMATION_REQUIRED"
                : "STATUS_CHANGED",
            note: input.note ?? null,
            metadata: { from: row.status, to: input.status },
          });
        }
        if (input.holdReason !== undefined) {
          patch.holdReason = input.holdReason;
          patch.holdByUserId = request.auth!.userId;
          events.push({
            action: "HOLD_APPLIED",
            metadata: { reason: input.holdReason },
          });
        }
        if (input.holdReleased) {
          patch.holdReason = null;
          patch.holdByUserId = null;
          events.push({ action: "HOLD_RELEASED", metadata: {} });
        }
        if (input.note !== undefined && input.status === undefined) {
          events.push({
            action: "NOTE_ADDED",
            note: input.note,
            metadata: {},
          });
        }
        const [next] = await tx
          .update(privacyRequests)
          .set(patch)
          .where(eq(privacyRequests.id, requestId))
          .returning();
        for (const event of events) {
          await recordRequestEvent(tx, {
            requestId,
            actorUserId: request.auth!.userId,
            actorType: "ADMIN",
            action: event.action,
            note: event.note ?? null,
            metadata: event.metadata ?? {},
          });
        }
        await recordAudit(tx, {
          actorUserId: request.auth!.userId,
          action: "PRIVACY_REQUEST_UPDATED",
          entityId: requestId,
          metadata: {
            status: input.status,
            holdApplied: input.holdReason !== undefined,
            holdReleased: input.holdReleased === true,
            note: input.note ?? null,
          },
        });
        return next;
      });
      if (!updated)
        return response
          .status(404)
          .json({ error: "Privacy request not found" });
      // Status changes are worth an email; a failed send never rolls the
      // change back.
      if (
        input.status === "FULFILLED" ||
        input.status === "REJECTED" ||
        input.status === "MORE_INFORMATION_REQUIRED"
      ) {
        await sendStatusEmail(updated.email, updated.reference, updated.status);
      }
      return response.json({ request: adminRequestView(updated) });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.post(
  "/admin/privacy-requests/:id/notes",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const requestId = z.string().uuid().parse(request.params.id);
      const input = adminPrivacyNoteSchema.parse(request.body);
      const database = requireDb();
      const event = await database.transaction(async (tx) => {
        const [row] = await tx
          .select({ id: privacyRequests.id })
          .from(privacyRequests)
          .where(eq(privacyRequests.id, requestId))
          .limit(1);
        if (!row) return null;
        const created = await recordRequestEvent(tx, {
          requestId,
          actorUserId: request.auth!.userId,
          actorType: "ADMIN",
          action: "NOTE_ADDED",
          note: input.note,
          metadata: {},
        });
        await recordAudit(tx, {
          actorUserId: request.auth!.userId,
          action: "PRIVACY_REQUEST_NOTE_ADDED",
          entityId: requestId,
          metadata: { note: input.note },
        });
        return created;
      });
      if (!event)
        return response
          .status(404)
          .json({ error: "Privacy request not found" });
      return response.status(201).json({
        event: {
          id: event.id,
          action: "NOTE_ADDED",
          note: input.note,
        },
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// Out-of-band identity verification, for when the verification email cannot
// be delivered (email is blocked in production until a sender domain is
// approved). The Admin must record HOW identity was verified; the note is
// part of the audit trail.
//
// Prompt J Run 2, B7 — DUAL CONTROL: a single admin with a free-text note
// used to be able to mark any IDENTITY_PENDING request verified, bypassing
// the email-ownership proof entirely. That no longer works. Verification
// now takes two different admins:
//   1. Admin A calls this endpoint WITHOUT confirm (or confirm: false):
//      a VERIFY_REQUESTED event is recorded and the call answers 202
//      VERIFY_PENDING. Nothing is verified yet.
//   2. A DIFFERENT admin B calls it WITH confirm: true and their own
//      note: only then is the request verified, with both admins named
//      in the event and audit metadata.
// A confirm with no pending request, or a confirm by the same admin who
// requested it, is a 409. The out-of-band step itself is still documented
// by the two notes, and both are in the event log.
router.post(
  "/admin/privacy-requests/:id/verify",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const requestId = z.string().uuid().parse(request.params.id);
      const input = adminPrivacyVerifySchema.parse(request.body);
      const database = requireDb();
      const outcome = await database.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(privacyRequests)
          .where(eq(privacyRequests.id, requestId))
          .limit(1)
          .for("update");
        if (!row) return { outcome: "NOT_FOUND" as const };
        if (row.status !== "IDENTITY_PENDING")
          return { outcome: "ALREADY_VERIFIED" as const };
        if (input.confirm !== true) {
          const event = await recordRequestEvent(tx, {
            requestId,
            actorUserId: request.auth!.userId,
            actorType: "ADMIN",
            action: "VERIFY_REQUESTED",
            note: input.note,
            metadata: { method: "out-of-band", step: "request" },
          });
          await recordAudit(tx, {
            actorUserId: request.auth!.userId,
            action: "PRIVACY_REQUEST_VERIFY_REQUESTED",
            entityId: requestId,
            metadata: { method: "out-of-band", note: input.note },
          });
          return {
            outcome: "VERIFY_PENDING" as const,
            eventId: event?.id,
            requestedBy: request.auth!.userId,
          };
        }
        // Confirmation step: a pending request from a DIFFERENT admin
        // must be on the log. The latest VERIFY_REQUESTED event decides;
        // a newer request supersedes an older one.
        const [pending] = await tx
          .select()
          .from(privacyRequestEvents)
          .where(
            and(
              eq(privacyRequestEvents.requestId, requestId),
              eq(privacyRequestEvents.action, "VERIFY_REQUESTED"),
            ),
          )
          .orderBy(desc(privacyRequestEvents.createdAt))
          .limit(1);
        if (!pending) return { outcome: "NO_PENDING_REQUEST" as const };
        if (pending.actorUserId === request.auth!.userId)
          return { outcome: "SAME_ADMIN" as const };
        // Prompt J Run 4, boundary-(c): the pending request expires.
        // A VERIFY_REQUESTED event older than 72h is stale — the reason
        // it was requested may no longer hold — so it cannot be
        // confirmed; the requesting admin must re-request. The expiry is
        // recorded in the event log, so a stale confirm attempt is
        // visible in the trail.
        const now = new Date();
        if (
          pending.createdAt.getTime() <
          now.getTime() - PRIVACY_VERIFY_REQUEST_TTL_MS
        ) {
          await recordRequestEvent(tx, {
            requestId,
            actorUserId: request.auth!.userId,
            actorType: "ADMIN",
            action: "VERIFY_REQUEST_EXPIRED",
            metadata: {
              method: "out-of-band",
              requestedBy: pending.actorUserId,
              requestedAt: pending.createdAt,
            },
          });
          return { outcome: "VERIFY_REQUEST_EXPIRED" as const };
        }
        const statusToken = issuePrivacyToken(PRIVACY_STATUS_TOKEN_TTL_MS, now);
        const [updated] = await tx
          .update(privacyRequests)
          .set({
            verificationUsedAt: now,
            // Option B (Aditi, 9 Dec 2026): clear the verification
            // token hash on success so the original emailed link
            // cannot be reused after verification.
            verificationTokenHash: null,
            verificationExpiresAt: null,
            status: "SUBMITTED",
            statusTokenHash: statusToken.tokenHash,
            statusTokenExpiresAt: statusToken.expiresAt,
            updatedAt: now,
          })
          .where(eq(privacyRequests.id, requestId))
          .returning();
        await recordRequestEvent(tx, {
          requestId,
          actorUserId: request.auth!.userId,
          actorType: "ADMIN",
          action: "VERIFIED",
          note: input.note,
          metadata: {
            method: "out-of-band",
            dualControl: true,
            requestedBy: pending.actorUserId,
            confirmedBy: request.auth!.userId,
          },
        });
        await recordAudit(tx, {
          actorUserId: request.auth!.userId,
          action: "PRIVACY_REQUEST_VERIFIED",
          entityId: requestId,
          metadata: {
            method: "out-of-band",
            dualControl: true,
            requestedBy: pending.actorUserId,
            confirmedBy: request.auth!.userId,
            note: input.note,
          },
        });
        return {
          outcome: "VERIFIED" as const,
          request: updated,
          statusToken: statusToken.token,
        };
      });
      if (outcome.outcome === "NOT_FOUND")
        return response
          .status(404)
          .json({ error: "Privacy request not found" });
      if (outcome.outcome === "ALREADY_VERIFIED")
        return response
          .status(409)
          .json({ error: "This request has already been verified" });
      if (outcome.outcome === "VERIFY_PENDING")
        return response.status(202).json({
          status: "VERIFY_PENDING",
          requestedBy: outcome.requestedBy,
          message:
            "Verification requested. A second, different admin must confirm it before the request is verified.",
        });
      if (outcome.outcome === "NO_PENDING_REQUEST")
        return response.status(409).json({
          error:
            "No pending verification request: a different admin must request verification first.",
        });
      if (outcome.outcome === "SAME_ADMIN")
        return response.status(409).json({
          error:
            "The admin who requested verification cannot confirm it — a second admin must confirm.",
        });
      if (outcome.outcome === "VERIFY_REQUEST_EXPIRED")
        return response.status(410).json({
          error:
            "This verification request has expired. Ask a different admin to request verification again.",
          code: "VERIFY_REQUEST_EXPIRED",
        });
      // M9: the status token is the requester's credential and is
      // never returned to an admin; the requester reissues it via the
      // emailed verification link.
      return response.json({
        reference: outcome.request.reference,
        status: outcome.request.status,
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Admin: retention policies + dry-run reporting (read-only — never deletes)
// ---------------------------------------------------------------------------
router.get(
  "/admin/retention/policies",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const database = requireDb();
      const rows = await database
        .select()
        .from(privacyRetentionPolicies)
        .orderBy(privacyRetentionPolicies.dataCategory)
        // Prompt J Run 4 (B8 residual): the last uncapped list endpoint.
        // The table holds 6 categories today, but no list endpoint
        // returns an unbounded payload.
        .limit(100);
      return response.json({ policies: rows });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.post(
  "/admin/retention/policies",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const input = retentionPolicyCreateSchema.parse(request.body);
      const database = requireDb();
      const [existing] = await database
        .select({ id: privacyRetentionPolicies.id })
        .from(privacyRetentionPolicies)
        .where(eq(privacyRetentionPolicies.dataCategory, input.dataCategory))
        .limit(1);
      if (existing)
        return response.status(409).json({
          error: `A retention policy already exists for ${input.dataCategory}`,
        });
      // Prompt J Run 3 (audit trail) — a retention-policy change and its
      // audit row commit together, so a change (including one that sets
      // AUDIT_LOG retentionDays to 0) is never unattributed. There is no
      // delete/purge endpoint for audit_logs, so an AUDIT_LOG policy
      // cannot purge audit rows by code today — but the policy change
      // itself is now on the record either way.
      const [created] = await database.transaction(async (tx) => {
        const [policy] = await tx
          .insert(privacyRetentionPolicies)
          .values({
            dataCategory: input.dataCategory,
            retentionDays: input.retentionDays,
            description: input.description ?? null,
            legalBasis: input.legalBasis ?? null,
            createdByUserId: request.auth!.userId,
          })
          .returning();
        await writeAuditLog(tx, {
          actorUserId: request.auth!.userId,
          action: "RETENTION_POLICY_CREATE",
          entityType: "RETENTION_POLICY",
          entityId: policy.id,
          metadata: {
            dataCategory: input.dataCategory,
            retentionDays: input.retentionDays,
          },
        });
        return [policy];
      });
      return response.status(201).json({ policy: created });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.patch(
  "/admin/retention/policies/:id",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const policyId = z.string().uuid().parse(request.params.id);
      const input = retentionPolicyUpdateSchema.parse(request.body);
      const database = requireDb();
      const patch: {
        retentionDays?: number | null;
        description?: string | null;
        legalBasis?: string | null;
        isActive?: boolean;
        updatedAt: Date;
      } = { updatedAt: new Date() };
      if (input.retentionDays !== undefined)
        patch.retentionDays = input.retentionDays;
      if (input.description !== undefined)
        patch.description = input.description;
      if (input.legalBasis !== undefined) patch.legalBasis = input.legalBasis;
      if (input.isActive !== undefined) patch.isActive = input.isActive;
      // Prompt J Run 3 (audit trail) — the patch and its audit row commit
      // together (same note as the create handler: an AUDIT_LOG policy
      // change is itself audited, and no purge endpoint exists).
      const [updated] = await database.transaction(async (tx) => {
        const [policy] = await tx
          .update(privacyRetentionPolicies)
          .set(patch)
          .where(eq(privacyRetentionPolicies.id, policyId))
          .returning();
        if (!policy) return [undefined];
        await writeAuditLog(tx, {
          actorUserId: request.auth!.userId,
          action: "RETENTION_POLICY_UPDATE",
          entityType: "RETENTION_POLICY",
          entityId: policy.id,
          metadata: {
            dataCategory: policy.dataCategory,
            retentionDays: policy.retentionDays,
            isActive: policy.isActive,
          },
        });
        return [policy];
      });
      if (!updated)
        return response
          .status(404)
          .json({ error: "Retention policy not found" });
      return response.json({ policy: updated });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

router.get(
  "/admin/retention/dry-run",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const database = requireDb();
      const policies = await database
        .select()
        .from(privacyRetentionPolicies)
        .where(eq(privacyRetentionPolicies.isActive, true));
      const byCategory = new Map<string, (typeof policies)[number]>();
      for (const policy of policies)
        byCategory.set(policy.dataCategory, policy);
      const now = new Date();
      const categories: Array<{
        category: RetentionCategory;
        policy: { retentionDays: number | null } | null;
        totalRows: number;
        eligibleRows: number;
        heldRows: number;
        note: string;
      }> = [];
      for (const category of RETENTION_CATEGORIES) {
        const policy = byCategory.get(category) ?? null;
        if (!policy || policy.retentionDays === null) {
          categories.push({
            category,
            policy: policy ? { retentionDays: null } : null,
            totalRows: 0,
            eligibleRows: 0,
            heldRows: 0,
            note: policy
              ? "Policy is set to retain until manual review — nothing is eligible."
              : "No active retention policy — nothing is eligible.",
          });
          continue;
        }
        const cutoff = new Date(
          now.getTime() - policy.retentionDays * 24 * 60 * 60 * 1000,
        );
        let totalRows = 0;
        let eligibleRows = 0;
        let heldRows = 0;
        if (category === "ENQUIRY") {
          const [total] = await database
            .select({ value: count() })
            .from(enquiries);
          const [eligible] = await database
            .select({ value: count() })
            .from(enquiries)
            .where(lt(enquiries.createdAt, cutoff));
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
        } else if (category === "AUTH_TOKEN") {
          const [total] = await database
            .select({ value: count() })
            .from(authTokens);
          const [eligible] = await database
            .select({ value: count() })
            .from(authTokens)
            .where(lt(authTokens.expiresAt, cutoff));
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
        } else if (category === "AUTH_SESSION") {
          const [total] = await database
            .select({ value: count() })
            .from(authSessions);
          const [eligible] = await database
            .select({ value: count() })
            .from(authSessions)
            .where(lt(authSessions.expiresAt, cutoff));
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
        } else if (category === "AUDIT_LOG") {
          const [total] = await database
            .select({ value: count() })
            .from(auditLogs);
          const [eligible] = await database
            .select({ value: count() })
            .from(auditLogs)
            .where(lt(auditLogs.createdAt, cutoff));
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
        } else if (category === "FEASIBILITY_DOCUMENT") {
          const [total] = await database
            .select({ value: count() })
            .from(feasibilityDocuments);
          const [eligible] = await database
            .select({ value: count() })
            .from(feasibilityDocuments)
            .where(
              and(
                lt(feasibilityDocuments.createdAt, cutoff),
                eq(feasibilityDocuments.status, "AVAILABLE"),
              ),
            );
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
        } else if (category === "PRIVACY_REQUEST") {
          const [total] = await database
            .select({ value: count() })
            .from(privacyRequests);
          const [eligible] = await database
            .select({ value: count() })
            .from(privacyRequests)
            .where(
              and(
                or(
                  ...PRIVACY_TERMINAL_STATUSES.map(
                    (status) => sql`${privacyRequests.status} = ${status}`,
                  ),
                ),
                lt(privacyRequests.createdAt, cutoff),
                isNull(privacyRequests.holdReason),
              ),
            );
          const [held] = await database
            .select({ value: count() })
            .from(privacyRequests)
            .where(
              and(
                or(
                  ...PRIVACY_TERMINAL_STATUSES.map(
                    (status) => sql`${privacyRequests.status} = ${status}`,
                  ),
                ),
                lt(privacyRequests.createdAt, cutoff),
                sql`${privacyRequests.holdReason} IS NOT NULL`,
              ),
            );
          totalRows = total?.value ?? 0;
          eligibleRows = eligible?.value ?? 0;
          heldRows = held?.value ?? 0;
        }
        categories.push({
          category,
          policy: { retentionDays: policy.retentionDays },
          totalRows,
          eligibleRows,
          heldRows,
          note:
            heldRows > 0
              ? `${heldRows} row(s) are under a hold and are excluded from eligibility.`
              : "No rows are under a hold in this category.",
        });
      }
      return response.json({
        generatedAt: now.toISOString(),
        categories,
        deletedRows: 0,
        note: "Dry run only — no rows were deleted. Deletion requires owner + legal approval of the retention periods.",
      });
    } catch (error) {
      if (isPrivacySchemaUnavailable(error))
        return response.status(503).json({
          error: "Privacy features are temporarily unavailable",
          code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
        });
      return next(error);
    }
  },
);

export default router;
