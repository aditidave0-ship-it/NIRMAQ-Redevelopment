// Export your models here. Add one export per file
// export * from "./posts";
//
// Each model/table should ideally be split into different files.
// Each model/table should define a Drizzle table, insert schema, and types:
//
//   import { pgTable, text, serial } from "drizzle-orm/pg-core";
//   import { createInsertSchema } from "drizzle-zod";
//   import { z } from "zod/v4";
//
//   export const postsTable = pgTable("posts", {
//     id: serial("id").primaryKey(),
//     title: text("title").notNull(),
//   });
//
//   export const insertPostSchema = createInsertSchema(postsTable).omit({ id: true });
//   export type InsertPost = z.infer<typeof insertPostSchema>;
//   export type Post = typeof postsTable.$inferSelect;

import { relations, sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";

export const accountRole = pgEnum("account_role", [
  "SOCIETY",
  "DEVELOPER",
  "PMC",
  "PROFESSIONAL",
  "ADMIN",
]);
export const organizationKind = pgEnum("organization_kind", [
  "SOCIETY",
  "DEVELOPER",
  "PMC",
  "PROFESSIONAL",
]);
export const opportunityStatus = pgEnum("opportunity_status", [
  "DRAFT",
  "PUBLISHED",
  "UNDER_REVIEW",
  "CLOSED",
]);
export const interestStatus = pgEnum("interest_status", [
  "PENDING",
  "ACCEPTED",
  "DECLINED",
  "CANCELLED",
]);
export const authTokenPurpose = pgEnum("auth_token_purpose", [
  "EMAIL_VERIFICATION",
  "PASSWORD_RESET",
]);
export const enquiryStatus = pgEnum("enquiry_status", [
  "NEW",
  "IN_REVIEW",
  "CONTACTED",
  "CLOSED",
]);
export const feasibilityStatus = pgEnum("feasibility_status", [
  "DRAFT",
  "SUBMITTED",
  "IN_REVIEW",
  "MORE_INFORMATION_REQUIRED",
  "ASSESSMENT_READY",
  "CLOSED",
]);
export const feasibilityDocumentStatus = pgEnum("feasibility_document_status", [
  "PENDING_UPLOAD",
  "AVAILABLE",
  "REMOVED",
]);
export const professionalSpecialization = pgEnum(
  "professional_specialization",
  [
    "ADVOCATE_LEGAL",
    "ARCHITECT",
    "STRUCTURAL_CONSULTANT",
    "VALUATION_FINANCE",
    "OTHER",
  ],
);
// Phase B — privacy (NIRMAQ). Request types and lifecycle for data-subject
// requests (access / correction / deletion).
export const privacyRequestType = pgEnum("privacy_request_type", [
  "ACCESS",
  "CORRECTION",
  "DELETION",
]);
export const privacyRequestStatus = pgEnum("privacy_request_status", [
  "IDENTITY_PENDING",
  "SUBMITTED",
  "IN_REVIEW",
  "MORE_INFORMATION_REQUIRED",
  "FULFILLED",
  "REJECTED",
  "CLOSED",
]);
// Consent ledger actions. The ledger is append-only: a withdrawal is a new
// event, never an edit or delete of the original GIVEN event.
export const consentAction = pgEnum("consent_action", ["GIVEN", "WITHDRAWN"]);
export const consentSubjectType = pgEnum("consent_subject_type", [
  "ENQUIRY",
  "ACCOUNT",
]);

const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull()
    .$onUpdate(() => new Date()),
};

export type PortfolioEntry = {
  title: string;
  location?: string | null;
  description?: string | null;
  completionYear?: number | null;
  projectType?: string | null;
};

export type ProfileCredential = {
  name: string;
  issuer?: string | null;
  reference?: string | null;
  isPublic?: boolean;
};

export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    email: varchar("email", { length: 320 }).notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    credentialVersion: integer("credential_version").default(0).notNull(),
    displayName: varchar("display_name", { length: 160 }).notNull(),
    role: accountRole("role").notNull(),
    isActive: boolean("is_active").default(true).notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [index("users_role_idx").on(table.role)],
);

export const organizations = pgTable(
  "organizations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    name: varchar("name", { length: 220 }).notNull(),
    kind: organizationKind("kind").notNull(),
    location: varchar("location", { length: 160 }),
    website: varchar("website", { length: 500 }),
    description: text("description"),
    ...timestamps,
  },
  (table) => [index("organizations_kind_idx").on(table.kind)],
);

export const organizationMembers = pgTable(
  "organization_members",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: accountRole("role"),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("organization_members_unique_idx").on(
      table.organizationId,
      table.userId,
    ),
  ],
);

export const societies = pgTable("societies", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  address: text("address"),
  city: varchar("city", { length: 120 }).default("Mumbai").notNull(),
  memberCount: integer("member_count"),
  buildingAge: integer("building_age"),
  redevelopmentStatus: varchar("redevelopment_status", { length: 120 }),
  contactName: varchar("contact_name", { length: 160 }),
  contactEmail: varchar("contact_email", { length: 320 }),
  contactPhone: varchar("contact_phone", { length: 40 }),
  numberBuildings: integer("number_buildings"),
  numberWings: integer("number_wings"),
  unitCount: integer("unit_count"),
  propertyType: varchar("property_type", { length: 120 }),
  landArea: varchar("land_area", { length: 120 }),
  description: text("description"),
  marketplaceVisible: boolean("marketplace_visible").default(false).notNull(),
  ...timestamps,
});

export const developerProfiles = pgTable("developer_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  logoUrl: varchar("logo_url", { length: 1000 }),
  description: text("description"),
  website: varchar("website", { length: 500 }),
  publicEmail: varchar("public_email", { length: 320 }),
  publicPhone: varchar("public_phone", { length: 40 }),
  officeLocation: varchar("office_location", { length: 220 }),
  areasServed: jsonb("areas_served").$type<string[]>().default([]).notNull(),
  specializations: jsonb("specializations")
    .$type<string[]>()
    .default([])
    .notNull(),
  teamInformation: text("team_information"),
  portfolio: jsonb("portfolio").$type<PortfolioEntry[]>().default([]).notNull(),
  credentials: jsonb("credentials")
    .$type<ProfileCredential[]>()
    .default([])
    .notNull(),
  marketplaceVisible: boolean("marketplace_visible").default(false).notNull(),
  ...timestamps,
});

export const pmcProfiles = pgTable("pmc_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  logoUrl: varchar("logo_url", { length: 1000 }),
  description: text("description"),
  website: varchar("website", { length: 500 }),
  publicEmail: varchar("public_email", { length: 320 }),
  publicPhone: varchar("public_phone", { length: 40 }),
  officeLocation: varchar("office_location", { length: 220 }),
  locationsServed: jsonb("locations_served")
    .$type<string[]>()
    .default([])
    .notNull(),
  services: jsonb("services").$type<string[]>().default([]).notNull(),
  specializations: jsonb("specializations")
    .$type<string[]>()
    .default([])
    .notNull(),
  teamInformation: text("team_information"),
  portfolio: jsonb("portfolio").$type<PortfolioEntry[]>().default([]).notNull(),
  credentials: jsonb("credentials")
    .$type<ProfileCredential[]>()
    .default([])
    .notNull(),
  marketplaceVisible: boolean("marketplace_visible").default(false).notNull(),
  ...timestamps,
});

export const professionalProfiles = pgTable("professional_profiles", {
  id: uuid("id").defaultRandom().primaryKey(),
  organizationId: uuid("organization_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  specialization: professionalSpecialization("specialization").notNull(),
  description: text("description"),
  publicEmail: varchar("public_email", { length: 320 }),
  publicPhone: varchar("public_phone", { length: 40 }),
  website: varchar("website", { length: 500 }),
  services: jsonb("services").$type<string[]>().default([]).notNull(),
  credentials: jsonb("credentials")
    .$type<ProfileCredential[]>()
    .default([])
    .notNull(),
  marketplaceVisible: boolean("marketplace_visible").default(false).notNull(),
  ...timestamps,
});

export const opportunities = pgTable(
  "redevelopment_opportunities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    title: varchar("title", { length: 220 }).notNull(),
    location: varchar("location", { length: 180 }).notNull(),
    description: text("description").notNull(),
    memberCount: integer("member_count"),
    buildingAge: integer("building_age"),
    siteArea: varchar("site_area", { length: 80 }),
    status: opportunityStatus("status").default("DRAFT").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("opportunities_status_idx").on(table.status),
    index("opportunities_society_idx").on(table.societyId),
  ],
);

export const opportunityInterests = pgTable(
  "opportunity_interests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    opportunityId: uuid("opportunity_id")
      .notNull()
      .references(() => opportunities.id, { onDelete: "cascade" }),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    submittedByUserId: uuid("submitted_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    message: text("message"),
    status: interestStatus("status").default("PENDING").notNull(),
    reviewStatus: varchar("review_status", { length: 32 })
      .default("RECEIVED")
      .notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("opportunity_interests_unique_idx").on(
      table.opportunityId,
      table.organizationId,
    ),
    index("opportunity_interests_status_idx").on(table.status),
  ],
);

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: varchar("token_hash", { length: 128 }).notNull().unique(),
    credentialVersion: integer("credential_version").default(0).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ...timestamps,
  },
  (table) => [
    index("auth_sessions_user_idx").on(table.userId),
    index("auth_sessions_expiry_idx").on(table.expiresAt),
  ],
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    purpose: authTokenPurpose("purpose").notNull(),
    tokenHash: varchar("token_hash", { length: 64 }).notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    failedAttempts: integer("failed_attempts").default(0).notNull(),
    lastAttemptAt: timestamp("last_attempt_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("auth_tokens_user_purpose_idx").on(table.userId, table.purpose),
    index("auth_tokens_expiry_idx").on(table.expiresAt),
  ],
);

export const authRateLimits = pgTable(
  "auth_rate_limits",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    action: varchar("action", { length: 48 }).notNull(),
    subjectHash: varchar("subject_hash", { length: 64 }).notNull(),
    windowStartedAt: timestamp("window_started_at", {
      withTimezone: true,
    }).notNull(),
    requestCount: integer("request_count").default(1).notNull(),
    ...timestamps,
  },
  (table) => [
    uniqueIndex("auth_rate_limits_bucket_idx").on(
      table.action,
      table.subjectHash,
      table.windowStartedAt,
    ),
    index("auth_rate_limits_window_idx").on(table.windowStartedAt),
  ],
);

export const enquiries = pgTable(
  "enquiries",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reference: varchar("reference", { length: 40 }).notNull().unique(),
    name: varchar("name", { length: 160 }).notNull(),
    organizationName: varchar("organization_name", { length: 220 }).notNull(),
    // Nullable since the society feasibility form (23 Dec 2026): that
    // form's email is optional (phone is the required contact), so the
    // parent row must be able to record "no email given" honestly
    // instead of a placeholder address. Other enquiry flows still
    // require an email in their own validation.
    email: varchar("email", { length: 320 }),
    phone: varchar("phone", { length: 40 }).notNull(),
    city: varchar("city", { length: 160 }).notNull(),
    actorType: varchar("actor_type", { length: 80 }).notNull(),
    experienceYears: integer("experience_years"),
    message: text("message").notNull(),
    source: varchar("source", { length: 80 }).default("WEBSITE").notNull(),
    status: enquiryStatus("status").default("NEW").notNull(),
    assignedToUserId: uuid("assigned_to_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    requestFingerprint: varchar("request_fingerprint", {
      length: 64,
    }).notNull(),
    ...timestamps,
  },
  (table) => [
    index("enquiries_status_created_idx").on(table.status, table.createdAt),
    index("enquiries_assignee_status_idx").on(
      table.assignedToUserId,
      table.status,
    ),
    index("enquiries_fingerprint_created_idx").on(
      table.requestFingerprint,
      table.createdAt,
    ),
  ],
);

export const feasibilityRequests = pgTable(
  "feasibility_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reference: varchar("reference", { length: 40 }).notNull().unique(),
    societyId: uuid("society_id")
      .notNull()
      .references(() => societies.id, { onDelete: "cascade" }),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    assignedReviewerUserId: uuid("assigned_reviewer_user_id").references(
      () => users.id,
      { onDelete: "set null" },
    ),
    status: feasibilityStatus("status").default("DRAFT").notNull(),
    societyName: varchar("society_name", { length: 220 }).notNull(),
    propertyAddress: text("property_address").notNull(),
    locality: varchar("locality", { length: 180 }).notNull(),
    city: varchar("city", { length: 120 }).notNull(),
    pinCode: varchar("pin_code", { length: 12 }).notNull(),
    contactPerson: varchar("contact_person", { length: 160 }).notNull(),
    contactEmail: varchar("contact_email", { length: 320 }).notNull(),
    contactPhone: varchar("contact_phone", { length: 40 }).notNull(),
    missingInformation: text("missing_information"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("feasibility_requests_society_idx").on(table.societyId),
    index("feasibility_requests_status_idx").on(table.status),
  ],
);

export const feasibilityPropertyData = pgTable(
  "feasibility_property_data",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .unique()
      .references(() => feasibilityRequests.id, { onDelete: "cascade" }),
    plotArea: varchar("plot_area", { length: 160 }),
    numberBuildings: integer("number_buildings"),
    numberWings: integer("number_wings"),
    existingFloors: varchar("existing_floors", { length: 160 }),
    residentialUnits: integer("residential_units"),
    commercialUnits: integer("commercial_units"),
    existingBuiltUpInformation: text("existing_built_up_information"),
    approximateBuildingAge: integer("approximate_building_age"),
    existingParking: text("existing_parking"),
    existingAmenities: text("existing_amenities"),
    ctsSurveyInformation: text("cts_survey_information"),
    existingApprovedPlans: text("existing_approved_plans"),
    propertyCardInformation: text("property_card_information"),
    conveyanceInformation: text("conveyance_information"),
    existingFsiInformation: text("existing_fsi_information"),
    roadWidth: varchar("road_width", { length: 160 }),
    reservationsRestrictions: text("reservations_restrictions"),
    otherPropertyInformation: text("other_property_information"),
    unknownFields: jsonb("unknown_fields")
      .$type<string[]>()
      .default([])
      .notNull(),
    ...timestamps,
  },
  (table) => [index("feasibility_property_request_idx").on(table.requestId)],
);

export const feasibilityDocuments = pgTable(
  "feasibility_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => feasibilityRequests.id, { onDelete: "cascade" }),
    uploadedByUserId: uuid("uploaded_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    category: varchar("category", { length: 80 }).notNull(),
    fileName: varchar("file_name", { length: 500 }).notNull(),
    contentType: varchar("content_type", { length: 160 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageProvider: varchar("storage_provider", { length: 80 }).notNull(),
    storageKey: varchar("storage_key", { length: 1000 }).notNull().unique(),
    checksumSha256: varchar("checksum_sha256", { length: 64 }),
    status: feasibilityDocumentStatus("status")
      .default("PENDING_UPLOAD")
      .notNull(),
    ...timestamps,
  },
  (table) => [index("feasibility_documents_request_idx").on(table.requestId)],
);

export const feasibilityAssessments = pgTable("feasibility_assessments", {
  id: uuid("id").defaultRandom().primaryKey(),
  requestId: uuid("request_id")
    .notNull()
    .unique()
    .references(() => feasibilityRequests.id, { onDelete: "cascade" }),
  preparedByUserId: uuid("prepared_by_user_id")
    .notNull()
    .references(() => users.id, { onDelete: "restrict" }),
  existingProperty: text("existing_property"),
  plotInformation: text("plot_information"),
  existingBuiltUpArea: text("existing_built_up_area"),
  applicablePlanningInputs: text("applicable_planning_inputs"),
  potentialDevelopmentInputs: text("potential_development_inputs"),
  rehabilitationRequirement: text("rehabilitation_requirement"),
  potentialSaleComponent: text("potential_sale_component"),
  parkingAmenityConsiderations: text("parking_amenity_considerations"),
  keyConstraints: text("key_constraints"),
  professionalNotes: text("professional_notes"),
  documentsReviewed: jsonb("documents_reviewed")
    .$type<string[]>()
    .default([])
    .notNull(),
  assessmentDate: timestamp("assessment_date", { withTimezone: true }),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  ...timestamps,
});

export const feasibilityAssumptions = pgTable(
  "feasibility_assumptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => feasibilityAssessments.id, { onDelete: "cascade" }),
    statement: text("statement").notNull(),
    createdByUserId: uuid("created_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    ...timestamps,
  },
  (table) => [
    index("feasibility_assumptions_assessment_idx").on(table.assessmentId),
  ],
);

export const feasibilityStatusHistory = pgTable(
  "feasibility_status_history",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => feasibilityRequests.id, { onDelete: "cascade" }),
    fromStatus: feasibilityStatus("from_status"),
    toStatus: feasibilityStatus("to_status").notNull(),
    changedByUserId: uuid("changed_by_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("feasibility_status_history_request_idx").on(
      table.requestId,
      table.createdAt,
    ),
  ],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    action: varchar("action", { length: 120 }).notNull(),
    entityType: varchar("entity_type", { length: 80 }).notNull(),
    entityId: uuid("entity_id"),
    metadata: text("metadata"),
    ...timestamps,
  },
  (table) => [
    index("audit_logs_entity_idx").on(table.entityType, table.entityId),
  ],
);

export const organizationRelations = relations(
  organizations,
  ({ many, one }) => ({
    members: many(organizationMembers),
    society: one(societies),
  }),
);
export const societyRelations = relations(societies, ({ one, many }) => ({
  organization: one(organizations, {
    fields: [societies.organizationId],
    references: [organizations.id],
  }),
  opportunities: many(opportunities),
  feasibilityRequests: many(feasibilityRequests),
}));
export const opportunityRelations = relations(
  opportunities,
  ({ one, many }) => ({
    society: one(societies, {
      fields: [opportunities.societyId],
      references: [societies.id],
    }),
    interests: many(opportunityInterests),
  }),
);

// Empty until an authorized Admin configures explicitly approved SANDBOX prices.
export const sandboxProducts = pgTable(
  "sandbox_products",
  {
    code: varchar("code", { length: 80 }).primaryKey(),
    name: varchar("name", { length: 220 }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("INR"),
    approvalReference: varchar("approval_reference", { length: 220 }).notNull(),
    active: boolean("active").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    check("sandbox_product_amount_positive", sql`${t.amountMinor} > 0`),
    check("sandbox_product_currency_inr", sql`${t.currency} = 'INR'`),
  ],
);
export const sandboxOrders = pgTable(
  "sandbox_orders",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    organizationId: uuid("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    productCode: varchar("product_code", { length: 80 })
      .notNull()
      .references(() => sandboxProducts.code, { onDelete: "restrict" }),
    productName: varchar("product_name", { length: 220 }).notNull(),
    amountMinor: integer("amount_minor").notNull(),
    currency: varchar("currency", { length: 3 }).notNull(),
    mode: varchar("mode", { length: 16 }).notNull().default("SANDBOX"),
    status: varchar("status", { length: 40 }).notNull().default("CREATING"),
    idempotencyKey: varchar("idempotency_key", { length: 128 }).notNull(),
    providerOrderId: varchar("provider_order_id", { length: 100 }).unique(),
    providerPaymentId: varchar("provider_payment_id", { length: 100 }).unique(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("sandbox_order_user_key_idx").on(t.userId, t.idempotencyKey),
    check("sandbox_order_mode_only", sql`${t.mode} = 'SANDBOX'`),
    check("sandbox_order_amount_positive", sql`${t.amountMinor} > 0`),
    check(
      "sandbox_order_status_values",
      sql`${t.status} IN ('CREATING','PENDING','PAID','RECONCILIATION_REQUIRED')`,
    ),
  ],
);
export const sandboxPaymentEvents = pgTable("sandbox_payment_events", {
  eventId: varchar("event_id", { length: 160 }).primaryKey(),
  payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
  eventName: varchar("event_name", { length: 100 }).notNull(),
  orderId: uuid("order_id").references(() => sandboxOrders.id, {
    onDelete: "restrict",
  }),
  ...timestamps,
});
export const sandboxReceipts = pgTable("sandbox_receipts", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id")
    .notNull()
    .unique()
    .references(() => sandboxOrders.id, { onDelete: "restrict" }),
  reference: varchar("reference", { length: 60 }).notNull().unique(),
  ...timestamps,
});
export const enquiryEmailJobs = pgTable(
  "enquiry_email_jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    enquiryId: uuid("enquiry_id")
      .notNull()
      .references(() => enquiries.id, { onDelete: "cascade" }),
    kind: varchar("kind", { length: 24 }).notNull(),
    status: varchar("status", { length: 32 }).notNull().default("QUEUED"),
    attemptCount: integer("attempt_count").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    providerMessageId: varchar("provider_message_id", { length: 160 }),
    ...timestamps,
  },
  (t) => [
    uniqueIndex("enquiry_email_kind_idx").on(t.enquiryId, t.kind),
    check(
      "enquiry_email_kind_values",
      sql`${t.kind} IN ('ACKNOWLEDGEMENT','ADMIN')`,
    ),
    check(
      "enquiry_email_status_values",
      sql`${t.status} IN ('QUEUED','ACCEPTED','NOT_CONFIGURED','RETRY','MANUAL_REVIEW')`,
    ),
  ],
);

// ===========================================================================
// Phase B — privacy (NIRMAQ)
// ===========================================================================
// These tables are the persistent record for consent, data-subject privacy
// requests, 18+ attestations and retention policy. They are created by the
// PROVISIONAL migration lib/db/drizzle/provisional/0010_privacy_phase_b.sql
// until the migration baseline is agreed (PR #35's 0009 is still open) — see
// docs/phase-b-migration-plan.md. Do not add them to the canonical journal
// (lib/db/drizzle/meta/_journal.json) until then.
//
// Append-only tables (privacyConsentEvents, privacyRequestEvents) have no
// updatedAt column and no update/delete path in the API: corrections are new
// events, never edits. Deleting a user cascades their attestations (user
// data); privacy requests and their events survive (set null) because they
// are the audit record of the request itself.

// Versioned, append-only consent ledger. One row per consent action. A
// checkbox is not a record — this is.
export const privacyConsentEvents = pgTable(
  "privacy_consent_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    subjectType: consentSubjectType("subject_type").notNull(),
    // The enquiry or user this consent belongs to. No FK: the id refers to
    // either enquiries.id (ENQUIRY) or users.id (ACCOUNT).
    subjectId: uuid("subject_id"),
    // Nullable since the society feasibility form: consent must be
    // recorded even when the subject gave a phone number but no email.
    // The subjectId (enquiry id) is the record's anchor either way.
    email: varchar("email", { length: 320 }),
    purpose: varchar("purpose", { length: 80 }).notNull(),
    consentVersion: varchar("consent_version", { length: 24 }).notNull(),
    action: consentAction("action").notNull(),
    actor: varchar("actor", { length: 24 }).default("SUBJECT").notNull(),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("privacy_consent_events_email_created_idx").on(
      table.email,
      table.createdAt,
    ),
    index("privacy_consent_events_subject_idx").on(
      table.subjectType,
      table.subjectId,
      table.createdAt,
    ),
    index("privacy_consent_events_purpose_idx").on(
      table.purpose,
      table.createdAt,
    ),
  ],
);

// Data-subject privacy requests (access / correction / deletion). A request
// is fulfilled by an Admin decision recorded here; no automated deletion or
// erasure runs from this table until the owner + legal approve retention
// periods. Verification and status tokens are stored as SHA-256 hashes only.
export const privacyRequests = pgTable(
  "privacy_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    reference: varchar("reference", { length: 40 }).notNull().unique(),
    requesterUserId: uuid("requester_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    email: varchar("email", { length: 320 }).notNull(),
    type: privacyRequestType("type").notNull(),
    status: privacyRequestStatus("status")
      .default("IDENTITY_PENDING")
      .notNull(),
    details: text("details"),
    verificationTokenHash: varchar("verification_token_hash", { length: 64 }),
    verificationExpiresAt: timestamp("verification_expires_at", {
      withTimezone: true,
    }),
    verificationUsedAt: timestamp("verification_used_at", {
      withTimezone: true,
    }),
    verificationAttempts: integer("verification_attempts")
      .default(0)
      .notNull(),
    statusTokenHash: varchar("status_token_hash", { length: 64 }),
    statusTokenExpiresAt: timestamp("status_token_expires_at", {
      withTimezone: true,
    }),
    holdReason: varchar("hold_reason", { length: 500 }),
    holdByUserId: uuid("hold_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    ...timestamps,
  },
  (table) => [
    index("privacy_requests_email_created_idx").on(
      table.email,
      table.createdAt,
    ),
    index("privacy_requests_status_created_idx").on(
      table.status,
      table.createdAt,
    ),
    index("privacy_requests_type_status_idx").on(table.type, table.status),
  ],
);

// Append-only audit trail for a privacy request: every submission,
// verification, status change, note, hold and fulfilment is an event.
export const privacyRequestEvents = pgTable(
  "privacy_request_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => privacyRequests.id, { onDelete: "cascade" }),
    actorUserId: uuid("actor_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    actorType: varchar("actor_type", { length: 24 }).notNull(),
    action: varchar("action", { length: 80 }).notNull(),
    note: text("note"),
    metadata: jsonb("metadata")
      .$type<Record<string, unknown>>()
      .default({})
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("privacy_request_events_request_idx").on(
      table.requestId,
      table.createdAt,
    ),
  ],
);

// Server-side 18+ attestations. A declaration, not an identity document:
// no date of birth and no ID documents are collected or stored.
export const userAttestations = pgTable(
  "user_attestations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    attestationType: varchar("attestation_type", { length: 80 }).notNull(),
    attestedAt: timestamp("attested_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    attestationVersion: varchar("attestation_version", {
      length: 24,
    }).notNull(),
    source: varchar("source", { length: 80 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex("user_attestations_user_type_idx").on(
      table.userId,
      table.attestationType,
    ),
  ],
);

// Configurable retention periods per data category. RetentionDays null means
// "retain until manual review" — there is no automated deletion. Policies
// are set by an Admin only after the owner + legal approve the periods.
export const privacyRetentionPolicies = pgTable(
  "privacy_retention_policies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    dataCategory: varchar("data_category", { length: 80 }).notNull().unique(),
    retentionDays: integer("retention_days"),
    description: text("description"),
    legalBasis: text("legal_basis"),
    isActive: boolean("is_active").default(true).notNull(),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    ...timestamps,
  },
  (table) => [
    index("privacy_retention_policies_category_idx").on(table.dataCategory),
  ],
);

export const privacyRequestRelations = relations(
  privacyRequests,
  ({ one, many }) => ({
    requester: one(users, {
      fields: [privacyRequests.requesterUserId],
      references: [users.id],
    }),
    events: many(privacyRequestEvents),
  }),
);
export const privacyRequestEventRelations = relations(
  privacyRequestEvents,
  ({ one }) => ({
    request: one(privacyRequests, {
      fields: [privacyRequestEvents.requestId],
      references: [privacyRequests.id],
    }),
    actor: one(users, {
      fields: [privacyRequestEvents.actorUserId],
      references: [users.id],
    }),
  }),
);

// ===========================================================================
// Society feasibility single-page form (23 Dec 2026)
// ===========================================================================
// Created by the PROVISIONAL migration
// lib/db/drizzle/provisional/0011_society_enquiry.sql until the migration
// baseline is agreed — do not add it to the canonical journal yet.
//
// The submission persists through the existing enquiries parent row (the
// admin queue, status, assignment, consent ledger and email outbox all
// key off it) plus this one-to-one details row carrying the structured
// society data. Totals are computed server-side and stored, never
// trusted from the client. The idempotency key is unique: a replay with
// the same payload hash returns the original enquiry, the same key with
// a different payload is a conflict. Only the SHA-256 hash of the
// document-upload token is stored; the token itself is returned once, in
// the creation response.
export const societyEnquiryDetails = pgTable(
  "society_enquiry_details",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    enquiryId: uuid("enquiry_id")
      .notNull()
      .unique()
      .references(() => enquiries.id, { onDelete: "cascade" }),
    societyName: varchar("society_name", { length: 220 }).notNull(),
    ctsNumber: varchar("cts_number", { length: 80 }),
    districtCode: varchar("district_code", { length: 80 }).notNull(),
    districtName: varchar("district_name", { length: 180 }),
    talukaCode: varchar("taluka_code", { length: 80 }),
    talukaName: varchar("taluka_name", { length: 180 }),
    villageLocality: varchar("village_locality", { length: 180 }),
    address: text("address"),
    googleLocation: varchar("google_location", { length: 2048 }),
    plotAreaSqm: doublePrecision("plot_area_sqm"),
    roadWidthKind: varchar("road_width_kind", { length: 16 }),
    roadWidthMetres: doublePrecision("road_width_metres"),
    buildingAgeYears: integer("building_age_years"),
    residentialMembers: integer("residential_members").notNull(),
    commercialMembers: integer("commercial_members").notNull(),
    totalMembers: integer("total_members").notNull(),
    residentialCarpetSqft: doublePrecision("residential_carpet_sqft"),
    commercialCarpetSqft: doublePrecision("commercial_carpet_sqft"),
    totalCarpetSqft: doublePrecision("total_carpet_sqft"),
    remarks: text("remarks"),
    contactName: varchar("contact_name", { length: 160 }).notNull(),
    phone: varchar("phone", { length: 40 }).notNull(),
    email: varchar("email", { length: 320 }),
    consent: boolean("consent").notNull(),
    marketingConsent: boolean("marketing_consent").notNull(),
    idempotencyKey: varchar("idempotency_key", { length: 128 })
      .notNull()
      .unique(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    uploadTokenHash: varchar("upload_token_hash", { length: 64 })
      .notNull()
      .unique(),
    uploadTokenExpiresAt: timestamp("upload_token_expires_at", {
      withTimezone: true,
    }).notNull(),
    ...timestamps,
  },
  (table) => [
    index("society_enquiry_details_district_idx").on(table.districtCode),
    check(
      "society_enquiry_address_or_google",
      sql`${table.address} IS NOT NULL OR ${table.googleLocation} IS NOT NULL`,
    ),
    check(
      "society_enquiry_road_width_kind_values",
      sql`${table.roadWidthKind} IS NULL OR ${table.roadWidthKind} IN ('preset','other','not_sure')`,
    ),
    check(
      "society_enquiry_road_width_metres_positive",
      sql`${table.roadWidthMetres} IS NULL OR ${table.roadWidthMetres} > 0`,
    ),
    check(
      "society_enquiry_members_non_negative",
      sql`${table.residentialMembers} >= 0 AND ${table.commercialMembers} >= 0 AND ${table.totalMembers} >= 0`,
    ),
    check(
      "society_enquiry_areas_non_negative",
      sql`(${table.plotAreaSqm} IS NULL OR ${table.plotAreaSqm} >= 0) AND (${table.residentialCarpetSqft} IS NULL OR ${table.residentialCarpetSqft} >= 0) AND (${table.commercialCarpetSqft} IS NULL OR ${table.commercialCarpetSqft} >= 0) AND (${table.totalCarpetSqft} IS NULL OR ${table.totalCarpetSqft} >= 0)`,
    ),
    check(
      "society_enquiry_building_age_non_negative",
      sql`${table.buildingAgeYears} IS NULL OR ${table.buildingAgeYears} >= 0`,
    ),
  ],
);

// Documents uploaded against a society enquiry with the one-time upload
// token. Private Vercel Blob objects only: storageKey is internal, no
// public URL is stored or returned, and the only read path is the
// ADMIN-only download route streaming the private blob. Status mirrors
// feasibility_documents (PENDING_UPLOAD reservation -> AVAILABLE) so the
// 5-document cap is race-safe the same way.
export const societyEnquiryDocuments = pgTable(
  "society_enquiry_documents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    enquiryId: uuid("enquiry_id")
      .notNull()
      .references(() => enquiries.id, { onDelete: "cascade" }),
    fileName: varchar("file_name", { length: 500 }).notNull(),
    contentType: varchar("content_type", { length: 160 }).notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    storageProvider: varchar("storage_provider", { length: 80 }).notNull(),
    storageKey: varchar("storage_key", { length: 1000 }).notNull().unique(),
    checksumSha256: varchar("checksum_sha256", { length: 64 }),
    status: varchar("status", { length: 24 })
      .default("PENDING_UPLOAD")
      .notNull(),
    ...timestamps,
  },
  (table) => [
    index("society_enquiry_documents_enquiry_idx").on(table.enquiryId),
    check(
      "society_enquiry_document_status_values",
      sql`${table.status} IN ('PENDING_UPLOAD','AVAILABLE')`,
    ),
    check(
      "society_enquiry_document_size_positive",
      sql`${table.sizeBytes} > 0`,
    ),
  ],
);

export const societyEnquiryDetailsRelations = relations(
  societyEnquiryDetails,
  ({ one }) => ({
    enquiry: one(enquiries, {
      fields: [societyEnquiryDetails.enquiryId],
      references: [enquiries.id],
    }),
  }),
);
export const societyEnquiryDocumentRelations = relations(
  societyEnquiryDocuments,
  ({ one }) => ({
    enquiry: one(enquiries, {
      fields: [societyEnquiryDocuments.enquiryId],
      references: [enquiries.id],
    }),
  }),
);
