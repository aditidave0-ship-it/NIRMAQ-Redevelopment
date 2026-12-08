import { Router, type IRouter } from "express";
import { enquiryEmailJobs } from "@workspace/db";
import { getDb, requireAuth, requireRole } from "../lib/session";
import { writeAuditLogBestEffort } from "../lib/audit";
import { processEnquiryEmailJobs } from "../lib/enquiry-email-jobs";
const router: IRouter = Router();
router.get(
  "/admin/enquiry-email-jobs",
  requireAuth(),
  requireRole("ADMIN"),
  async (_req, res, next) => {
    try {
      return res.json({
        jobs: await getDb()
          .select({
            id: enquiryEmailJobs.id,
            enquiryId: enquiryEmailJobs.enquiryId,
            kind: enquiryEmailJobs.kind,
            status: enquiryEmailJobs.status,
            attemptCount: enquiryEmailJobs.attemptCount,
            nextAttemptAt: enquiryEmailJobs.nextAttemptAt,
            createdAt: enquiryEmailJobs.createdAt,
            updatedAt: enquiryEmailJobs.updatedAt,
          })
          .from(enquiryEmailJobs)
          .limit(100),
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
      const jobs = await processEnquiryEmailJobs();
      // Prompt J Run 3 (audit trail) — who triggered a send run is now
      // on the record. Best-effort: the jobs already ran, so a failed
      // audit write must not turn a completed run into an error.
      await writeAuditLogBestEffort(getDb(), {
        actorUserId: _req.auth!.userId,
        action: "ENQUIRY_EMAIL_JOBS_PROCESS",
        entityType: "ENQUIRY_EMAIL_JOB",
        entityId: null,
        metadata: { processed: jobs.length },
      });
      return res.json({
        jobs,
        notice: "ACCEPTED means provider acceptance, not inbox delivery.",
      });
    } catch (e) {
      return next(e);
    }
  },
);
export default router;
