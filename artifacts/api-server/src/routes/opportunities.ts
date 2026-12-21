import { Router, type IRouter } from "express";
import { z } from "@workspace/api-zod";
import { and, count, desc, eq, ilike, inArray, or, ne } from "drizzle-orm";
import { getDb, requireAuth, requireRole } from "../lib/session";
import {
  AUTH_RATE_LIMIT_POLICIES,
  authRateLimitSubject,
  enforceAuthRateLimit,
  tooManyRequestsError,
} from "../lib/auth-rate-limit";
import {
  auditLogs,
  opportunityInterests,
  opportunities,
  organizations,
  societies,
} from "@workspace/db";
import { societyMarketplaceProfile } from "../lib/profile-policy";
import {
  INTEREST_REVIEW_STATUSES,
  isDuplicateInterestError,
} from "../lib/interest-policy";
import {
  MAX_OPEN_OPPORTUNITIES_PER_SOCIETY,
  assertOpportunityClosable,
  assertOpportunityEditable,
  assertOpportunityPublishable,
  assertOpportunitySubmittable,
  interestStateForReview,
} from "../lib/opportunity-policy";
import {
  parseListPagination,
  paginationLimit,
  paginationOffset,
  LIST_PAGE_LIMIT_MAX,
} from "../lib/pagination";
import { parseEmptyBody } from "../lib/validation";

const router: IRouter = Router();
const opportunityInput = z.object({
  title: z.string().trim().min(3).max(220),
  location: z.string().trim().min(2).max(180),
  description: z.string().trim().min(20).max(5000),
  memberCount: z.number().int().positive().max(100000).optional(),
  buildingAge: z.number().int().nonnegative().max(200).optional(),
  siteArea: z.string().trim().max(80).optional(),
  publish: z.boolean().default(false),
}).strict();
// The editor sends one payload shape for create and update, including
// `publish` on PATCH (publishing itself is the separate submit
// endpoint). Accept and ignore it here — validated as a boolean —
// rather than 400ing the real client; truly unknown fields reject.
const opportunityUpdateInput = opportunityInput
  .partial()
  .refine(
    (value) =>
      Object.keys(value).some((key) => key !== "publish"),
    "Provide at least one update",
  );
const discoveryQuery = z
  .object({
    q: z.string().trim().max(160).optional(),
    location: z.string().trim().max(180).optional(),
    limit: paginationLimit(LIST_PAGE_LIMIT_MAX),
    offset: paginationOffset,
  })
  .strict();
const interestInput = z
  .object({
    message: z.string().trim().max(2000).optional(),
  })
  .strict();
const reviewInput = z
  .object({ status: z.enum(INTEREST_REVIEW_STATUSES) })
  .strict();

const publicOpportunityFields = {
  id: opportunities.id,
  title: opportunities.title,
  location: opportunities.location,
  description: opportunities.description,
  memberCount: opportunities.memberCount,
  buildingAge: opportunities.buildingAge,
  siteArea: opportunities.siteArea,
  status: opportunities.status,
  publishedAt: opportunities.publishedAt,
};

// Prompt H, Task 5: escape the LIKE wildcards % and _ so a search term
// matches literally. Same pattern as routes/enquiries.ts (admin search).
// Without this, q=% would match every opportunity and q=100_ would match
// "100%" — a caller could enumerate the whole directory with one request.
function escapeIlike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

router.get(
  "/opportunities",
  requireAuth(),
  requireRole("DEVELOPER", "PMC"),
  async (request, response, next) => {
    try {
      const input = discoveryQuery.parse(request.query);
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate — no list endpoint
      // returns an unbounded payload.
      const pagination = parseListPagination({
        limit: input.limit,
        offset: input.offset,
      });
      const database = getDb();
      const filters = [eq(opportunities.status, "PUBLISHED")];
      if (input.q)
        filters.push(
          or(
            ilike(opportunities.title, `%${escapeIlike(input.q)}%`),
            ilike(opportunities.description, `%${escapeIlike(input.q)}%`),
            ilike(opportunities.location, `%${escapeIlike(input.q)}%`),
          )!,
        );
      if (input.location)
        filters.push(
          ilike(opportunities.location, `%${escapeIlike(input.location)}%`),
        );
      const rows = await database
        .select(publicOpportunityFields)
        .from(opportunities)
        .where(and(...filters))
        .orderBy(desc(opportunities.publishedAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      const ids = rows.map((row) => row.id);
      const existing =
        ids.length && request.auth!.organizationId
          ? await database
              .select({
                opportunityId: opportunityInterests.opportunityId,
                status: opportunityInterests.status,
                reviewStatus: opportunityInterests.reviewStatus,
              })
              .from(opportunityInterests)
              .where(
                and(
                  eq(
                    opportunityInterests.organizationId,
                    request.auth!.organizationId,
                  ),
                  inArray(opportunityInterests.opportunityId, ids),
                ),
              )
          : [];
      const statusByOpportunity = new Map(
        existing.map((item) => [
          item.opportunityId,
          item.status === "CANCELLED" ? "WITHDRAWN" : item.reviewStatus,
        ]),
      );
      return response.json({
        opportunities: rows.map((row) => ({
          ...row,
          interestStatus: statusByOpportunity.get(row.id) ?? null,
        })),
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

// Prompt J Run 4 (N3) — the opportunity-creation quota, mirroring
// rateLimitFeasibilityCreate. Two buckets, same shape as the auth
// actions: a per-IP bucket at 10x and a per-organization bucket at the
// policy limit. Runs before the transaction, so a limited request creates
// nothing.
async function rateLimitOpportunityCreate(
  database: ReturnType<typeof getDb>,
  request: { ip?: string },
  organizationId: string,
) {
  await enforceAuthRateLimit(
    database,
    "OPPORTUNITY_CREATE",
    authRateLimitSubject(request.ip || "unknown", "*"),
    {
      ...AUTH_RATE_LIMIT_POLICIES.OPPORTUNITY_CREATE,
      limit: AUTH_RATE_LIMIT_POLICIES.OPPORTUNITY_CREATE.limit * 10,
    },
  );
  await enforceAuthRateLimit(
    database,
    "OPPORTUNITY_CREATE",
    authRateLimitSubject("organization", organizationId),
    AUTH_RATE_LIMIT_POLICIES.OPPORTUNITY_CREATE,
  );
}

router.post(
  "/opportunities",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const input = opportunityInput.parse(request.body);
      const database = getDb();
      const [society] = await database
        .select({ id: societies.id })
        .from(societies)
        .where(eq(societies.organizationId, request.auth!.organizationId!))
        .limit(1);
      if (!society)
        return response.status(404).json({
          error: "Create a society profile before posting an opportunity",
        });
      // Prompt J Run 4 (N3) — the creation route had no quota and
      // publish:true went straight to the public directory. The rate
      // (5/day per society, 50/day per IP) runs before the transaction,
      // so a limited request creates nothing; the open cap runs inside
      // it (below), mirroring feasibility's C4 treatment.
      await rateLimitOpportunityCreate(
        database,
        request,
        request.auth!.organizationId!,
      );
      const [opportunity] = await database.transaction(async (tx) => {
        // Prompt J Run 4 (N3) — the open-opportunity cap. Lock the
        // society row FOR UPDATE so two concurrent creates for the same
        // society serialize — the count below cannot be read by both at
        // once (the same TOCTOU shape as feasibility's C1) — then count
        // OPEN opportunities (every status except CLOSED) inside the
        // same transaction and refuse at the cap. Different societies
        // lock different rows, so they still create in parallel.
        const [lockedSociety] = await tx
          .select()
          .from(societies)
          .where(eq(societies.id, society.id))
          .for("update");
        if (!lockedSociety)
          throw Object.assign(
            new Error("Create a society profile before posting an opportunity"),
            { status: 404 },
          );
        const [open] = await tx
          .select({ value: count() })
          .from(opportunities)
          .where(
            and(
              eq(opportunities.societyId, society.id),
              ne(opportunities.status, "CLOSED"),
            ),
          );
        if ((open?.value ?? 0) >= MAX_OPEN_OPPORTUNITIES_PER_SOCIETY)
          throw tooManyRequestsError();
        const [created] = await tx
          .insert(opportunities)
          .values({
            societyId: society.id,
            title: input.title,
            location: input.location,
            description: input.description,
            memberCount: input.memberCount ?? null,
            buildingAge: input.buildingAge ?? null,
            siteArea: input.siteArea ?? null,
            // Prompt J Run 4 (N3) — publish:true no longer goes
            // straight to the public directory. It submits the
            // opportunity for review (UNDER_REVIEW): an Admin publishes
            // it (POST /admin/opportunities/:id/publish) after review.
            // publishedAt stays null until then, so the public
            // directory (which lists PUBLISHED only) never sees it.
            status: input.publish ? "UNDER_REVIEW" : "DRAFT",
            publishedAt: null,
          })
          .returning();
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: input.publish
            ? "OPPORTUNITY_CREATED_AND_SUBMITTED_FOR_REVIEW"
            : "OPPORTUNITY_CREATED",
          entityType: "OPPORTUNITY",
          entityId: created.id,
        });
        return [created];
      });
      return response.status(201).json({ opportunity });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/societies/me/opportunities",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate.
      const pagination = parseListPagination(request.query);
      const rows = await getDb()
        .select(publicOpportunityFields)
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(eq(societies.organizationId, request.auth!.organizationId!))
        .orderBy(desc(opportunities.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        opportunities: rows,
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/societies/me/opportunities/:id",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const id = z.string().uuid().parse(request.params.id);
      const [owned] = await getDb()
        .select({ opportunity: opportunities })
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(
          and(
            eq(opportunities.id, id),
            eq(societies.organizationId, request.auth!.organizationId!),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Opportunity not found" });
      return response.json(owned);
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/societies/me/opportunities/:id",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const opportunityId = z.string().uuid().parse(request.params.id);
      const input = opportunityUpdateInput.parse(request.body);
      const database = getDb();
      const [owned] = await database
        .select({ id: opportunities.id, status: opportunities.status })
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(
          and(
            eq(opportunities.id, opportunityId),
            eq(societies.organizationId, request.auth!.organizationId!),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Opportunity not found" });
      assertOpportunityEditable(owned.status);
      const [opportunity] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunities)
          .set({ ...input, updatedAt: new Date() })
          .where(
            and(
              eq(opportunities.id, owned.id),
              eq(opportunities.status, owned.status),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(
            new Error("Opportunity status changed. Reload before continuing."),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_UPDATED",
          entityType: "OPPORTUNITY",
          entityId: owned.id,
          metadata: JSON.stringify({ fields: Object.keys(input) }),
        });
        return [updated];
      });
      return response.json({ opportunity });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/societies/me/opportunities/:id/publish",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const opportunityId = z.string().uuid().parse(request.params.id);
      const database = getDb();
      const [owned] = await database
        .select({ id: opportunities.id, status: opportunities.status })
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(
          and(
            eq(opportunities.id, opportunityId),
            eq(societies.organizationId, request.auth!.organizationId!),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Opportunity not found" });
      // Prompt J Run 4 (N3) — this endpoint no longer publishes. It
      // SUBMITS the draft for review (DRAFT -> UNDER_REVIEW); an Admin
      // publishes it after review (POST /admin/opportunities/:id/publish
      // below). The path stays /publish so existing callers keep working
      // — but the response now carries status UNDER_REVIEW, and the
      // public directory (PUBLISHED only) does not list it until the
      // Admin publishes.
      assertOpportunitySubmittable(owned.status);
      const now = new Date();
      const [opportunity] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunities)
          .set({ status: "UNDER_REVIEW", updatedAt: now })
          .where(
            and(
              eq(opportunities.id, owned.id),
              eq(opportunities.status, owned.status),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(
            new Error("Opportunity status changed. Reload before continuing."),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_SUBMITTED_FOR_REVIEW",
          entityType: "OPPORTUNITY",
          entityId: owned.id,
        });
        return [updated];
      });
      return response.json({ opportunity });
    } catch (error) {
      return next(error);
    }
  },
);

// Prompt J Run 4 (N3) — the publish gate: only an Admin moves an
// opportunity from UNDER_REVIEW to PUBLISHED, after review. The society
// cannot publish its own brief into the public directory any more —
// neither with publish:true on create nor with the society publish
// endpoint (both now submit for review instead).
router.post(
  "/admin/opportunities/:id/publish",
  requireAuth(),
  requireRole("ADMIN"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const opportunityId = z.string().uuid().parse(request.params.id);
      const database = getDb();
      const [row] = await database
        .select({ id: opportunities.id, status: opportunities.status })
        .from(opportunities)
        .where(eq(opportunities.id, opportunityId))
        .limit(1);
      if (!row)
        return response.status(404).json({ error: "Opportunity not found" });
      assertOpportunityPublishable(row.status);
      const now = new Date();
      const [opportunity] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunities)
          .set({ status: "PUBLISHED", publishedAt: now, updatedAt: now })
          .where(
            and(
              eq(opportunities.id, row.id),
              eq(opportunities.status, row.status),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(
            new Error("Opportunity status changed. Reload before continuing."),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_PUBLISHED",
          entityType: "OPPORTUNITY",
          entityId: row.id,
        });
        return [updated];
      });
      return response.json({ opportunity });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/societies/me/opportunities/:id/close",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      parseEmptyBody(request.body);
      const opportunityId = z.string().uuid().parse(request.params.id);
      const database = getDb();
      const [owned] = await database
        .select({ id: opportunities.id, status: opportunities.status })
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(
          and(
            eq(opportunities.id, opportunityId),
            eq(societies.organizationId, request.auth!.organizationId!),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Opportunity not found" });
      assertOpportunityClosable(owned.status);
      const [opportunity] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunities)
          .set({ status: "CLOSED", updatedAt: new Date() })
          .where(
            and(
              eq(opportunities.id, owned.id),
              eq(opportunities.status, owned.status),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(
            new Error("Opportunity status changed. Reload before continuing."),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_CLOSED",
          entityType: "OPPORTUNITY",
          entityId: owned.id,
        });
        return [updated];
      });
      return response.json({ opportunity });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/opportunities/:id",
  requireAuth(),
  requireRole("DEVELOPER", "PMC"),
  async (request, response, next) => {
    try {
      const opportunityId = z.string().uuid().parse(request.params.id);
      const database = getDb();
      const [row] = await database
        .select({
          ...publicOpportunityFields,
          organizationName: organizations.name,
          societyLocation: organizations.location,
          city: societies.city,
          numberBuildings: societies.numberBuildings,
          numberWings: societies.numberWings,
          unitCount: societies.unitCount,
          propertyType: societies.propertyType,
          landArea: societies.landArea,
          redevelopmentStatus: societies.redevelopmentStatus,
          societyDescription: societies.description,
          marketplaceVisible: societies.marketplaceVisible,
        })
        .from(opportunities)
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .innerJoin(
          organizations,
          eq(organizations.id, societies.organizationId),
        )
        .where(
          and(
            eq(opportunities.id, opportunityId),
            eq(opportunities.status, "PUBLISHED"),
          ),
        )
        .limit(1);
      if (!row)
        return response.status(404).json({ error: "Opportunity not found" });
      const society = societyMarketplaceProfile({
        organizationName: row.organizationName,
        location: row.societyLocation,
        city: row.city,
        numberBuildings: row.numberBuildings,
        numberWings: row.numberWings,
        unitCount: row.unitCount,
        propertyType: row.propertyType,
        landArea: row.landArea,
        redevelopmentStatus: row.redevelopmentStatus,
        description: row.societyDescription,
        marketplaceVisible: row.marketplaceVisible,
      });
      const [interest] = request.auth!.organizationId
        ? await database
            .select({
              status: opportunityInterests.status,
              reviewStatus: opportunityInterests.reviewStatus,
            })
            .from(opportunityInterests)
            .where(
              and(
                eq(opportunityInterests.opportunityId, row.id),
                eq(
                  opportunityInterests.organizationId,
                  request.auth!.organizationId,
                ),
              ),
            )
            .limit(1)
        : [];
      const {
        organizationName: _organizationName,
        societyLocation: _societyLocation,
        city: _city,
        numberBuildings: _numberBuildings,
        numberWings: _numberWings,
        unitCount: _unitCount,
        propertyType: _propertyType,
        landArea: _landArea,
        redevelopmentStatus: _redevelopmentStatus,
        societyDescription: _societyDescription,
        marketplaceVisible: _marketplaceVisible,
        ...opportunity
      } = row;
      return response.json({
        opportunity: {
          ...opportunity,
          society,
          interestStatus: interest
            ? interest.status === "CANCELLED"
              ? "WITHDRAWN"
              : interest.reviewStatus
            : null,
        },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.post(
  "/opportunities/:id/interests",
  requireAuth(),
  requireRole("DEVELOPER", "PMC"),
  async (request, response, next) => {
    try {
      const opportunityId = z.string().uuid().parse(request.params.id);
      const input = interestInput.parse(request.body ?? {});
      const database = getDb();
      const [opportunity] = await database
        .select({ id: opportunities.id })
        .from(opportunities)
        .where(
          and(
            eq(opportunities.id, opportunityId),
            eq(opportunities.status, "PUBLISHED"),
          ),
        )
        .limit(1);
      if (!opportunity)
        return response.status(404).json({ error: "Opportunity not found" });
      if (!request.auth!.organizationId)
        return response
          .status(409)
          .json({ error: "Your account is not connected to an organization" });
      const [interest] = await database.transaction(async (tx) => {
        const [current] = await tx
          .select({ status: opportunities.status })
          .from(opportunities)
          .where(eq(opportunities.id, opportunity.id))
          .for("update");
        if (!current || current.status !== "PUBLISHED")
          throw Object.assign(new Error("Opportunity is no longer available"), {
            status: 409,
          });
        const [created] = await tx
          .insert(opportunityInterests)
          .values({
            opportunityId: opportunity.id,
            organizationId: request.auth!.organizationId!,
            submittedByUserId: request.auth!.userId,
            message: input.message ?? null,
            status: "PENDING",
            reviewStatus: "RECEIVED",
          })
          .onConflictDoNothing({
            target: [
              opportunityInterests.opportunityId,
              opportunityInterests.organizationId,
            ],
          })
          .returning();
        // Audit 20 Dec 2026 (workstream C) — a withdrawn interest was
        // a dead end: the unique (opportunity, organization) row kept
        // answering 409 forever, so an organization that withdrew
        // could never express interest again while the opportunity
        // stayed published. Re-expressing reactivates that same row
        // (fresh message, back to PENDING/RECEIVED for society
        // review). The status=CANCELLED condition makes the update
        // atomic: an interest the society has declined, or one still
        // live, is not reactivated and still answers 409 below.
        const [interest] = created
          ? [created]
          : await tx
              .update(opportunityInterests)
              .set({
                submittedByUserId: request.auth!.userId,
                message: input.message ?? null,
                status: "PENDING",
                reviewStatus: "RECEIVED",
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(opportunityInterests.opportunityId, opportunity.id),
                  eq(
                    opportunityInterests.organizationId,
                    request.auth!.organizationId!,
                  ),
                  eq(opportunityInterests.status, "CANCELLED"),
                ),
              )
              .returning();
        if (!interest)
          throw Object.assign(
            new Error("Your organization has already expressed interest"),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_INTEREST_SUBMITTED",
          entityType: "OPPORTUNITY_INTEREST",
          entityId: interest.id,
          metadata: JSON.stringify({
            opportunityId: opportunity.id,
            reexpressedAfterWithdrawal: !created,
          }),
        });
        return [interest];
      });
      return response.status(201).json({ interest });
    } catch (error) {
      if (isDuplicateInterestError(error))
        return response
          .status(409)
          .json({ error: "Your organization has already expressed interest" });
      return next(error);
    }
  },
);

router.get(
  "/organizations/me/interests",
  requireAuth(),
  requireRole("DEVELOPER", "PMC"),
  async (request, response, next) => {
    try {
      if (!request.auth!.organizationId)
        return response
          .status(409)
          .json({ error: "Your account is not connected to an organization" });
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate.
      const pagination = parseListPagination(request.query);
      const rows = await getDb()
        .select({
          id: opportunityInterests.id,
          opportunityId: opportunities.id,
          opportunityTitle: opportunities.title,
          location: opportunities.location,
          message: opportunityInterests.message,
          status: opportunityInterests.status,
          reviewStatus: opportunityInterests.reviewStatus,
          createdAt: opportunityInterests.createdAt,
          updatedAt: opportunityInterests.updatedAt,
        })
        .from(opportunityInterests)
        .innerJoin(
          opportunities,
          eq(opportunities.id, opportunityInterests.opportunityId),
        )
        .where(
          eq(opportunityInterests.organizationId, request.auth!.organizationId),
        )
        .orderBy(desc(opportunityInterests.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        interests: rows,
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.delete(
  "/organizations/me/interests/:id",
  requireAuth(),
  requireRole("DEVELOPER", "PMC"),
  async (request, response, next) => {
    try {
      const interestId = z.string().uuid().parse(request.params.id);
      if (!request.auth!.organizationId)
        return response
          .status(409)
          .json({ error: "Your account is not connected to an organization" });
      const database = getDb();
      const [owned] = await database
        .select({
          id: opportunityInterests.id,
          status: opportunityInterests.status,
        })
        .from(opportunityInterests)
        .where(
          and(
            eq(opportunityInterests.id, interestId),
            eq(
              opportunityInterests.organizationId,
              request.auth!.organizationId,
            ),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Interest not found" });
      if (owned.status === "CANCELLED")
        return response
          .status(409)
          .json({ error: "Interest is already withdrawn" });
      const [interest] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunityInterests)
          .set({ status: "CANCELLED", updatedAt: new Date() })
          .where(
            and(
              eq(opportunityInterests.id, owned.id),
              ne(opportunityInterests.status, "CANCELLED"),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(new Error("Interest is already withdrawn"), {
            status: 409,
          });
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_INTEREST_WITHDRAWN",
          entityType: "OPPORTUNITY_INTEREST",
          entityId: owned.id,
        });
        return [updated];
      });
      return response.json({ interest });
    } catch (error) {
      return next(error);
    }
  },
);

router.get(
  "/societies/me/interests",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      if (!request.auth!.organizationId)
        return response
          .status(409)
          .json({ error: "Your account is not connected to an organization" });
      // Prompt J Run 2 follow-up, Task 9 (B8): paginate.
      const pagination = parseListPagination(request.query);
      const rows = await getDb()
        .select({
          id: opportunityInterests.id,
          status: opportunityInterests.status,
          reviewStatus: opportunityInterests.reviewStatus,
          message: opportunityInterests.message,
          createdAt: opportunityInterests.createdAt,
          updatedAt: opportunityInterests.updatedAt,
          opportunityId: opportunities.id,
          opportunityTitle: opportunities.title,
          organizationId: organizations.id,
          organizationName: organizations.name,
          role: organizations.kind,
          organizationLocation: organizations.location,
        })
        .from(opportunityInterests)
        .innerJoin(
          opportunities,
          eq(opportunities.id, opportunityInterests.opportunityId),
        )
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .innerJoin(
          organizations,
          eq(organizations.id, opportunityInterests.organizationId),
        )
        .where(eq(societies.organizationId, request.auth!.organizationId))
        .orderBy(desc(opportunityInterests.createdAt))
        .limit(pagination.limit)
        .offset(pagination.offset);
      return response.json({
        interests: rows,
        pagination: { ...pagination, returned: rows.length },
      });
    } catch (error) {
      return next(error);
    }
  },
);

router.patch(
  "/societies/me/interests/:id",
  requireAuth(),
  requireRole("SOCIETY"),
  async (request, response, next) => {
    try {
      const interestId = z.string().uuid().parse(request.params.id);
      const input = reviewInput.parse(request.body);
      const database = getDb();
      const [owned] = await database
        .select({
          id: opportunityInterests.id,
          status: opportunityInterests.status,
        })
        .from(opportunityInterests)
        .innerJoin(
          opportunities,
          eq(opportunities.id, opportunityInterests.opportunityId),
        )
        .innerJoin(societies, eq(societies.id, opportunities.societyId))
        .where(
          and(
            eq(opportunityInterests.id, interestId),
            eq(societies.organizationId, request.auth!.organizationId!),
          ),
        )
        .limit(1);
      if (!owned)
        return response.status(404).json({ error: "Interest not found" });
      if (owned.status === "CANCELLED")
        return response
          .status(409)
          .json({ error: "A withdrawn interest cannot be reviewed" });
      const [interest] = await database.transaction(async (tx) => {
        const [updated] = await tx
          .update(opportunityInterests)
          .set({
            reviewStatus: input.status,
            status: interestStateForReview(input.status),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(opportunityInterests.id, owned.id),
              ne(opportunityInterests.status, "CANCELLED"),
            ),
          )
          .returning();
        if (!updated)
          throw Object.assign(
            new Error("A withdrawn interest cannot be reviewed"),
            { status: 409 },
          );
        await tx.insert(auditLogs).values({
          actorUserId: request.auth!.userId,
          action: "OPPORTUNITY_INTEREST_REVIEWED",
          entityType: "OPPORTUNITY_INTEREST",
          entityId: owned.id,
          metadata: JSON.stringify({ reviewStatus: input.status }),
        });
        return [updated];
      });
      return response.json({ interest });
    } catch (error) {
      return next(error);
    }
  },
);

export default router;
