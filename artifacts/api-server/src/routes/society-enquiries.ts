import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
import { and, asc, count, eq, gt, inArray, lt, or, sql } from "drizzle-orm";
import {
  auditLogs,
  enquiries,
  enquiryEmailJobs,
  privacyConsentEvents,
  requireDb,
  societyEnquiryDetails,
  societyEnquiryDocuments,
} from "@workspace/db";
import { requireAuth, requireRole } from "../lib/session";
import {
  AUTH_RATE_LIMIT_POLICIES,
  authRateLimitSubject,
  enforceAuthRateLimit,
} from "../lib/auth-rate-limit";
import {
  consentEventForEnquiry,
  marketingConsentEventForEnquiry,
} from "../lib/consent-policy";
import { isPrivacySchemaUnavailable } from "../lib/privacy-policy";
import { processEnquiryEmailJobs } from "../lib/enquiry-email-jobs";
import { documentContentMatchesType } from "../lib/feasibility-policy";
import { documentUploadConcurrencyGuard } from "../lib/document-upload-concurrency";
import { rejectCrossSiteRequest } from "../lib/request-origin";
import { writeAuditLogBestEffort } from "../lib/audit";
import { MAHARASHTRA_DISTRICTS } from "../lib/maharashtra-locations";
import {
  SOCIETY_DOCUMENT_MAX_BYTES,
  SOCIETY_DOCUMENT_MAX_COUNT,
  SOCIETY_DOCUMENT_TYPES,
  SOCIETY_UPLOAD_TOKEN_TTL_MS,
  checkSocietyLocation,
  idempotencyKeySchema,
  societyDocumentFileNameSchema,
  societyDocumentNameMatchesType,
  societyEnquiryPayloadHash,
  societyEnquirySchema,
  societyEnquiryTotals,
  type SocietyEnquiryInput,
} from "../lib/society-enquiry-policy";

// Society feasibility single-page form (23 Dec 2026). This form is
// API -> PostgreSQL and supersedes the Web3Forms flow for THIS form
// only (AGENTS.md); every other public enquiry is unchanged.
//
// POST /society-enquiries            create (Idempotency-Key required)
// PUT  /society-enquiries/:reference/documents?filename=
//                                     raw-binary upload, x-upload-token
// GET  /admin/society-enquiries/:reference
//                                     ADMIN detail + document metadata
// GET  /admin/society-enquiries/:reference/documents/:documentId/download
//                                     ADMIN-only private-Blob stream
//
// Persistence: the existing enquiries parent row (admin queue, consent
// ledger, email outbox) + the one-to-one society_enquiry_details row,
// consent + marketing-consent ledger events, an audit row and the email
// outbox jobs, all in one transaction.

const router: IRouter = Router();

const PENDING_DOCUMENT_TTL_MS = 15 * 60 * 1000;

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function reference(): string {
  return `SOC-${new Date().getUTCFullYear()}-${randomBytes(6).toString("hex").toUpperCase()}`;
}

function fingerprint(request: { ip?: string }, contact: string): string {
  return sha256(`${request.ip || "unknown"}|${contact.toLowerCase()}`);
}

type ExistingSocietyEnquiry = {
  enquiryId: string;
  reference: string;
  payloadHash: string;
  totalMembers: number;
  totalCarpetSqft: number | null;
  uploadTokenExpiresAt: Date;
};

async function findByIdempotencyKey(
  database: ReturnType<typeof requireDb>,
  idempotencyKey: string,
): Promise<ExistingSocietyEnquiry | null> {
  const [row] = await database
    .select({
      enquiryId: enquiries.id,
      reference: enquiries.reference,
      payloadHash: societyEnquiryDetails.payloadHash,
      totalMembers: societyEnquiryDetails.totalMembers,
      totalCarpetSqft: societyEnquiryDetails.totalCarpetSqft,
      uploadTokenExpiresAt: societyEnquiryDetails.uploadTokenExpiresAt,
    })
    .from(societyEnquiryDetails)
    .innerJoin(enquiries, eq(enquiries.id, societyEnquiryDetails.enquiryId))
    .where(eq(societyEnquiryDetails.idempotencyKey, idempotencyKey))
    .limit(1);
  return row ?? null;
}

function replayResponse(
  response: Response,
  existing: ExistingSocietyEnquiry,
  payloadHash: string,
) {
  if (existing.payloadHash !== payloadHash)
    return response.status(409).json({
      error:
        "This Idempotency-Key was already used with a different submission",
      code: "IDEMPOTENCY_KEY_CONFLICT",
    });
  // The upload token is returned exactly once, at creation. A replay
  // proves the original submission landed and returns its reference and
  // totals, but never the token again.
  return response.status(200).json({
    reference: existing.reference,
    replayed: true,
    uploadToken: null,
    uploadTokenExpiresAt: existing.uploadTokenExpiresAt.toISOString(),
    totalMembers: existing.totalMembers,
    totalCarpetSqft: existing.totalCarpetSqft,
    totals: {
      totalMembers: existing.totalMembers,
      totalCarpetSqft: existing.totalCarpetSqft,
    },
  });
}

async function rateLimitSocietySubmit(
  database: ReturnType<typeof requireDb>,
  request: { ip?: string },
) {
  // Same two buckets as the public enquiry route (per-IP + global),
  // reusing enforceAuthRateLimit — a society submission creates the
  // same email-outbox work, so it shares the same bound.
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

router.post("/society-enquiries", async (request, response, next) => {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    const contentType = String(request.headers["content-type"] ?? "").split(
      ";",
    )[0];
    if (contentType !== "application/json")
      return response
        .status(415)
        .json({ error: "Submit the society form as JSON" });
    const idempotencyKey = idempotencyKeySchema.parse(
      request.get("idempotency-key"),
    );
    const input: SocietyEnquiryInput = societyEnquirySchema.parse(request.body);
    const location = checkSocietyLocation(
      MAHARASHTRA_DISTRICTS,
      input.districtCode,
      input.talukaCode,
    );
    if (!location.ok)
      return response.status(400).json({
        error: "Validation failed",
        issues: [{ field: location.field, message: location.message }],
      });

    const database = requireDb();
    const payloadHash = societyEnquiryPayloadHash(input);

    // Replay/conflict check before rate limiting: a client retrying a
    // submission whose response was lost must get the original result,
    // not a 429 for its own retry. The key is client-generated and the
    // response carries no token and no personal data.
    const existing = await findByIdempotencyKey(database, idempotencyKey);
    if (existing) return replayResponse(response, existing, payloadHash);

    await rateLimitSocietySubmit(database, request);

    const totals = societyEnquiryTotals(input);
    const uploadToken = randomBytes(32).toString("base64url");
    const uploadTokenExpiresAt = new Date(
      Date.now() + SOCIETY_UPLOAD_TOKEN_TTL_MS,
    );
    const enquiryReference = reference();
    const requestFingerprint = fingerprint(request, input.email ?? input.phone);

    const created = await database.transaction(async (tx) => {
      // Serialise concurrent submissions carrying the same key; the
      // re-check under the lock (plus the unique index as backstop) is
      // what makes same-key races resolve to one enquiry.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`renova:society-enquiry:${idempotencyKey}`},0))`,
      );
      const [raced] = await tx
        .select({
          enquiryId: enquiries.id,
          reference: enquiries.reference,
          payloadHash: societyEnquiryDetails.payloadHash,
          totalMembers: societyEnquiryDetails.totalMembers,
          totalCarpetSqft: societyEnquiryDetails.totalCarpetSqft,
          uploadTokenExpiresAt: societyEnquiryDetails.uploadTokenExpiresAt,
        })
        .from(societyEnquiryDetails)
        .innerJoin(enquiries, eq(enquiries.id, societyEnquiryDetails.enquiryId))
        .where(eq(societyEnquiryDetails.idempotencyKey, idempotencyKey))
        .limit(1);
      if (raced) return { kind: "existing" as const, existing: raced };

      const [saved] = await tx
        .insert(enquiries)
        .values({
          reference: enquiryReference,
          name: input.contactName,
          organizationName: input.societyName,
          email: input.email,
          phone: input.phone,
          city: location.districtName.slice(0, 160),
          actorType: "Housing Society",
          experienceYears: null,
          message:
            input.remarks ??
            "Society feasibility enquiry submitted through the society form.",
          source: "FEASIBILITY_DETAILED",
          requestFingerprint,
        })
        .returning({ id: enquiries.id });

      await tx.insert(societyEnquiryDetails).values({
        enquiryId: saved.id,
        societyName: input.societyName,
        ctsNumber: input.ctsNumber,
        districtCode: input.districtCode,
        districtName: location.districtName,
        talukaCode: input.talukaCode,
        talukaName: location.talukaName,
        villageLocality: input.villageLocality,
        address: input.address,
        googleLocation: input.googleLocation,
        plotAreaSqm: input.plotAreaSqm,
        roadWidthKind: input.roadWidth?.kind ?? null,
        roadWidthMetres:
          input.roadWidth && input.roadWidth.kind !== "not_sure"
            ? input.roadWidth.metres
            : null,
        buildingAgeYears: input.buildingAgeYears,
        residentialMembers: input.residentialMembers,
        commercialMembers: input.commercialMembers,
        totalMembers: totals.totalMembers,
        residentialCarpetSqft: input.residentialCarpetSqft,
        commercialCarpetSqft: input.commercialCarpetSqft,
        totalCarpetSqft: totals.totalCarpetSqft,
        remarks: input.remarks,
        contactName: input.contactName,
        phone: input.phone,
        email: input.email,
        consent: input.consent,
        marketingConsent: input.marketingConsent,
        idempotencyKey,
        payloadHash,
        uploadTokenHash: sha256(uploadToken),
        uploadTokenExpiresAt,
      });

      await tx.insert(auditLogs).values({
        action: "SOCIETY_ENQUIRY_CREATED",
        entityType: "ENQUIRY",
        entityId: saved.id,
        metadata: JSON.stringify({
          reference: enquiryReference,
          districtCode: input.districtCode,
          marketingConsent: input.marketingConsent,
        }),
      });
      // Consent is a persistent record, not a checkbox: both ledger
      // events are written in the same transaction as the enquiry.
      await tx.insert(privacyConsentEvents).values([
        consentEventForEnquiry({
          id: saved.id,
          email: input.email,
          source: "SOCIETY_FEASIBILITY_FORM",
          reference: enquiryReference,
        }),
        marketingConsentEventForEnquiry({
          id: saved.id,
          email: input.email,
          reference: enquiryReference,
          marketingConsent: input.marketingConsent,
        }),
      ]);
      // Email outbox, same pattern as public enquiries. The admin
      // notification always queues; the acknowledgement only when the
      // society gave an email to acknowledge to.
      await tx
        .insert(enquiryEmailJobs)
        .values([
          ...(input.email
            ? [{ enquiryId: saved.id, kind: "ACKNOWLEDGEMENT" }]
            : []),
          { enquiryId: saved.id, kind: "ADMIN" },
        ]);
      return { kind: "created" as const, id: saved.id };
    });

    if (created.kind === "existing")
      return replayResponse(response, created.existing, payloadHash);

    // Saving is authoritative; delivery failure never rolls back the
    // enquiry. Durable jobs remain queued for the Admin processor.
    let jobs: Awaited<ReturnType<typeof processEnquiryEmailJobs>> = [];
    try {
      jobs = await processEnquiryEmailJobs(created.id);
    } catch {
      /* Durable jobs remain queued for the Admin processor. */
    }
    const state = (kind: string) =>
      jobs.find((job) => job.kind === kind)?.status ?? "QUEUED";
    return response.status(201).json({
      reference: enquiryReference,
      replayed: false,
      uploadToken,
      uploadTokenExpiresAt: uploadTokenExpiresAt.toISOString(),
      totalMembers: totals.totalMembers,
      totalCarpetSqft: totals.totalCarpetSqft,
      totals,
      email: {
        acknowledgement: input.email ? state("ACKNOWLEDGEMENT") : null,
        adminNotification: state("ADMIN"),
      },
    });
  } catch (error) {
    // The consent record is part of the contract: if the provisional
    // privacy/society tables are not migrated yet, the submission
    // cannot be accepted without one. The transaction rolled back, so
    // nothing is half-saved.
    if (isPrivacySchemaUnavailable(error))
      return response.status(503).json({
        error: "The society form is temporarily unavailable",
        code: "SOCIETY_FORM_TEMPORARILY_UNAVAILABLE",
      });
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Document upload (raw binary, one-time upload token)
// ---------------------------------------------------------------------------

function privateStorageConfigured(): boolean {
  return Boolean(
    process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN,
  );
}

type UploadTarget = {
  enquiryId: string;
  reference: string;
  detailsId: string;
};

type UploadTargetResult =
  | { ok: true; target: UploadTarget }
  | { ok: false; status: number; error: string };

async function loadUploadTarget(
  referenceValue: string,
  token: string | undefined,
): Promise<UploadTargetResult> {
  // One generic 404 for an unknown reference and for a wrong token:
  // the endpoint must not confirm which references exist.
  const notFound: UploadTargetResult = {
    ok: false,
    status: 404,
    error: "Enquiry not found",
  };
  if (!token || token.length < 20 || token.length > 256) return notFound;
  const database = requireDb();
  const [row] = await database
    .select({
      enquiryId: enquiries.id,
      reference: enquiries.reference,
      detailsId: societyEnquiryDetails.id,
      uploadTokenHash: societyEnquiryDetails.uploadTokenHash,
      uploadTokenExpiresAt: societyEnquiryDetails.uploadTokenExpiresAt,
    })
    .from(societyEnquiryDetails)
    .innerJoin(enquiries, eq(enquiries.id, societyEnquiryDetails.enquiryId))
    .where(eq(enquiries.reference, referenceValue))
    .limit(1);
  if (!row) return notFound;
  const presented = Buffer.from(sha256(token));
  const stored = Buffer.from(row.uploadTokenHash);
  if (presented.length !== stored.length || !timingSafeEqual(presented, stored))
    return notFound;
  if (row.uploadTokenExpiresAt.getTime() <= Date.now())
    return {
      ok: false,
      status: 410,
      error: "The document upload link for this enquiry has expired",
    };
  return {
    ok: true,
    target: {
      enquiryId: row.enquiryId,
      reference: row.reference,
      detailsId: row.detailsId,
    },
  };
}

async function documentCount(enquiryId: string): Promise<number> {
  const database = requireDb();
  const [existing] = await database
    .select({ value: count() })
    .from(societyEnquiryDocuments)
    .where(
      and(
        eq(societyEnquiryDocuments.enquiryId, enquiryId),
        or(
          eq(societyEnquiryDocuments.status, "AVAILABLE"),
          and(
            eq(societyEnquiryDocuments.status, "PENDING_UPLOAD"),
            gt(
              societyEnquiryDocuments.createdAt,
              new Date(Date.now() - PENDING_DOCUMENT_TTL_MS),
            ),
          ),
        ),
      ),
    );
  return existing?.value ?? 0;
}

function uploadFileName(request: Request): string {
  const raw = request.query.filename;
  return societyDocumentFileNameSchema.parse(
    typeof raw === "string" ? raw : undefined,
  );
}

function uploadContentType(request: Request): string {
  return String(request.headers["content-type"] ?? "")
    .split(";")[0]
    .trim();
}

// Pre-check before the body is buffered (mirrors the feasibility upload
// precheck): an ineligible caller must not be able to force 10 MB reads.
async function societyUploadPrecheck(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    if (!privateStorageConfigured())
      return response
        .status(503)
        .json({ error: "Secure document storage is not configured yet" });
    const declaredLength = request.headers["content-length"];
    if (declaredLength !== undefined) {
      if (!/^\d{1,10}$/.test(declaredLength))
        return response.status(400).json({ error: "Invalid content length" });
      if (Number(declaredLength) > SOCIETY_DOCUMENT_MAX_BYTES)
        return response.status(413).json({ error: "Document is too large" });
      if (Number(declaredLength) === 0)
        return response
          .status(400)
          .json({ error: "Document content is required" });
    }
    const contentType = uploadContentType(request);
    if (!SOCIETY_DOCUMENT_TYPES[contentType])
      return response
        .status(415)
        .json({ error: "Only PDF, JPG and PNG documents are supported" });
    const fileName = uploadFileName(request);
    if (!societyDocumentNameMatchesType(fileName, contentType))
      return response.status(400).json({
        error: "The file name does not match its document type",
      });
    const result = await loadUploadTarget(
      String(request.params.reference),
      request.get("x-upload-token"),
    );
    if (!result.ok)
      return response.status(result.status).json({ error: result.error });
    if (
      (await documentCount(result.target.enquiryId)) >=
      SOCIETY_DOCUMENT_MAX_COUNT
    )
      return response.status(409).json({
        error: `At most ${SOCIETY_DOCUMENT_MAX_COUNT} documents can be uploaded for one enquiry`,
        code: "DOCUMENT_LIMIT_REACHED",
      });
    return next();
  } catch (error) {
    return next(error);
  }
}

router.put(
  "/society-enquiries/:reference/documents",
  societyUploadPrecheck,
  documentUploadConcurrencyGuard,
  express.raw({
    type: Object.keys(SOCIETY_DOCUMENT_TYPES),
    limit: SOCIETY_DOCUMENT_MAX_BYTES,
  }),
  async (request, response, next) => {
    try {
      if (!privateStorageConfigured())
        return response
          .status(503)
          .json({ error: "Secure document storage is not configured yet" });
      const result = await loadUploadTarget(
        String(request.params.reference),
        request.get("x-upload-token"),
      );
      if (!result.ok)
        return response.status(result.status).json({ error: result.error });
      const { target } = result;
      const fileName = uploadFileName(request);
      const contentType = uploadContentType(request);
      if (!SOCIETY_DOCUMENT_TYPES[contentType])
        return response
          .status(415)
          .json({ error: "Only PDF, JPG and PNG documents are supported" });
      if (!societyDocumentNameMatchesType(fileName, contentType))
        return response.status(400).json({
          error: "The file name does not match its document type",
        });
      if (!Buffer.isBuffer(request.body) || request.body.length === 0)
        return response
          .status(400)
          .json({ error: "Document content is required" });
      if (request.body.length > SOCIETY_DOCUMENT_MAX_BYTES)
        return response.status(413).json({ error: "Document is too large" });
      if (!documentContentMatchesType(request.body, contentType))
        return response
          .status(400)
          .json({ error: "Document content does not match its file type" });

      const database = requireDb();
      // Upload quota after content validation (an invalid upload does
      // not consume it), before any Blob write: per-enquiry bucket plus
      // a 10x per-IP bucket, same shape as the other limiters.
      await enforceAuthRateLimit(
        database,
        "SOCIETY_ENQUIRY_DOCUMENT",
        authRateLimitSubject("society-enquiry", target.enquiryId),
        AUTH_RATE_LIMIT_POLICIES.SOCIETY_ENQUIRY_DOCUMENT,
      );
      await enforceAuthRateLimit(
        database,
        "SOCIETY_ENQUIRY_DOCUMENT",
        authRateLimitSubject(request.ip || "unknown", "*"),
        {
          ...AUTH_RATE_LIMIT_POLICIES.SOCIETY_ENQUIRY_DOCUMENT,
          limit: AUTH_RATE_LIMIT_POLICIES.SOCIETY_ENQUIRY_DOCUMENT.limit * 10,
        },
      );

      const safeName = fileName.replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-180);
      const storageKey = `society-enquiries/${target.enquiryId}/${randomBytes(12).toString("hex")}-${safeName}`;
      const checksumSha256 = createHash("sha256")
        .update(request.body)
        .digest("hex");

      // Reserve the slot first (row-locked transaction, mirroring
      // feasibility documents), then put the private Blob, then
      // finalise. The 5-document cap is therefore race-safe, and a
      // refused upload writes no Blob object and no row.
      const reserved = await database.transaction(async (tx) => {
        const [locked] = await tx
          .select({ id: societyEnquiryDetails.id })
          .from(societyEnquiryDetails)
          .where(eq(societyEnquiryDetails.id, target.detailsId))
          .for("update");
        if (!locked) return null;
        await tx
          .delete(societyEnquiryDocuments)
          .where(
            and(
              eq(societyEnquiryDocuments.enquiryId, target.enquiryId),
              eq(societyEnquiryDocuments.status, "PENDING_UPLOAD"),
              lt(
                societyEnquiryDocuments.createdAt,
                new Date(Date.now() - PENDING_DOCUMENT_TTL_MS),
              ),
            ),
          );
        const [existing] = await tx
          .select({ value: count() })
          .from(societyEnquiryDocuments)
          .where(
            and(
              eq(societyEnquiryDocuments.enquiryId, target.enquiryId),
              inArray(societyEnquiryDocuments.status, [
                "AVAILABLE",
                "PENDING_UPLOAD",
              ]),
            ),
          );
        if ((existing?.value ?? 0) >= SOCIETY_DOCUMENT_MAX_COUNT)
          return "limit" as const;
        const [row] = await tx
          .insert(societyEnquiryDocuments)
          .values({
            enquiryId: target.enquiryId,
            fileName,
            contentType,
            sizeBytes: request.body.length,
            storageProvider: "VERCEL_BLOB_PRIVATE",
            storageKey,
            checksumSha256,
            status: "PENDING_UPLOAD",
          })
          .returning({ id: societyEnquiryDocuments.id });
        return row.id;
      });
      if (reserved === null)
        return response.status(404).json({ error: "Enquiry not found" });
      if (reserved === "limit")
        return response.status(409).json({
          error: `At most ${SOCIETY_DOCUMENT_MAX_COUNT} documents can be uploaded for one enquiry`,
          code: "DOCUMENT_LIMIT_REACHED",
        });

      const discard = async () => {
        await database
          .delete(societyEnquiryDocuments)
          .where(
            and(
              eq(societyEnquiryDocuments.id, reserved),
              eq(societyEnquiryDocuments.status, "PENDING_UPLOAD"),
            ),
          );
      };
      try {
        await put(storageKey, request.body, {
          access: "private",
          contentType,
          addRandomSuffix: false,
        });
      } catch (error) {
        await discard();
        throw error;
      }
      try {
        const [updated] = await database
          .update(societyEnquiryDocuments)
          .set({ status: "AVAILABLE", updatedAt: new Date() })
          .where(
            and(
              eq(societyEnquiryDocuments.id, reserved),
              eq(societyEnquiryDocuments.status, "PENDING_UPLOAD"),
            ),
          )
          .returning({ id: societyEnquiryDocuments.id });
        if (!updated)
          throw Object.assign(
            new Error(
              "Document reservation was lost before the upload finished",
            ),
            { status: 500 },
          );
      } catch (error) {
        await discard();
        await del(storageKey).catch(() => undefined);
        throw error;
      }

      await writeAuditLogBestEffort(database, {
        action: "SOCIETY_ENQUIRY_DOCUMENT_ADDED",
        entityType: "ENQUIRY",
        entityId: target.enquiryId,
        metadata: { reference: target.reference, documentId: reserved },
      });
      // No URL and no storage key leave the server: the document is
      // reachable only through the ADMIN download route.
      return response.status(201).json({
        document: {
          id: reserved,
          fileName,
          contentType,
          sizeBytes: request.body.length,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

// ---------------------------------------------------------------------------
// Admin read + download
// ---------------------------------------------------------------------------

router.get(
  "/admin/society-enquiries/:reference",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      const database = requireDb();
      const [row] = await database
        .select({ enquiry: enquiries, details: societyEnquiryDetails })
        .from(societyEnquiryDetails)
        .innerJoin(enquiries, eq(enquiries.id, societyEnquiryDetails.enquiryId))
        .where(eq(enquiries.reference, String(request.params.reference)))
        .limit(1);
      if (!row)
        return response.status(404).json({ error: "Enquiry not found" });
      const documents = await database
        .select({
          id: societyEnquiryDocuments.id,
          fileName: societyEnquiryDocuments.fileName,
          contentType: societyEnquiryDocuments.contentType,
          sizeBytes: societyEnquiryDocuments.sizeBytes,
          checksumSha256: societyEnquiryDocuments.checksumSha256,
          createdAt: societyEnquiryDocuments.createdAt,
        })
        .from(societyEnquiryDocuments)
        .where(
          and(
            eq(societyEnquiryDocuments.enquiryId, row.enquiry.id),
            eq(societyEnquiryDocuments.status, "AVAILABLE"),
          ),
        )
        .orderBy(asc(societyEnquiryDocuments.createdAt));
      await writeAuditLogBestEffort(database, {
        actorUserId: request.auth!.userId,
        action: "ADMIN_SOCIETY_ENQUIRY_READ",
        entityType: "ENQUIRY",
        entityId: row.enquiry.id,
        metadata: { reference: row.enquiry.reference },
      });
      const {
        idempotencyKey: _idempotencyKey,
        payloadHash: _payloadHash,
        uploadTokenHash: _uploadTokenHash,
        ...details
      } = row.details;
      const { requestFingerprint: _fingerprint, ...enquiry } = row.enquiry;
      return response.json({ enquiry, details, documents });
    } catch (error) {
      return next(error);
    }
  },
);

async function adminDocumentDownload(
  request: Request,
  response: Response,
  next: NextFunction,
) {
  try {
    const documentId = z.string().uuid().safeParse(request.params.documentId);
    if (!documentId.success)
      return response.status(404).json({ error: "Document not found" });
    const database = requireDb();
    const [document] = await database
      .select({
        id: societyEnquiryDocuments.id,
        enquiryId: societyEnquiryDocuments.enquiryId,
        fileName: societyEnquiryDocuments.fileName,
        contentType: societyEnquiryDocuments.contentType,
        storageKey: societyEnquiryDocuments.storageKey,
        reference: enquiries.reference,
      })
      .from(societyEnquiryDocuments)
      .innerJoin(enquiries, eq(enquiries.id, societyEnquiryDocuments.enquiryId))
      .where(
        and(
          eq(societyEnquiryDocuments.id, documentId.data),
          eq(enquiries.reference, String(request.params.reference)),
          eq(societyEnquiryDocuments.status, "AVAILABLE"),
        ),
      )
      .limit(1);
    if (!document)
      return response.status(404).json({ error: "Document not found" });
    const blob = await get(document.storageKey, { access: "private" });
    if (!blob || blob.statusCode !== 200)
      return response.status(404).json({ error: "Document not found" });
    await writeAuditLogBestEffort(database, {
      actorUserId: request.auth!.userId,
      action: "SOCIETY_ENQUIRY_DOCUMENT_DOWNLOADED",
      entityType: "ENQUIRY",
      entityId: document.enquiryId,
      metadata: { reference: document.reference, documentId: document.id },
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
}

router.get(
  "/admin/society-enquiries/:reference/documents/:documentId/download",
  requireAuth(),
  requireRole("ADMIN"),
  adminDocumentDownload,
);
router.get(
  "/admin/society-enquiries/:reference/documents/:documentId",
  requireAuth(),
  requireRole("ADMIN"),
  adminDocumentDownload,
);

export default router;
