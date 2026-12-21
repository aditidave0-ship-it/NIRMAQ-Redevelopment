import { Router, type IRouter } from "express";
import { count, desc } from "drizzle-orm";
import { enquiryEmailJobs } from "@workspace/db";
import { getDb, requireAuth, requireRole } from "../lib/session";
import { writeAuditLogBestEffort } from "../lib/audit";
import { getEmailConfigStatus } from "../lib/email";
import {
  processEnquiryEmailJobsWithSummary,
  type EnquiryEmailJobSummary,
} from "../lib/enquiry-email-jobs";
import { isValidCronSecret } from "./rate-limit-maintenance";
import { sendOperationalAlert } from "../lib/alerts";
import { parseEmptyBody } from "../lib/validation";
const router: IRouter = Router();

const JOB_STATUSES = [
  "QUEUED",
  "ACCEPTED",
  "NOT_CONFIGURED",
  "RETRY",
  "MANUAL_REVIEW",
] as const;

export function buildEnquiryEmailJobStatusCounts(
  rows: Array<{ status: string; value: number }>,
): Record<(typeof JOB_STATUSES)[number], number> {
  const counts = Object.fromEntries(
    JOB_STATUSES.map((status) => [status, 0]),
  ) as Record<(typeof JOB_STATUSES)[number], number>;
  for (const row of rows)
    if (row.status in counts)
      counts[row.status as (typeof JOB_STATUSES)[number]] = row.value;
  return counts;
}

// Optional owner alert webhook (default OFF, lib/alerts.ts): a run
// that leaves jobs needing a human (MANUAL_REVIEW) or blocked on mail
// configuration (NOT_CONFIGURED) is exactly the silent-failure case
// monitoring exists to surface. Counts only, never enquiry data.
export async function alertOnEmailJobsAttention(
  summary: EnquiryEmailJobSummary,
  alert: typeof sendOperationalAlert = sendOperationalAlert,
): Promise<void> {
  if (summary.manualReview === 0 && summary.notConfigured === 0) return;
  await alert("enquiry_email_jobs_attention", summaryCounts(summary));
}

function summaryCounts(summary: EnquiryEmailJobSummary) {
  return {
    processed: summary.processed,
    accepted: summary.accepted,
    retry: summary.retry,
    notConfigured: summary.notConfigured,
    manualReview: summary.manualReview,
  };
}

router.get(
  "/admin/enquiry-email-jobs",
  requireAuth(),
  requireRole("ADMIN"),
  async (_req, res, next) => {
    try {
      const db = getDb();
      const jobs = await db
        .select({
          id: enquiryEmailJobs.id,
          enquiryId: enquiryEmailJobs.enquiryId,
          kind: enquiryEmailJobs.kind,
          status: enquiryEmailJobs.status,
          attemptCount: enquiryEmailJobs.attemptCount,
          nextAttemptAt: enquiryEmailJobs.nextAttemptAt,
          providerMessageId: enquiryEmailJobs.providerMessageId,
          createdAt: enquiryEmailJobs.createdAt,
          updatedAt: enquiryEmailJobs.updatedAt,
        })
        .from(enquiryEmailJobs)
        .orderBy(desc(enquiryEmailJobs.createdAt), desc(enquiryEmailJobs.id))
        .limit(100);
      const statusRows = await db
        .select({ status: enquiryEmailJobs.status, value: count() })
        .from(enquiryEmailJobs)
        .groupBy(enquiryEmailJobs.status);
      return res.json({
        jobs,
        statusCounts: buildEnquiryEmailJobStatusCounts(statusRows),
        // Names-only presence/validity (never values), so an admin can
        // see which variable is missing or misnamed without Vercel access.
        emailConfig: getEmailConfigStatus(),
        notice: "ACCEPTED means provider acceptance, not inbox delivery.",
      });
    } catch (e) {
      return next(e);
    }
  },
);
router.post(
  "/admin/enquiry-email-jobs/process",
  requireAuth(),
  requireRole("ADMIN"),
  async (_req, res, next) => {
    try {
      parseEmptyBody(_req.body);
      const summary = await processEnquiryEmailJobsWithSummary();
      // Prompt J Run 3 (audit trail) — who triggered a send run is now
      // on the record. Best-effort: the jobs already ran, so a failed
      // audit write must not turn a completed run into an error.
      await writeAuditLogBestEffort(getDb(), {
        actorUserId: _req.auth!.userId,
        action: "ENQUIRY_EMAIL_JOBS_PROCESS",
        entityType: "ENQUIRY_EMAIL_JOB",
        entityId: null,
        metadata: summaryCounts(summary),
      });
      await alertOnEmailJobsAttention(summary);
      return res.json({
        jobs: summary.jobs,
        summary: summaryCounts(summary),
        notice: "ACCEPTED means provider acceptance, not inbox delivery.",
      });
    } catch (e) {
      return next(e);
    }
  },
);

// Scheduled retry trigger Vercel Cron can call (GET only, no Admin
// session). Guarded by the same timing-safe, fail-closed cron secret as
// the rate-limit prune: the same 503 whether the secret is unconfigured
// or wrong, so a prober learns nothing about which it is. The cron entry
// lives in artifacts/renova/vercel.json; on the Hobby plan Vercel crons
// run at most daily, so the inline attempt at enquiry creation remains
// the fast path and this is the backlog/retry drain. Nothing here claims
// delivery — ACCEPTED is provider acceptance only.
export type EnquiryEmailJobsCronDeps = {
  isValidSecret?: (request: {
    get(name: string): string | undefined;
  }) => boolean;
  processJobs?: () => Promise<EnquiryEmailJobSummary>;
  audit?: (summary: EnquiryEmailJobSummary) => Promise<void>;
  alert?: (summary: EnquiryEmailJobSummary) => Promise<void>;
};

export async function handleEnquiryEmailJobsCron(
  request: { get(name: string): string | undefined },
  res: {
    status(code: number): { json(body: unknown): unknown };
    json(body: unknown): unknown;
  },
  next: (error: unknown) => unknown,
  deps: EnquiryEmailJobsCronDeps = {},
) {
  try {
    const isValidSecret =
      deps.isValidSecret ?? ((req) => isValidCronSecret(req));
    if (!isValidSecret(request))
      return res.status(503).json({
        error: "Scheduled email processing is not configured",
        code: "CRON_SECRET_UNAVAILABLE",
      });
    const summary = await (deps.processJobs ??
      (() => processEnquiryEmailJobsWithSummary()))();
    // Best-effort audit: the jobs already ran, so a failed audit write
    // must not turn a completed run into an error. No actor — the cron
    // secret is the authentication, and it is never logged.
    await (deps.audit ??
      (async (run: EnquiryEmailJobSummary) =>
        writeAuditLogBestEffort(getDb(), {
          actorUserId: null,
          action: "ENQUIRY_EMAIL_JOBS_PROCESS_CRON",
          entityType: "ENQUIRY_EMAIL_JOB",
          entityId: null,
          metadata: summaryCounts(run),
        })))(summary);
    await (deps.alert ?? alertOnEmailJobsAttention)(summary);
    return res.json({
      summary: summaryCounts(summary),
      notice: "ACCEPTED means provider acceptance, not inbox delivery.",
    });
  } catch (e) {
    return next(e);
  }
}

router.get("/admin/enquiry-email-jobs/process-cron", (request, res, next) =>
  handleEnquiryEmailJobsCron(request, res, next),
);
export default router;
