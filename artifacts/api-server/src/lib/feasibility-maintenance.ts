import { and, asc, count, eq, gte, lt } from "drizzle-orm";
import {
  feasibilityDocuments,
  feasibilityRequests,
  feasibilityStatusHistory,
  requireDb,
} from "@workspace/db";
import { STALE_FEASIBILITY_DRAFT_DAYS } from "./feasibility-policy";

// Prompt J Run 2 follow-up, Task 11 (C4) — auto-close stale DRAFT
// feasibility requests.
//
// Why this exists: the open-request cap (MAX_OPEN_FEASIBILITY_REQUESTS_PER_
// SOCIETY in feasibility-policy.ts) counts DRAFTs as open, so an abandoned
// draft holds one of a society's 5 slots forever unless something closes
// it. This closes DRAFTs with no activity for STALE_FEASIBILITY_DRAFT_DAYS
// (30 days), one batch per run, each close in its own transaction with a
// row lock and a re-check, so a draft that became active after the batch
// was listed is never closed.
//
// What counts as activity: the request row's updatedAt (edits and status
// changes) and any document uploaded to the request since the cutoff.
// A draft that is only being edited in the society's head, with nothing
// saved, is abandoned by this definition — that is the point.
//
// Trigger: there is no cron/scheduler in this repo yet, so this is a
// function plus a manual trigger — POST /admin/feasibility/close-stale-
// drafts (ADMIN only, routes/feasibility.ts), following the
// /admin/enquiry-email-jobs/process pattern. Until a scheduler exists,
// schedule a daily call to that endpoint (for example a Vercel Cron
// hitting it with an admin session) or run this function from a
// maintenance script; the endpoint's response says how many it closed,
// so a daily run that keeps returning 0 is the healthy steady state.
// The history rows are recorded against the invoking admin
// (changedByUserId), with a note marking the closure automatic — there is
// no system user to attribute them to, and attributing them to the
// society would misstate who closed the request.

export type ClosedStaleFeasibilityDraft = {
  id: string;
  reference: string;
  societyId: string;
  closedAt: Date;
};

export async function closeStaleDraftFeasibilityRequests(options: {
  changedByUserId: string;
  olderThanDays?: number;
  now?: Date;
  limit?: number;
}): Promise<ClosedStaleFeasibilityDraft[]> {
  const database = requireDb();
  const olderThanDays = options.olderThanDays ?? STALE_FEASIBILITY_DRAFT_DAYS;
  const now = options.now ?? new Date();
  const limit = options.limit ?? 100;
  const cutoff = new Date(now.getTime() - olderThanDays * 24 * 60 * 60 * 1000);
  const stale = await database
    .select({
      id: feasibilityRequests.id,
      reference: feasibilityRequests.reference,
      societyId: feasibilityRequests.societyId,
    })
    .from(feasibilityRequests)
    .where(
      and(
        eq(feasibilityRequests.status, "DRAFT"),
        lt(feasibilityRequests.updatedAt, cutoff),
      ),
    )
    .orderBy(asc(feasibilityRequests.updatedAt))
    .limit(limit);
  const closed: ClosedStaleFeasibilityDraft[] = [];
  for (const candidate of stale) {
    const didClose = await database.transaction(async (tx) => {
      const [locked] = await tx
        .select()
        .from(feasibilityRequests)
        .where(eq(feasibilityRequests.id, candidate.id))
        .for("update");
      if (
        !locked ||
        locked.status !== "DRAFT" ||
        locked.updatedAt >= cutoff
      )
        return false;
      const [recentDocuments] = await tx
        .select({ value: count() })
        .from(feasibilityDocuments)
        .where(
          and(
            eq(feasibilityDocuments.requestId, candidate.id),
            gte(feasibilityDocuments.createdAt, cutoff),
          ),
        );
      if ((recentDocuments?.value ?? 0) > 0) return false;
      await tx
        .update(feasibilityRequests)
        .set({ status: "CLOSED", closedAt: now, updatedAt: now })
        .where(eq(feasibilityRequests.id, candidate.id));
      await tx.insert(feasibilityStatusHistory).values({
        requestId: candidate.id,
        fromStatus: "DRAFT",
        toStatus: "CLOSED",
        changedByUserId: options.changedByUserId,
        note: `Auto-closed: draft with no activity for ${olderThanDays} days.`,
      });
      return true;
    });
    if (didClose)
      closed.push({
        id: candidate.id,
        reference: candidate.reference,
        societyId: candidate.societyId,
        closedAt: now,
      });
  }
  return closed;
}
