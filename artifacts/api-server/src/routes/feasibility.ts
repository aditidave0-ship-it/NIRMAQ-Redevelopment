import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import express, {
  Router,
  type IRouter,
  type NextFunction,
  type Request,
  type Response,
} from "express";
import { del, get, put } from "@vercel/blob";
import { z } from "@workspace/api-zod";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  lt,
  ne,
  or,
} from "drizzle-orm";
import {
  authRateLimitSubject,
  enforceAuthRateLimit,
  tooManyRequestsError,
  AUTH_RATE_LIMIT_POLICIES,
} from "../lib/auth-rate-limit";
import {
  auditLogs,
  feasibilityAssessments,
  feasibilityAssumptions,
  feasibilityDocuments,
  feasibilityPropertyData,
  feasibilityRequests,
  feasibilityStatusHistory,
  organizations,
  societies,
} from "@workspace/db";
import { getDb, requireAuth, requireRole } from "../lib/session";
import {
  assessmentHasPublishableContent,
  assertFeasibilityOwnership,
  assertFeasibilityTransition,
  canSocietyEditFeasibility,
  documentContentMatchesType,
  FEASIBILITY_STATUSES,
  MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY,
  requiresMissingInformation,
  STALE_FEASIBILITY_DRAFT_DAYS,
  type FeasibilityStatus,
} from "../lib/feasibility-policy";
import { closeStaleDraftFeasibilityRequests } from "../lib/feasibility-maintenance";
import { parseListPagination } from "../lib/pagination";
import { parseEmptyBody, phoneSchema } from "../lib/validation";
import { writeAuditLogBestEffort } from "../lib/audit";

const router: IRouter = Router();
const optionalText = (max: number) =>
  z.string().trim().max(max).nullable().optional();

const societyDetailsSchema = z
  .object({
    societyName: z.string().trim().min(2).max(220),
    propertyAddress: z.string().trim().min(5).max(2000),
    locality: z.string().trim().min(2).max(180),
    city: z.string().trim().min(2).max(120),
    pinCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter a valid 6-digit PIN code"),
    contactPerson: z.string().trim().min(2).max(160),
    contactEmail: z.string().trim().email().max(320),
    contactPhone: phoneSchema,
  })
  .strict();

const boundedInteger = (max: number) =>
  z.number().int().nonnegative().max(max).nullable().optional();

const propertyDataSchema = z
  .object({
    plotArea: optionalText(160),
    numberBuildings: boundedInteger(1000),
    numberWings: boundedInteger(5000),
    existingFloors: optionalText(160),
    residentialUnits: boundedInteger(100000),
    commercialUnits: boundedInteger(100000),
    existingBuiltUpInformation: optionalText(4000),
    approximateBuildingAge: boundedInteger(300),
    existingParking: optionalText(2000),
    existingAmenities: optionalText(2000),
    ctsSurveyInformation: optionalText(2000),
    existingApprovedPlans: optionalText(2000),
    propertyCardInformation: optionalText(2000),
    conveyanceInformation: optionalText(2000),
    existingFsiInformation: optionalText(2000),
    roadWidth: optionalText(160),
    reservationsRestrictions: optionalText(4000),
    otherPropertyInformation: optionalText(4000),
    unknownFields: z
      .array(z.string().trim().min(1).max(80))
      .max(30)
      .refine((values) => new Set(values).size === values.length, {
        message: "unknownFields must not contain duplicates",
      })
      .default([]),
  })
  .strict();

const requestInputSchema = societyDetailsSchema
  .extend({
    propertyData: propertyDataSchema,
  })
  .strict();
const statusSchema = z
  .object({
    status: z.enum(FEASIBILITY_STATUSES),
    note: optionalText(4000),
    missingInformation: optionalText(4000),
  })
  .strict();
const assessmentSchema = z
  .object({
    existingProperty: optionalText(8000),
    plotInformation: optionalText(8000),
    existingBuiltUpArea: optionalText(8000),
    applicablePlanningInputs: optionalText(8000),
    potentialDevelopmentInputs: optionalText(8000),
    rehabilitationRequirement: optionalText(8000),
    potentialSaleComponent: optionalText(8000),
    parkingAmenityConsiderations: optionalText(8000),
    keyConstraints: optionalText(8000),
    professionalNotes: optionalText(8000),
    documentsReviewed: z
      .array(z.string().uuid())
      .max(100)
      .refine((values) => new Set(values).size === values.length, {
        message: "documentsReviewed must not contain duplicates",
      })
      .default([]),
    assumptions: z
      .array(z.string().trim().min(2).max(4000))
      .max(100)
      .default([]),
    assessmentDate: z.string().datetime().nullable().optional(),
  })
  .strict();

const ALLOWED_DOCUMENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
]);
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

function reference(): string {
  return `FEAS-${new Date().getUTCFullYear()}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function privateStorageConfigured(): boolean {
  return Boolean(
    process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN,
  );
}

async function rateLimitFeasibilityCreate(
  database: ReturnType<typeof getDb>,
  request: { ip?: string },
  organizationId: string,
) {
  // Prompt L, Task 1 (F6, request half) — the creation route had no quota.
  // Two buckets, same shape as the auth actions: a per-IP bucket at 10x and
  // a per-organization bucket at the policy limit. A society creates a
  // feasibility request once per redevelopment cycle; 5 a day is far above
  // any legitimate need. Runs before the transaction, so a limited request
  // creates nothing.
  await enforceAuthRateLimit(
    database,
    "FEASIBILITY_CREATE",
    authRateLimitSubject(request.ip || "unknown", "*"),
    {
      ...AUTH_RATE_LIMIT_POLICIES.FEASIBILITY_CREATE,
      limit: AUTH_RATE_LIMIT_POLICIES.FEASIBILITY_CREATE.limit * 10,
    },
  );
  await enforceAuthRateLimit(
    database,
    "FEASIBILITY_CREATE",
    authRateLimitSubject("organization", organizationId),
    AUTH_RATE_LIMIT_POLICIES.FEASIBILITY_CREATE,
  );
}

// Prompt L, Task 3 (F6, document half) — the hard cap on documents per
// feasibility request. The number is the FEASIBILITY_DOCUMENT policy limit
// (20), so the burst bucket and the cap always agree: the bucket bounds
// uploads per day, the reservation below is the cap. A rate bucket is a
// rate, not a cap — without the count, 20 uploads a day forever would
// still accumulate. Counts AVAILABLE documents only; removed documents do
// not consume the cap.
const FEASIBILITY_DOCUMENT_CAP =
  AUTH_RATE_LIMIT_POLICIES.FEASIBILITY_DOCUMENT.limit;

// Prompt J Run 2 follow-up, Task 3 (C1) — the 20-document cap was
// raceable (TOCTOU): the old code counted AVAILABLE documents on a
// non-transactional connection, then put() the Blob, then inserted the
// row, so N concurrent uploads all saw the same count and all inserted.
// The fix reserves a slot atomically instead of counting then inserting:
//
//   reserve (transaction) -> Blob put() -> finalise
//     1. Lock the feasibility-request row FOR UPDATE. That serializes
//        reservations for this request (on real Postgres the second
//        transaction waits on the row lock; the PGlite suite serializes
//        transactions the same way) — the count below can no longer be
//        read by two uploads at once.
//     2. Drop PENDING_UPLOAD placeholders older than the TTL (see below),
//        re-count AVAILABLE + PENDING_UPLOAD rows, refuse (429) at the
//        cap, and insert a PENDING_UPLOAD placeholder row holding the
//        slot. The placeholder is the reservation: it is counted, so the
//        next upload in line sees it.
//     3. The Vercel Blob put() stays OUTSIDE the transaction (a network
//        call must never hold a row lock). The placeholder already
//        carries the final storageKey/size/checksum, so the put writes
//        exactly the reserved object.
//     4. Finalise flips the placeholder to AVAILABLE. If the put (or the
//        finalise) fails, the placeholder is deleted, freeing the slot.
//        Nothing about the Blob put is retried here: a retry is a new
//        upload, which reserves a new slot.
//
// A placeholder abandoned by a crashed process (put/finalise never ran)
// would hold a slot forever, so placeholders older than
// PENDING_DOCUMENT_TTL_MS are deleted by the next reservation. 15 minutes
// is far above a ≤10 MB put; a live upload never has a placeholder that
// old. PENDING_UPLOAD rows are invisible to clients: requestDetail lists
// AVAILABLE documents only.
const PENDING_DOCUMENT_TTL_MS = 15 * 60 * 1000;

type ReservedDocumentSlot = {
  id: string;
  storageKey: string;
};

async function rateLimitFeasibilityDocument(
  database: ReturnType<typeof getDb>,
  requestId: string,
) {
  await enforceAuthRateLimit(
    database,
    "FEASIBILITY_DOCUMENT",
    authRateLimitSubject("feasibility-request", requestId),
    AUTH_RATE_LIMIT_POLICIES.FEASIBILITY_DOCUMENT,
  );
}

async function reserveFeasibilityDocumentSlot(
  database: ReturnType<typeof getDb>,
  slot: {
    requestId: string;
    uploadedByUserId: string;
    category: string;
    fileName: string;
    contentType: string;
    sizeBytes: number;
    checksumSha256: string;
    storageKey: string;
  },
): Promise<ReservedDocumentSlot> {
  return database.transaction(async (tx) => {
    const [locked] = await tx
      .select()
      .from(feasibilityRequests)
      .where(eq(feasibilityRequests.id, slot.requestId))
      .for("update");
    if (!locked)
      throw Object.assign(new Error("Feasibility request not found"), {
        status: 404,
      });
    // Re-checked under the lock: the status may have changed since the
    // route's pre-check (e.g. the society submitted while uploading).
    if (!canSocietyEditFeasibility(locked.status))
      throw Object.assign(
        new Error("Documents cannot be added in this status"),
        { status: 409 },
      );
    await tx
      .delete(feasibilityDocuments)
      .where(
        and(
          eq(feasibilityDocuments.requestId, slot.requestId),
          eq(feasibilityDocuments.status, "PENDING_UPLOAD"),
          lt(
            feasibilityDocuments.createdAt,
            new Date(Date.now() - PENDING_DOCUMENT_TTL_MS),
          ),
        ),
      );
    const [existing] = await tx
      .select({ value: count() })
      .from(feasibilityDocuments)
      .where(
        and(
          eq(feasibilityDocuments.requestId, slot.requestId),
          inArray(feasibilityDocuments.status, ["AVAILABLE", "PENDING_UPLOAD"]),
        ),
      );
    if ((existing?.value ?? 0) >= FEASIBILITY_DOCUMENT_CAP)
      throw tooManyRequestsError();
    const [reserved] = await tx
      .insert(feasibilityDocuments)
      .values({
        ...slot,
        storageProvider: "VERCEL_BLOB_PRIVATE",
        status: "PENDING_UPLOAD",
      })
      .returning({ id: feasibilityDocuments.id });
    return { id: reserved.id, storageKey: slot.storageKey };
  });
}

async function finaliseFeasibilityDocumentSlot(
  database: ReturnType<typeof getDb>,
  documentId: string,
): Promise<void> {
  const [updated] = await database
    .update(feasibilityDocuments)
    .set({ status: "AVAILABLE", updatedAt: new Date() })
    .where(
      and(
        eq(feasibilityDocuments.id, documentId),
        eq(feasibilityDocuments.status, "PENDING_UPLOAD"),
      ),
    )
    .returning({ id: feasibilityDocuments.id });
  if (!updated)
    throw Object.assign(
      new Error("Document reservation was lost before the upload finished"),
      { status: 500 },
    );
}

async function discardFeasibilityDocumentSlot(
  database: ReturnType<typeof getDb>,
  documentId: string,
): Promise<void> {
  // Only a placeholder may be discarded — never an AVAILABLE row.
  await database
    .delete(feasibilityDocuments)
    .where(
      and(
        eq(feasibilityDocuments.id, documentId),
        eq(feasibilityDocuments.status, "PENDING_UPLOAD"),
      ),
    );
}

async function societyIdForOrganization(
  organizationId: string | null,
): Promise<string | null> {
  if (!organizationId) return null;
  const [society] = await getDb()
    .select({ id: societies.id })
    .from(societies)
    .where(eq(societies.organizationId, organizationId))
    .limit(1);
  return society?.id ?? null;
}

async function requestRecord(id: string) {
  // Malformed IDs are a 404, not a Postgres uuid-cast 500.
  if (!z.string().uuid().safeParse(id).success) return null;
  const [item] = await getDb()
    .select()
    .from(feasibilityRequests)
    .where(eq(feasibilityRequests.id, id))
    .limit(1);
  return item ?? null;
}

async function requestDetail(
  id: string,
  includeUnpublishedAssessment: boolean,
) {
  const database = getDb();
  const request = await requestRecord(id);
  if (!request) return null;
  const [propertyData, documents, history, assessment] = await Promise.all([
    database
      .select()
      .from(feasibilityPropertyData)
      .where(eq(feasibilityPropertyData.requestId, id))
      .limit(1),
    database
      .select({
        id: feasibilityDocuments.id,
        category: feasibilityDocuments.category,
        fileName: feasibilityDocuments.fileName,
        contentType: feasibilityDocuments.contentType,
        sizeBytes: feasibilityDocuments.sizeBytes,
        status: feasibilityDocuments.status,
        createdAt: feasibilityDocuments.createdAt,
      })
      .from(feasibilityDocuments)
      .where(
        and(
          eq(feasibilityDocuments.requestId, id),
          eq(feasibilityDocuments.status, "AVAILABLE"),
        ),
      )
      .orderBy(desc(feasibilityDocuments.createdAt)),
    database
      .select()
      .from(feasibilityStatusHistory)
      .where(eq(feasibilityStatusHistory.requestId, id))
      .orderBy(asc(feasibilityStatusHistory.createdAt)),
    database
      .select()
      .from(feasibilityAssessments)
      .where(eq(feasibilityAssessments.requestId, id))
      .limit(1),
  ]);
  const visibleAssessment =
    assessment[0] && (includeUnpublishedAssessment || assessment[0].publishedAt)
      ? assessment[0]
      : null;
  const assumptions = visibleAssessment
    ? await database
        .select()
        .from(feasibilityAssumptions)
        .where(eq(feasibilityAssumptions.assessmentId, visibleAssessment.id))
        .orderBy(asc(feasibilityAssumptions.createdAt))
    : [];
  return {
    ...request,
    propertyData: propertyData[0] ?? null,
    documents,
    history,
    assessment: visibleAssessment
      ? {
          ...visibleAssessment,
          assumptions: assumptions.map((item) => item.statement),
        }
      : null,
    documentUploadsEnabled: privateStorageConfigured(),
  };
}

async function audit(
  actorUserId: string,
  action: string,
  entityId: string,
  metadata?: object,
) {
  await getDb()
    .insert(auditLogs)
    .values({
      actorUserId,
      action,
      entityType: "FEASIBILITY_REQUEST",
      entityId,
      metadata: metadata ? JSON.stringify(metadata) : null,
    });
}

router.get(
  "/feasibility/me",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const societyId = await societyIdForOrganization(
        request.auth!.organizationId,
      );
      if (!societyId)
        return response.status(409).json({
          error: "Complete your Society profile before requesting feasibility",
        });
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate — no list endpoint
      // returns an unbounded payload.
      const pagination = parseListPagination(request.query);
      const requests = await getDb()
        .select()
        .from(feasibilityRequests)
        .where(eq(feasibilityRequests.societyId, societyId))
        .orderBy(desc(feasibilityRequests.updatedAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        requests,
        documentUploadsEnabled: privateStorageConfigured(),
        pagination: { ...pagination, returned: requests.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/feasibility",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const input = requestInputSchema.parse(request.body);
      const societyId = await societyIdForOrganization(
        request.auth!.organizationId,
      );
      if (!societyId)
        return response.status(409).json({
          error: "Complete your Society profile before requesting feasibility",
        });
      const database = getDb();
      // Prompt L, Task 1 — the F6 creation quota. After the society check
      // and before the transaction, so a limited request creates nothing.
      await rateLimitFeasibilityCreate(
        database,
        request,
        // societyId is non-null here, so the organization exists.
        request.auth!.organizationId!,
      );
      const [created] = await database.transaction(async (tx) => {
        // Prompt J Run 2 follow-up, Task 11 (C4) — the open-request cap.
        // The 5/day rate (above) bounds creations per day, not the total:
        // without this, a society accumulates ~150 open requests a month
        // forever. Lock the society row FOR UPDATE so two concurrent
        // creates for the same society serialize — the count below cannot
        // be read by both at once (the same TOCTOU shape as C1) — then
        // count OPEN requests (every status except CLOSED) inside the
        // same transaction and refuse at the cap. Different societies
        // lock different rows, so they still create in parallel.
        const [society] = await tx
          .select()
          .from(societies)
          .where(eq(societies.id, societyId))
          .for("update");
        if (!society)
          throw Object.assign(
            new Error(
              "Complete your Society profile before requesting feasibility",
            ),
            { status: 409 },
          );
        const [open] = await tx
          .select({ value: count() })
          .from(feasibilityRequests)
          .where(
            and(
              eq(feasibilityRequests.societyId, societyId),
              ne(feasibilityRequests.status, "CLOSED"),
            ),
          );
        if ((open?.value ?? 0) >= MAX_OPEN_FEASIBILITY_REQUESTS_PER_SOCIETY)
          throw tooManyRequestsError();
        const rows = await tx
          .insert(feasibilityRequests)
          .values({
            reference: reference(),
            societyId,
            createdByUserId: request.auth!.userId,
            societyName: input.societyName,
            propertyAddress: input.propertyAddress,
            locality: input.locality,
            city: input.city,
            pinCode: input.pinCode,
            contactPerson: input.contactPerson,
            contactEmail: input.contactEmail,
            contactPhone: input.contactPhone,
          })
          .returning();
        await tx
          .insert(feasibilityPropertyData)
          .values({ requestId: rows[0].id, ...input.propertyData });
        await tx.insert(feasibilityStatusHistory).values({
          requestId: rows[0].id,
          toStatus: "DRAFT",
          changedByUserId: request.auth!.userId,
          note: "Draft created",
        });
        return rows;
      });
      await audit(request.auth!.userId, "FEASIBILITY_CREATED", created.id);
      return response
        .status(201)
        .json({ request: await requestDetail(created.id, false) });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/feasibility/:id",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityOwnership(
        record.societyId,
        await societyIdForOrganization(request.auth!.organizationId),
      );
      return response.json({ request: await requestDetail(record.id, false) });
    } catch (error) {
      return next(error);
    }
  },
);

router.put(
  "/feasibility/:id",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const input = requestInputSchema.parse(request.body);
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityOwnership(
        record.societyId,
        await societyIdForOrganization(request.auth!.organizationId),
      );
      if (!canSocietyEditFeasibility(record.status))
        return response.status(409).json({
          error: "This request cannot be edited in its current status",
        });
      await getDb().transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(feasibilityRequests)
          .where(eq(feasibilityRequests.id, String(request.params.id)))
          .for("update");
        if (!record)
          throw Object.assign(new Error("Feasibility request not found"), {
            status: 404,
          });
        if (!canSocietyEditFeasibility(record.status))
          throw Object.assign(
            new Error("Request status changed. Reload before editing."),
            { status: 409 },
          );

        await tx
          .update(feasibilityRequests)
          .set({
            societyName: input.societyName,
            propertyAddress: input.propertyAddress,
            locality: input.locality,
            city: input.city,
            pinCode: input.pinCode,
            contactPerson: input.contactPerson,
            contactEmail: input.contactEmail,
            contactPhone: input.contactPhone,
            updatedAt: new Date(),
          })
          .where(eq(feasibilityRequests.id, record.id));
        await tx
          .update(feasibilityPropertyData)
          .set({ ...input.propertyData, updatedAt: new Date() })
          .where(eq(feasibilityPropertyData.requestId, record.id));
      });
      await audit(request.auth!.userId, "FEASIBILITY_UPDATED", record.id);
      return response.json({ request: await requestDetail(record.id, false) });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/feasibility/:id/submit",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityOwnership(
        record.societyId,
        await societyIdForOrganization(request.auth!.organizationId),
      );
      const target: FeasibilityStatus = "SUBMITTED";
      assertFeasibilityTransition(record.status, target);
      await getDb().transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(feasibilityRequests)
          .where(eq(feasibilityRequests.id, String(request.params.id)))
          .for("update");
        if (!record)
          throw Object.assign(new Error("Feasibility request not found"), {
            status: 404,
          });
        assertFeasibilityTransition(record.status, target);

        await tx
          .update(feasibilityRequests)
          .set({
            status: target,
            submittedAt: new Date(),
            missingInformation: null,
            updatedAt: new Date(),
          })
          .where(eq(feasibilityRequests.id, record.id));
        await tx.insert(feasibilityStatusHistory).values({
          requestId: record.id,
          fromStatus: record.status,
          toStatus: target,
          changedByUserId: request.auth!.userId,
          note:
            record.status === "MORE_INFORMATION_REQUIRED"
              ? "Additional information supplied"
              : "Submitted for review",
        });
      });
      await audit(request.auth!.userId, "FEASIBILITY_SUBMITTED", record.id);
      return response.json({ request: await requestDetail(record.id, false) });
    } catch (error) {
      return next(error);
    }
  },
);

// Prompt J Run 4 (H3-3) — upload metadata arrives in headers (see the
// documents route below), encodeURIComponent'd by the caller. A missing,
// repeated or undecodable header parses as undefined, so the Zod check in
// the handler rejects it with 400.
function decodeUploadHeader(
  value: string | string[] | undefined,
): string | undefined {
  // Encoded values are at most ~3x the decoded cap (500 chars); refuse
  // oversized headers before decoding them.
  if (typeof value !== "string" || value.length === 0 || value.length > 2048)
    return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

const uploadFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "Invalid file name");
const uploadCategorySchema = z
  .string()
  .trim()
  .min(2)
  .max(80)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "Invalid category");

// Security audit 2026-12-21 — upload quota/concurrency BEFORE the body
// is parsed. express.raw buffers up to 10 MB per request; previously
// ownership, status, quota and header validation all ran after that
// buffering, so an ineligible caller could still force 10 MB reads.
// This pre-check runs before the parser: storage configured, declared
// content-length within the cap, allowed content type, metadata in
// headers (not query), request exists, caller owns it, status allows
// documents, and the document cap is not already reached. The handler
// re-checks everything after parsing (defence in depth) and the
// rate-limit charge stays after content validation, so an invalid
// upload still does not consume quota.
async function feasibilityUploadPrecheck(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  try {
    if (!privateStorageConfigured())
      return response
        .status(503)
        .json({ error: "Secure document storage is not configured yet" });
    const declaredLength = request.headers["content-length"];
    if (declaredLength !== undefined) {
      if (!/^\d{1,10}$/.test(declaredLength))
        return response.status(400).json({ error: "Invalid content length" });
      if (Number(declaredLength) > MAX_DOCUMENT_BYTES)
        return response.status(413).json({ error: "Document is too large" });
      if (Number(declaredLength) === 0)
        return response
          .status(400)
          .json({ error: "Document content is required" });
    }
    const contentType = String(request.headers["content-type"] ?? "").split(
      ";",
    )[0];
    if (!ALLOWED_DOCUMENT_TYPES.has(contentType))
      return response
        .status(415)
        .json({ error: "Only PDF, JPG and PNG documents are supported" });
    if (
      request.query.fileName !== undefined ||
      request.query.category !== undefined
    )
      return response.status(400).json({
        error:
          "Send fileName and category in request headers, not the query string",
      });
    uploadFileNameSchema.parse(
      decodeUploadHeader(request.headers["x-feasibility-filename"]),
    );
    uploadCategorySchema.parse(
      decodeUploadHeader(request.headers["x-feasibility-category"]),
    );
    const record = await requestRecord(String(request.params.id));
    if (!record)
      return response
        .status(404)
        .json({ error: "Feasibility request not found" });
    assertFeasibilityOwnership(
      record.societyId,
      await societyIdForOrganization(request.auth!.organizationId),
    );
    if (!canSocietyEditFeasibility(record.status))
      return response
        .status(409)
        .json({ error: "Documents cannot be added in this status" });
    const [existing] = await getDb()
      .select({ value: count() })
      .from(feasibilityDocuments)
      .where(
        and(
          eq(feasibilityDocuments.requestId, record.id),
          or(
            eq(feasibilityDocuments.status, "AVAILABLE"),
            and(
              eq(feasibilityDocuments.status, "PENDING_UPLOAD"),
              gt(
                feasibilityDocuments.createdAt,
                new Date(Date.now() - PENDING_DOCUMENT_TTL_MS),
              ),
            ),
          ),
        ),
      );
    if ((existing?.value ?? 0) >= FEASIBILITY_DOCUMENT_CAP) {
      response.setHeader("Retry-After", "3600");
      return response
        .status(429)
        .json({ error: "Too many requests. Please try again later." });
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

// In-process concurrency cap for upload parsing: at most this many
// 10 MB bodies are buffered at once per instance. (Serverless runs
// several instances, so this bounds per-instance memory, not global
// throughput — the per-request quota above is the global bound.)
export const MAX_CONCURRENT_DOCUMENT_UPLOADS = 4;
let activeDocumentUploads = 0;

export function tryAcquireDocumentUploadSlot(): boolean {
  if (activeDocumentUploads >= MAX_CONCURRENT_DOCUMENT_UPLOADS) return false;
  activeDocumentUploads += 1;
  return true;
}

export function releaseDocumentUploadSlot(): void {
  activeDocumentUploads = Math.max(0, activeDocumentUploads - 1);
}

function documentUploadConcurrencyGuard(
  _request: Request,
  response: Response,
  next: NextFunction,
) {
  if (!tryAcquireDocumentUploadSlot()) {
    response.setHeader("Retry-After", "5");
    return response
      .status(429)
      .json({ error: "Too many requests. Please try again later." });
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseDocumentUploadSlot();
  };
  response.once("finish", release);
  response.once("close", release);
  return next();
}

router.post(
  "/feasibility/:id/documents",
  requireAuth(),
  requireRole("SOCIETY"),
  feasibilityUploadPrecheck,
  documentUploadConcurrencyGuard,
  express.raw({
    type: ["application/pdf", "image/jpeg", "image/png"],
    limit: MAX_DOCUMENT_BYTES,
  }),
  async (request, response, next) => {
    try {
      if (!privateStorageConfigured())
        return response
          .status(503)
          .json({ error: "Secure document storage is not configured yet" });
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityOwnership(
        record.societyId,
        await societyIdForOrganization(request.auth!.organizationId),
      );
      if (!canSocietyEditFeasibility(record.status))
        return response
          .status(409)
          .json({ error: "Documents cannot be added in this status" });
      // Prompt J Run 4 (H3-3) — fileName/category no longer travel in
      // the URL query string: edge/proxy logs, browser history and
      // referers all record the full URL, so private document names and
      // categories leaked outside the app's control (the app's own logs
      // strip the query; nothing else does). They arrive in request
      // headers instead (x-feasibility-filename / x-feasibility-category,
      // encodeURIComponent'd by the caller) — headers are not part of
      // the URL and carry the same values with the existing parsers.
      // The query form is rejected outright (400) so a stale caller
      // fails loudly instead of silently leaking metadata into logs.
      // Multipart fields would need a new parsing dependency, and the
      // upload body is a raw binary stream — headers are the change
      // that needs no new dependency and no lockfile change.
      if (
        request.query.fileName !== undefined ||
        request.query.category !== undefined
      )
        return response.status(400).json({
          error:
            "Send fileName and category in request headers, not the query string",
        });
      const fileName = uploadFileNameSchema.parse(
        decodeUploadHeader(request.headers["x-feasibility-filename"]),
      );
      const category = uploadCategorySchema.parse(
        decodeUploadHeader(request.headers["x-feasibility-category"]),
      );
      const contentType = String(request.headers["content-type"] ?? "").split(
        ";",
      )[0];
      if (!ALLOWED_DOCUMENT_TYPES.has(contentType))
        return response
          .status(415)
          .json({ error: "Only PDF, JPG and PNG documents are supported" });
      if (!Buffer.isBuffer(request.body) || request.body.length === 0)
        return response
          .status(400)
          .json({ error: "Document content is required" });
      if (!documentContentMatchesType(request.body, contentType))
        return response
          .status(400)
          .json({ error: "Document content does not match its file type" });
      // Prompt L, Task 3 — the F6 document quota. After validation (so an
      // invalid upload does not consume quota) and before the Blob put, so
      // a limited upload never writes a Blob object or a row.
      await rateLimitFeasibilityDocument(getDb(), record.id);
      const safeName = fileName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-180);
      const storageKey = `feasibility/${record.id}/${randomBytes(12).toString("hex")}-${safeName}`;
      // Prompt J Run 2 follow-up, Task 3 (C1) — reserve the slot first
      // (row-locked transaction, see reserveFeasibilityDocumentSlot),
      // then put the Blob, then finalise. A refused upload reserves
      // nothing, so it writes no Blob object and no row; a failed put
      // deletes the placeholder, freeing the slot.
      const slot = await reserveFeasibilityDocumentSlot(getDb(), {
        requestId: record.id,
        uploadedByUserId: request.auth!.userId,
        category,
        fileName,
        contentType,
        sizeBytes: request.body.length,
        checksumSha256: createHash("sha256").update(request.body).digest("hex"),
        storageKey,
      });
      try {
        await put(storageKey, request.body, {
          access: "private",
          contentType,
          addRandomSuffix: false,
        });
      } catch (error) {
        await discardFeasibilityDocumentSlot(getDb(), slot.id);
        throw error;
      }
      try {
        await finaliseFeasibilityDocumentSlot(getDb(), slot.id);
      } catch (error) {
        await discardFeasibilityDocumentSlot(getDb(), slot.id);
        // The Blob was already stored; delete it so a failed finalise does
        // not leave an unreferenced private document behind.
        await del(storageKey).catch(() => undefined);
        throw error;
      }
      const document = { id: slot.id, fileName };
      await audit(
        request.auth!.userId,
        "FEASIBILITY_DOCUMENT_ADDED",
        record.id,
        { documentId: document.id, category },
      );
      return response.status(201).json({ document });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/feasibility/:id/documents/:documentId",
  requireAuth(),
  requireRole("SOCIETY", "ADMIN"),
  async (request, response, next) => {
    try {
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response.status(404).json({ error: "Document not found" });
      if (request.auth!.role === "SOCIETY")
        assertFeasibilityOwnership(
          record.societyId,
          await societyIdForOrganization(request.auth!.organizationId),
        );
      // Validate the UUID before it reaches a uuid column comparison
      // (a malformed id is a 404, never a database error).
      const documentId = z.string().uuid().safeParse(request.params.documentId);
      if (!documentId.success)
        return response.status(404).json({ error: "Document not found" });
      const [document] = await getDb()
        .select()
        .from(feasibilityDocuments)
        .where(
          and(
            eq(feasibilityDocuments.id, documentId.data),
            eq(feasibilityDocuments.requestId, record.id),
            eq(feasibilityDocuments.status, "AVAILABLE"),
          ),
        )
        .limit(1);
      if (!document)
        return response.status(404).json({ error: "Document not found" });
      const blob = await get(document.storageKey, { access: "private" });
      if (!blob || blob.statusCode !== 200)
        return response.status(404).json({ error: "Document not found" });
      // Sensitive-read audit (best-effort): private document downloads,
      // whoever the reader is.
      await writeAuditLogBestEffort(getDb(), {
        actorUserId: request.auth!.userId,
        action: "FEASIBILITY_DOCUMENT_DOWNLOADED",
        entityType: "FEASIBILITY_REQUEST",
        entityId: record.id,
        metadata: { documentId: document.id, role: request.auth!.role },
      });
      response.setHeader("Content-Type", document.contentType);
      response.setHeader(
        "Content-Disposition",
        `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`,
      );
      response.setHeader("Cache-Control", "private, no-store");
      return Readable.fromWeb(blob.stream as never).pipe(response);
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/admin/feasibility",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate.
      const pagination = parseListPagination(request.query);
      const requests = await getDb()
        .select({
          id: feasibilityRequests.id,
          reference: feasibilityRequests.reference,
          societyName: feasibilityRequests.societyName,
          locality: feasibilityRequests.locality,
          city: feasibilityRequests.city,
          status: feasibilityRequests.status,
          submittedAt: feasibilityRequests.submittedAt,
          updatedAt: feasibilityRequests.updatedAt,
        })
        .from(feasibilityRequests)
        .orderBy(desc(feasibilityRequests.updatedAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        requests,
        pagination: { ...pagination, returned: requests.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/admin/feasibility/close-stale-drafts",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      // Prompt J Run 2 follow-up, Task 11 (C4) — manual trigger for the
      // stale-DRAFT auto-close (lib/feasibility-maintenance.ts), following
      // the /admin/enquiry-email-jobs/process pattern. There is no
      // cron/scheduler in this repo yet: until one exists, schedule a
      // daily call to this endpoint (for example a Vercel Cron hitting it
      // with an admin session). The history rows are recorded against the
      // invoking admin, with a note marking each closure automatic.
      const closed = await closeStaleDraftFeasibilityRequests({
        changedByUserId: request.auth!.userId,
      });
      return response.json({
        closed,
        closedCount: closed.length,
        staleAfterDays: STALE_FEASIBILITY_DRAFT_DAYS,
        notice:
          "Schedule this daily so stale drafts close without an operator.",
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/admin/feasibility/:id",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const detail = await requestDetail(String(request.params.id), true);
      if (!detail)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      // Sensitive-read audit (best-effort).
      await writeAuditLogBestEffort(getDb(), {
        actorUserId: request.auth!.userId,
        action: "ADMIN_FEASIBILITY_READ",
        entityType: "FEASIBILITY_REQUEST",
        entityId: detail.id,
      });
      return response.json({ request: detail });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/admin/feasibility/:id/status",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const input = statusSchema.parse(request.body);
      if (input.status === "ASSESSMENT_READY")
        return response.status(400).json({
          error: "Publish the professional assessment to mark it ready",
        });
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityTransition(record.status, input.status);
      if (requiresMissingInformation(input.status) && !input.missingInformation)
        return response
          .status(400)
          .json({ error: "Describe the additional information required" });
      await getDb().transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(feasibilityRequests)
          .where(eq(feasibilityRequests.id, String(request.params.id)))
          .for("update");
        if (!record)
          throw Object.assign(new Error("Feasibility request not found"), {
            status: 404,
          });
        assertFeasibilityTransition(record.status, input.status);

        await tx
          .update(feasibilityRequests)
          .set({
            status: input.status,
            missingInformation:
              input.status === "MORE_INFORMATION_REQUIRED"
                ? input.missingInformation
                : null,
            closedAt: input.status === "CLOSED" ? new Date() : null,
            updatedAt: new Date(),
          })
          .where(eq(feasibilityRequests.id, record.id));
        await tx.insert(feasibilityStatusHistory).values({
          requestId: record.id,
          fromStatus: record.status,
          toStatus: input.status,
          changedByUserId: request.auth!.userId,
          note: input.note ?? input.missingInformation ?? null,
        });
      });
      await audit(
        request.auth!.userId,
        "FEASIBILITY_STATUS_CHANGED",
        record.id,
        { from: record.status, to: input.status },
      );
      return response.json({ request: await requestDetail(record.id, true) });
    } catch (error) {
      return next(error);
    }
  },
);

router.put(
  "/admin/feasibility/:id/assessment",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const input = assessmentSchema.parse(request.body);
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      if (["DRAFT", "ASSESSMENT_READY", "CLOSED"].includes(record.status))
        return response.status(409).json({
          error: "An assessment cannot be edited in this status",
        });
      const database = getDb();
      const assessment = await database.transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(feasibilityRequests)
          .where(eq(feasibilityRequests.id, String(request.params.id)))
          .for("update");
        if (!record)
          throw Object.assign(new Error("Feasibility request not found"), {
            status: 404,
          });
        if (["DRAFT", "ASSESSMENT_READY", "CLOSED"].includes(record.status))
          throw Object.assign(
            new Error("Assessment cannot be edited in this status"),
            { status: 409 },
          );
        // Audit 20 Dec 2026 (workstream C) — documentsReviewed was any
        // list of UUIDs, stored unchecked and later shown to the
        // society. It may only name AVAILABLE documents uploaded for
        // this request, so an assessment can never cite another
        // society's document (or a document that does not exist).
        const reviewedIds = [...new Set(input.documentsReviewed)];
        if (reviewedIds.length) {
          const owned = await tx
            .select({ id: feasibilityDocuments.id })
            .from(feasibilityDocuments)
            .where(
              and(
                eq(feasibilityDocuments.requestId, record.id),
                eq(feasibilityDocuments.status, "AVAILABLE"),
                inArray(feasibilityDocuments.id, reviewedIds),
              ),
            );
          if (owned.length !== reviewedIds.length)
            throw Object.assign(
              new Error(
                "Documents reviewed must be documents uploaded for this request",
              ),
              { status: 400 },
            );
        }

        const [saved] = await tx
          .insert(feasibilityAssessments)
          .values({
            requestId: record.id,
            preparedByUserId: request.auth!.userId,
            existingProperty: input.existingProperty ?? null,
            plotInformation: input.plotInformation ?? null,
            existingBuiltUpArea: input.existingBuiltUpArea ?? null,
            applicablePlanningInputs: input.applicablePlanningInputs ?? null,
            potentialDevelopmentInputs:
              input.potentialDevelopmentInputs ?? null,
            rehabilitationRequirement: input.rehabilitationRequirement ?? null,
            potentialSaleComponent: input.potentialSaleComponent ?? null,
            parkingAmenityConsiderations:
              input.parkingAmenityConsiderations ?? null,
            keyConstraints: input.keyConstraints ?? null,
            professionalNotes: input.professionalNotes ?? null,
            documentsReviewed: reviewedIds,
            assessmentDate: input.assessmentDate
              ? new Date(input.assessmentDate)
              : null,
          })
          .onConflictDoUpdate({
            target: feasibilityAssessments.requestId,
            set: {
              preparedByUserId: request.auth!.userId,
              existingProperty: input.existingProperty ?? null,
              plotInformation: input.plotInformation ?? null,
              existingBuiltUpArea: input.existingBuiltUpArea ?? null,
              applicablePlanningInputs: input.applicablePlanningInputs ?? null,
              potentialDevelopmentInputs:
                input.potentialDevelopmentInputs ?? null,
              rehabilitationRequirement:
                input.rehabilitationRequirement ?? null,
              potentialSaleComponent: input.potentialSaleComponent ?? null,
              parkingAmenityConsiderations:
                input.parkingAmenityConsiderations ?? null,
              keyConstraints: input.keyConstraints ?? null,
              professionalNotes: input.professionalNotes ?? null,
              documentsReviewed: reviewedIds,
              assessmentDate: input.assessmentDate
                ? new Date(input.assessmentDate)
                : null,
              updatedAt: new Date(),
            },
          })
          .returning();
        await tx
          .delete(feasibilityAssumptions)
          .where(eq(feasibilityAssumptions.assessmentId, saved.id));
        if (input.assumptions.length)
          await tx.insert(feasibilityAssumptions).values(
            input.assumptions.map((statement) => ({
              assessmentId: saved.id,
              statement,
              createdByUserId: request.auth!.userId,
            })),
          );
        return saved;
      });
      await audit(
        request.auth!.userId,
        "FEASIBILITY_ASSESSMENT_UPDATED",
        record.id,
        { assessmentId: assessment.id },
      );
      return response.json({ request: await requestDetail(record.id, true) });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/admin/feasibility/:id/publish",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const record = await requestRecord(String(request.params.id));
      if (!record)
        return response
          .status(404)
          .json({ error: "Feasibility request not found" });
      assertFeasibilityTransition(record.status, "ASSESSMENT_READY");
      const now = new Date();
      // Audit 20 Dec 2026 (workstream C) — the assessment is read and
      // checked inside the transaction, under the request row lock:
      // it must exist AND carry substantive professional content.
      // Every assessment field is optional, so existence alone let an
      // empty assessment be published as "Assessment ready".
      const assessment = await getDb().transaction(async (tx) => {
        const [record] = await tx
          .select()
          .from(feasibilityRequests)
          .where(eq(feasibilityRequests.id, String(request.params.id)))
          .for("update");
        if (!record)
          throw Object.assign(new Error("Feasibility request not found"), {
            status: 404,
          });
        assertFeasibilityTransition(record.status, "ASSESSMENT_READY");
        const [assessment] = await tx
          .select()
          .from(feasibilityAssessments)
          .where(eq(feasibilityAssessments.requestId, record.id))
          .limit(1);
        if (!assessment || !assessmentHasPublishableContent(assessment))
          throw Object.assign(
            new Error("Record a professional assessment before publishing"),
            { status: 409 },
          );

        await tx
          .update(feasibilityAssessments)
          .set({
            publishedAt: now,
            assessmentDate: assessment.assessmentDate ?? now,
            updatedAt: now,
          })
          .where(eq(feasibilityAssessments.id, assessment.id));
        await tx
          .update(feasibilityRequests)
          .set({ status: "ASSESSMENT_READY", updatedAt: now })
          .where(eq(feasibilityRequests.id, record.id));
        await tx.insert(feasibilityStatusHistory).values({
          requestId: record.id,
          fromStatus: record.status,
          toStatus: "ASSESSMENT_READY",
          changedByUserId: request.auth!.userId,
          note: "Professional assessment published to the Society",
        });
        return assessment;
      });
      await audit(
        request.auth!.userId,
        "FEASIBILITY_ASSESSMENT_PUBLISHED",
        record.id,
        { assessmentId: assessment.id },
      );
      return response.json({ request: await requestDetail(record.id, true) });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/feasibility-context/society",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      if (!request.auth!.organizationId)
        return response
          .status(409)
          .json({ error: "Society organization is not available" });
      const [profile] = await getDb()
        .select({
          societyName: organizations.name,
          propertyAddress: societies.address,
          city: societies.city,
          contactPerson: societies.contactName,
          contactEmail: societies.contactEmail,
          contactPhone: societies.contactPhone,
          numberBuildings: societies.numberBuildings,
          numberWings: societies.numberWings,
          residentialUnits: societies.unitCount,
          approximateBuildingAge: societies.buildingAge,
          plotArea: societies.landArea,
        })
        .from(organizations)
        .innerJoin(societies, eq(societies.organizationId, organizations.id))
        .where(eq(organizations.id, request.auth!.organizationId))
        .limit(1);
      return response.json({ profile: profile ?? null });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
