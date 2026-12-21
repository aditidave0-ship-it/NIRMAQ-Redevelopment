import { createHash, randomBytes } from "node:crypto";
import { Router, type IRouter } from "express";
import { z } from "@workspace/api-zod";
import { and, count, desc, eq, gte, ilike, or, sql } from "drizzle-orm";
import {
  auditLogs,
  enquiries,
  enquiryEmailJobs,
  privacyConsentEvents,
  requireDb,
  users,
} from "@workspace/db";
import { requireAuth, requireRole } from "../lib/session";
import {
  AUTH_RATE_LIMIT_POLICIES,
  authRateLimitSubject,
  enforceAuthRateLimit,
} from "../lib/auth-rate-limit";
import { consentEventForEnquiry } from "../lib/consent-policy";
import { isPrivacySchemaUnavailable } from "../lib/privacy-policy";
import { processEnquiryEmailJobs } from "../lib/enquiry-email-jobs";
import {
  parseAdminListPagination,
  paginationLimit,
  paginationOffset,
  ADMIN_PAGE_LIMIT_MAX,
} from "../lib/pagination";
import { phoneSchema } from "../lib/validation";
import { writeAuditLogBestEffort } from "../lib/audit";

const router: IRouter = Router();
export const enquirySchema = z.object({
  name: z.string().trim().min(2).max(160),
  organizationName: z.string().trim().min(2).max(220),
  email: z
    .string()
    .trim()
    .email()
    .max(320)
    .transform((value) => value.toLowerCase()),
  phone: phoneSchema,
  city: z.string().trim().min(2).max(160),
  actorType: z.enum([
    "Housing Society",
    "Developer",
    "PMC",
    "Architect",
    "Legal / Other Professional",
    "Contact",
  ]),
  experienceYears: z.number().int().min(0).max(100).nullable().optional(),
  message: z.string().trim().min(10).max(5000),
  consent: z.literal(true),
  // Honeypot: a hidden field real visitors never fill. Any value means a
  // bot filled every field it could see, so validation rejects the
  // submission before rate limiting, storage or email jobs. This sits
  // alongside the existing per-IP/global/fingerprint rate limits; it does
  // not replace them and needs no third-party CAPTCHA.
  website: z.string().max(0).optional(),
  source: z
    .enum([
      "WEBSITE",
      "FEASIBILITY",
      "FEASIBILITY_PRELIMINARY",
      "FEASIBILITY_DETAILED",
    ])
    .default("WEBSITE"),
}).strict();

const enquiryStatusSchema = z.enum(["NEW", "IN_REVIEW", "CONTACTED", "CLOSED"]);
export const adminEnquiryQuerySchema = z.object({
  status: enquiryStatusSchema.optional(),
  // Admin audit 20 Dec 2026: let the queue separate society/developer/PMC/
  // professional enquiries and preliminary vs detailed feasibility sources
  // instead of one undifferentiated list. Read-only filters over existing
  // columns; no schema change.
  source: z
    .enum([
      "WEBSITE",
      "FEASIBILITY",
      "FEASIBILITY_PRELIMINARY",
      "FEASIBILITY_DETAILED",
    ])
    .optional(),
  actorType: z
    .enum([
      "Housing Society",
      "Developer",
      "PMC",
      "Architect",
      "Legal / Other Professional",
      "Contact",
    ])
    .optional(),
  assignedToUserId: z.string().uuid().optional(),
  search: z.string().trim().min(1).max(160).optional(),
  // Video-22 checklist (paginate long lists): admin queue pages beyond the
  // newest 250 instead of silently truncating. Defaults preserve the old
  // response for existing clients.
  limit: paginationLimit(ADMIN_PAGE_LIMIT_MAX),
  offset: paginationOffset,
}).strict();
const adminEnquiryUpdateSchema = z
  .object({
    status: enquiryStatusSchema.optional(),
    assignedToUserId: z.string().uuid().nullable().optional(),
    note: z.string().trim().min(2).max(2000).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.status !== undefined ||
      value.assignedToUserId !== undefined ||
      value.note !== undefined,
    "Provide at least one enquiry update",
  );

function fingerprint(request: { ip?: string }, email: string): string {
  return createHash("sha256")
    .update(`${request.ip || "unknown"}|${email}`)
    .digest("hex");
}

function reference(): string {
  return `REQ-${new Date().getUTCFullYear()}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

// Prompt H, Task 5 (F5): the global enquiry rate limit. Same two-bucket
// mechanism as the auth and privacy routes — a per-IP bucket plus a global
// bucket — reusing enforceAuthRateLimit, not a new mechanism. Runs after
// Zod validation and before the enquiry transaction, so a rate-limited
// request never creates an enquiry, a consent event or an email job. The
// route's Zod schema, fingerprint dedup (5/hour per IP+email) and advisory
// lock are untouched; this limit sits in front of them. A 429 thrown here
// is answered by the generic error handler with "Too many requests. Please
// try again later." — the same body as the fingerprint 429 below.
async function rateLimitEnquirySubmit(
  database: ReturnType<typeof requireDb>,
  request: { ip?: string },
) {
  await enforceAuthRateLimit(
    database,
    "ENQUIRY_SUBMIT",
    authRateLimitSubject(request.ip || "unknown", "*"),
    AUTH_RATE_LIMIT_POLICIES.ENQUIRY_SUBMIT,
  );
  await enforceAuthRateLimit(
    database,
    "ENQUIRY_SUBMIT_GLOBAL",
    authRateLimitSubject("global", "enquiries"),
    AUTH_RATE_LIMIT_POLICIES.ENQUIRY_SUBMIT_GLOBAL,
  );
}

function parseAuditMetadata(value: string | null): unknown {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return { legacyValue: value };
  }
}

router.post("/enquiries", async (request, response, next) => {
  try {
    const input = enquirySchema.parse(request.body);
    const database = requireDb();
    await rateLimitEnquirySubmit(database, request);
    const requestFingerprint = fingerprint(request, input.email);
    const enquiryReference = await database.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`renova:enquiry:${requestFingerprint}`},0))`,
      );
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const [recent] = await tx
        .select({ value: count() })
        .from(enquiries)
        .where(
          and(
            gte(enquiries.createdAt, oneHourAgo),
            eq(enquiries.requestFingerprint, requestFingerprint),
          ),
        );
      if ((recent?.value ?? 0) >= 5) return null;
      const enquiryReference = reference();
      const [saved] = await tx
        .insert(enquiries)
        .values({
          reference: enquiryReference,
          name: input.name,
          organizationName: input.organizationName,
          email: input.email,
          phone: input.phone,
          city: input.city,
          actorType: input.actorType,
          experienceYears: input.experienceYears ?? null,
          message: input.message,
          source: input.source,
          requestFingerprint,
        })
        .returning({ id: enquiries.id });
      await tx
        .insert(auditLogs)
        .values({
          action: "ENQUIRY_CREATED",
          entityType: "ENQUIRY",
          entityId: saved.id,
          metadata: JSON.stringify({
            reference: enquiryReference,
            source: input.source,
          }),
        });
      // Consent is a persistent record, not a checkbox: the consent event is
      // written in the same transaction as the enquiry, so one cannot exist
      // without the other.
      await tx.insert(privacyConsentEvents).values(
        consentEventForEnquiry({
          id: saved.id,
          email: input.email,
          source: input.source,
          reference: enquiryReference,
        }),
      );
      await tx.insert(enquiryEmailJobs).values([
        { enquiryId: saved.id, kind: "ACKNOWLEDGEMENT" },
        { enquiryId: saved.id, kind: "ADMIN" },
      ]);
      return { reference: enquiryReference, id: saved.id };
    });
    if (!enquiryReference) {
      response.setHeader("Retry-After", "3600");
      return response
        .status(429)
        .json({ error: "Too many requests. Please try again later." });
    }
    // Saving is authoritative; delivery failure never rolls back the enquiry.
    let jobs: Awaited<ReturnType<typeof processEnquiryEmailJobs>> = [];
    try {
      jobs = await processEnquiryEmailJobs(enquiryReference.id);
    } catch {
      /* Durable jobs remain queued for the Admin processor. */
    }
    const state = (kind: string) =>
      jobs.find((job) => job.kind === kind)?.status ?? "QUEUED";
    return response
      .status(201)
      .json({
        reference: enquiryReference.reference,
        email: {
          acknowledgement: state("ACKNOWLEDGEMENT"),
          adminNotification: state("ADMIN"),
        },
      });
  } catch (error) {
    // The consent record is part of the enquiry contract: if the privacy
    // tables are not migrated yet, the enquiry cannot be accepted (accepting
    // it without a consent record would recreate the Phase A gap). The
    // transaction has already rolled back, so nothing is half-saved.
    if (isPrivacySchemaUnavailable(error))
      return response.status(503).json({
        error: "Privacy features are temporarily unavailable",
        code: "PRIVACY_TEMPORARILY_UNAVAILABLE",
      });
    return next(error);
  }
});

router.get(
  "/admin/enquiries",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const query = adminEnquiryQuerySchema.parse(request.query);
      const pagination = parseAdminListPagination({
        limit: query.limit,
        offset: query.offset,
      });
      const database = requireDb();
      const filters = [];
      if (query.status) filters.push(eq(enquiries.status, query.status));
      if (query.source) filters.push(eq(enquiries.source, query.source));
      if (query.actorType)
        filters.push(eq(enquiries.actorType, query.actorType));
      if (query.assignedToUserId)
        filters.push(eq(enquiries.assignedToUserId, query.assignedToUserId));
      if (query.search) {
        const pattern = `%${query.search.replace(/[\\%_]/g, "\\$&")}%`;
        const searchFilter = or(
          ilike(enquiries.reference, pattern),
          ilike(enquiries.name, pattern),
          ilike(enquiries.organizationName, pattern),
          ilike(enquiries.email, pattern),
          ilike(enquiries.city, pattern),
        );
        if (searchFilter) filters.push(searchFilter);
      }
      const rows = await database
        .select({
          id: enquiries.id,
          reference: enquiries.reference,
          name: enquiries.name,
          organizationName: enquiries.organizationName,
          email: enquiries.email,
          phone: enquiries.phone,
          city: enquiries.city,
          actorType: enquiries.actorType,
          experienceYears: enquiries.experienceYears,
          message: enquiries.message,
          source: enquiries.source,
          status: enquiries.status,
          assignedToUserId: enquiries.assignedToUserId,
          assignedToName: users.displayName,
          closedAt: enquiries.closedAt,
          createdAt: enquiries.createdAt,
          updatedAt: enquiries.updatedAt,
        })
        .from(enquiries)
        .leftJoin(users, eq(users.id, enquiries.assignedToUserId))
        .where(filters.length ? and(...filters) : undefined)
        .orderBy(desc(enquiries.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        enquiries: rows,
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

// Admin audit 20 Dec 2026: assignment existed in the PATCH below (assignee
// must be an active Admin) but no endpoint listed who can be assigned, so
// the dashboard could not offer it. Read-only list of active ADMIN users;
// no schema change and no new write path.
router.get(
  "/admin/team-members",
  requireAuth(),
  requireRole("ADMIN"),
  async (_request, response, next) => {
    try {
      const database = requireDb();
      const members = await database
        .select({
          id: users.id,
          displayName: users.displayName,
          email: users.email,
        })
        .from(users)
        .where(and(eq(users.role, "ADMIN"), eq(users.isActive, true)))
        .orderBy(users.displayName);
      return response.json({ members });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/admin/enquiries/:id",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const enquiryId = z.string().uuid().parse(request.params.id);
      const input = adminEnquiryUpdateSchema.parse(request.body);
      const database = requireDb();
      if (input.assignedToUserId) {
        const [assignee] = await database
          .select({ id: users.id })
          .from(users)
          .where(
            and(
              eq(users.id, input.assignedToUserId),
              eq(users.role, "ADMIN"),
              eq(users.isActive, true),
            ),
          )
          .limit(1);
        if (!assignee)
          return response
            .status(400)
            .json({ error: "Assignee must be an active Admin" });
      }
      const now = new Date();
      const patch: {
        status?: "NEW" | "IN_REVIEW" | "CONTACTED" | "CLOSED";
        assignedToUserId?: string | null;
        closedAt?: Date | null;
        updatedAt: Date;
      } = { updatedAt: now };
      if (input.status !== undefined) {
        patch.status = input.status;
        patch.closedAt = input.status === "CLOSED" ? now : null;
      }
      if (input.assignedToUserId !== undefined)
        patch.assignedToUserId = input.assignedToUserId;

      const updated = await database.transaction(async (tx) => {
        const [row] = await tx
          .update(enquiries)
          .set(patch)
          .where(eq(enquiries.id, enquiryId))
          .returning({
            id: enquiries.id,
            reference: enquiries.reference,
            status: enquiries.status,
            assignedToUserId: enquiries.assignedToUserId,
            closedAt: enquiries.closedAt,
            updatedAt: enquiries.updatedAt,
          });
        if (!row) return null;
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "ENQUIRY_UPDATED",
          entityType: "ENQUIRY",
          entityId: row.id,
          metadata: JSON.stringify({
            status: input.status,
            assignedToUserId: input.assignedToUserId,
            note: input.note,
          }),
        });
        return row;
      });
      if (!updated)
        return response.status(404).json({ error: "Enquiry not found" });
      return response.json({ enquiry: updated });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/admin/enquiries/:id/consent",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const enquiryId = z.string().uuid().parse(request.params.id);
      const database = requireDb();
      const [enquiry] = await database
        .select({ id: enquiries.id })
        .from(enquiries)
        .where(eq(enquiries.id, enquiryId))
        .limit(1);
      if (!enquiry)
        return response.status(404).json({ error: "Enquiry not found" });
      const events = await database
        .select()
        .from(privacyConsentEvents)
        .where(eq(privacyConsentEvents.subjectId, enquiryId))
        .orderBy(desc(privacyConsentEvents.createdAt));
      // Sensitive-read audit (best-effort): who looked at this
      // enquiry's consent record.
      await writeAuditLogBestEffort(database, {
        actorUserId: request.auth!.userId,
        action: "ADMIN_ENQUIRY_CONSENT_READ",
        entityType: "ENQUIRY",
        entityId: enquiryId,
      });
      return response.json({
        enquiryId,
        consentEvents: events.map((event) => ({
          id: event.id,
          action: event.action,
          purpose: event.purpose,
          version: event.consentVersion,
          actor: event.actor,
          createdAt: event.createdAt,
        })),
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/admin/enquiries/:id/history",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const enquiryId = z.string().uuid().parse(request.params.id);
      const database = requireDb();
      const [enquiry] = await database
        .select({ id: enquiries.id })
        .from(enquiries)
        .where(eq(enquiries.id, enquiryId))
        .limit(1);
      if (!enquiry)
        return response.status(404).json({ error: "Enquiry not found" });
      const history = await database
        .select({
          id: auditLogs.id,
          actorUserId: auditLogs.actorUserId,
          actorName: users.displayName,
          action: auditLogs.action,
          metadata: auditLogs.metadata,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .leftJoin(users, eq(users.id, auditLogs.actorUserId))
        .where(
          and(
            eq(auditLogs.entityType, "ENQUIRY"),
            eq(auditLogs.entityId, enquiryId),
          ),
        )
        .orderBy(desc(auditLogs.createdAt));
      return response.json({
        history: history.map((entry) => ({
          ...entry,
          metadata: parseAuditMetadata(entry.metadata),
        })),
      });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
