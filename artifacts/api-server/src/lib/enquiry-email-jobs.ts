import { and, asc, desc, eq, inArray, lte } from "drizzle-orm";
import {
  enquiries,
  enquiryEmailJobs,
  requireDb,
  type AppDb,
} from "@workspace/db";
import {
  getEmailBrand,
  getEmailConfigStatus,
  getEmailProvider,
  isValidEmailAddress,
  enquiryAcknowledgementEmail,
  adminEnquiryNotificationEmail,
  type EmailEnv,
  type EmailProvider,
} from "./email";

// No OTP/reset tokens in this outbox. Only persisted enquiry references are used.
// Processing runs inline at enquiry creation, from the Admin process route,
// and from the secret-guarded cron route (routes/email-jobs.ts). ACCEPTED
// means provider acceptance only, never inbox delivery.

export const ENQUIRY_EMAIL_JOB_BATCH_DEFAULT = 10;
export const ENQUIRY_EMAIL_JOB_BATCH_MAX = 25;

const DUE_STATUSES = ["QUEUED", "RETRY", "NOT_CONFIGURED"] as const;

export function resolveEnquiryEmailJobBatchLimit(
  limit: number | undefined,
): number {
  if (limit === undefined || !Number.isFinite(limit))
    return ENQUIRY_EMAIL_JOB_BATCH_DEFAULT;
  return Math.min(
    ENQUIRY_EMAIL_JOB_BATCH_MAX,
    Math.max(1, Math.floor(limit)),
  );
}

export type ProcessEnquiryEmailJobsOptions = {
  limit?: number;
  // Testability: a fake provider proves retry/acceptance behaviour without
  // sending real email. Production callers omit it.
  provider?: EmailProvider;
  db?: AppDb;
  env?: EmailEnv;
};

export type EnquiryEmailJobSummary = {
  processed: number;
  accepted: number;
  retry: number;
  notConfigured: number;
  manualReview: number;
  jobs: Array<{
    id: string;
    enquiryId: string;
    kind: string;
    status: string;
    attemptCount: number;
    nextAttemptAt: Date;
    providerMessageId: string | null;
  }>;
};

export async function processEnquiryEmailJobsWithSummary(
  enquiryId?: string,
  options: ProcessEnquiryEmailJobsOptions = {},
): Promise<EnquiryEmailJobSummary> {
  const db = options.db ?? requireDb();
  const env = options.env ?? process.env;
  const summary: EnquiryEmailJobSummary = {
    processed: 0,
    accepted: 0,
    retry: 0,
    notConfigured: 0,
    manualReview: 0,
    jobs: [],
  };
  // Bounded batch, oldest-due first, so a backlog drains in due order
  // instead of two unordered jobs per trigger.
  const candidates = await db
    .select({ id: enquiryEmailJobs.id })
    .from(enquiryEmailJobs)
    .where(
      and(
        inArray(enquiryEmailJobs.status, [...DUE_STATUSES]),
        lte(enquiryEmailJobs.nextAttemptAt, new Date()),
        ...(enquiryId ? [eq(enquiryEmailJobs.enquiryId, enquiryId)] : []),
      ),
    )
    .orderBy(
      asc(enquiryEmailJobs.nextAttemptAt),
      asc(enquiryEmailJobs.createdAt),
      asc(enquiryEmailJobs.id),
    )
    .limit(resolveEnquiryEmailJobBatchLimit(options.limit));
  for (const candidate of candidates)
    await db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(enquiryEmailJobs)
        .where(eq(enquiryEmailJobs.id, candidate.id))
        .for("update", { skipLocked: true });
      if (
        !job ||
        job.status === "ACCEPTED" ||
        job.status === "MANUAL_REVIEW" ||
        job.nextAttemptAt > new Date()
      )
        return;
      const [enquiry] = await tx
        .select()
        .from(enquiries)
        .where(eq(enquiries.id, job.enquiryId));
      if (!enquiry) return;
      // Status-transition guard on every final update: the row lock makes
      // a concurrent transition unlikely, and this WHERE makes it a no-op
      // rather than a duplicate send or a clobbered status if one happens.
      const transition = async (
        values: Partial<typeof enquiryEmailJobs.$inferInsert>,
      ): Promise<boolean> => {
        const updated = await tx
          .update(enquiryEmailJobs)
          .set(values)
          .where(
            and(
              eq(enquiryEmailJobs.id, job.id),
              inArray(enquiryEmailJobs.status, [...DUE_STATUSES]),
            ),
          )
          .returning({ id: enquiryEmailJobs.id });
        return updated.length > 0;
      };
      // Society-form enquiries may have no email (phone-only contact):
      // an acknowledgement job for one can never be sent. Creation only
      // queues ACKNOWLEDGEMENT when an email was given, so this is the
      // backstop — park it for manual review instead of retrying a
      // send to a missing address forever.
      if (job.kind === "ACKNOWLEDGEMENT" && !enquiry.email) {
        if (
          await transition({
            status: "MANUAL_REVIEW",
            updatedAt: new Date(),
          })
        ) {
          summary.processed += 1;
          summary.manualReview += 1;
        }
        return;
      }
      let brand;
      try {
        brand = getEmailBrand(env);
      } catch {
        brand = null;
      }
      const adminEmail = env.RENOVA_ADMIN_ENQUIRY_EMAIL?.trim();
      if (
        !brand ||
        !getEmailConfigStatus(env).configured ||
        (job.kind === "ADMIN" && !isValidEmailAddress(adminEmail))
      ) {
        // Missing/invalid configuration consumes no provider attempt.
        if (
          await transition({
            status: "NOT_CONFIGURED",
            nextAttemptAt: new Date(Date.now() + 60_000),
            updatedAt: new Date(),
          })
        ) {
          summary.processed += 1;
          summary.notConfigured += 1;
        }
        return;
      }
      // Beyond the provider's idempotency retention window, require manual review
      // rather than silently sending a potentially duplicated notification.
      if (
        job.attemptCount >= 5 ||
        (job.attemptCount > 0 &&
          Date.now() - job.createdAt.getTime() > 23 * 60 * 60_000)
      ) {
        if (
          await transition({
            status: "MANUAL_REVIEW",
            updatedAt: new Date(),
          })
        ) {
          summary.processed += 1;
          summary.manualReview += 1;
        }
        return;
      }
      try {
        const template =
          job.kind === "ADMIN"
            ? adminEnquiryNotificationEmail(brand, enquiry)
            : enquiryAcknowledgementEmail(brand, enquiry);
        const provider = options.provider ?? getEmailProvider(brand, env);
        const accepted = await provider.send({
          to: job.kind === "ADMIN" ? adminEmail! : enquiry.email!,
          idempotencyKey: `enquiry-${job.id}`,
          ...template,
        });
        if (
          await transition({
            status: "ACCEPTED",
            providerMessageId: accepted.providerMessageId,
            attemptCount: job.attemptCount + 1,
            updatedAt: new Date(),
          })
        ) {
          summary.processed += 1;
          summary.accepted += 1;
        }
      } catch {
        if (
          await transition({
            status: "RETRY",
            attemptCount: job.attemptCount + 1,
            nextAttemptAt: new Date(
              Date.now() +
                Math.min(60 * 60_000, 60_000 * 2 ** job.attemptCount),
            ),
            updatedAt: new Date(),
          })
        ) {
          summary.processed += 1;
          summary.retry += 1;
        }
      }
    });
  summary.jobs = await db
    .select({
      id: enquiryEmailJobs.id,
      enquiryId: enquiryEmailJobs.enquiryId,
      kind: enquiryEmailJobs.kind,
      status: enquiryEmailJobs.status,
      attemptCount: enquiryEmailJobs.attemptCount,
      nextAttemptAt: enquiryEmailJobs.nextAttemptAt,
      providerMessageId: enquiryEmailJobs.providerMessageId,
    })
    .from(enquiryEmailJobs)
    .where(enquiryId ? eq(enquiryEmailJobs.enquiryId, enquiryId) : undefined)
    .orderBy(desc(enquiryEmailJobs.createdAt), desc(enquiryEmailJobs.id))
    .limit(100);
  return summary;
}

// Existing array-returning wrapper for the enquiry-creation and Admin
// callers; new callers that need counts use the summary form above.
export async function processEnquiryEmailJobs(
  enquiryId?: string,
  options: ProcessEnquiryEmailJobsOptions = {},
) {
  return (await processEnquiryEmailJobsWithSummary(enquiryId, options)).jobs;
}
