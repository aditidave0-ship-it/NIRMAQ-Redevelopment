import { Router, type IRouter } from "express";
import { HealthCheckResponse } from "@workspace/api-zod";
import { sql } from "drizzle-orm";
import { requireDb } from "@workspace/db";
import { logger } from "../lib/logger";
import { sendOperationalAlert } from "../lib/alerts";

const router: IRouter = Router();

export const requiredSchemaColumns = [
  ["users", "email_verified_at"],
  ["users", "credential_version"],
  ["auth_sessions", "credential_version"],
  ["auth_tokens", "failed_attempts"],
  ["auth_rate_limits", "id"],
  ["enquiries", "assigned_to_user_id"],
  ["enquiry_email_jobs", "id"],
  ["organizations", "id"],
  ["organization_members", "id"],
  ["auth_sessions", "id"],
  ["auth_tokens", "id"],
  ["enquiries", "id"],
  ["societies", "number_buildings"],
  ["developer_profiles", "id"],
  ["pmc_profiles", "id"],
  ["professional_profiles", "id"],
  ["redevelopment_opportunities", "id"],
  ["opportunity_interests", "review_status"],
  ["feasibility_requests", "status"],
  ["feasibility_property_data", "id"],
  ["feasibility_documents", "id"],
  ["feasibility_assessments", "id"],
  ["feasibility_assumptions", "id"],
  ["feasibility_status_history", "id"],
  ["audit_logs", "id"],
] as const;

router.get("/healthz", (_req, res) => {
  const data = HealthCheckResponse.parse({ status: "ok" });
  res.json(data);
});

// Security audit 2026-12-21 (H5): readiness was ~25 queries per probe
// with no cache, so unauthenticated probing amplified into DB load.
// Now: ONE information_schema query covering every required column,
// and the result (ready or not) is cached for 30s with single-flight
// coalescing, so probe floods cost at most one query per 30s per
// instance. Semantics are unchanged: ready only when the DB answers
// and every required column exists.
export const READINESS_CACHE_MS = 30_000;
let readinessCache: { at: number; ready: boolean } | null = null;
let readinessInFlight: Promise<boolean> | null = null;

export function resetReadinessCacheForTests(): void {
  readinessCache = null;
  readinessInFlight = null;
}

async function probeReadiness(): Promise<boolean> {
  const database = requireDb();
  const pairs = sql.join(
    requiredSchemaColumns.map(
      ([table, column]) => sql`(${table}, ${column})`,
    ),
    sql`, `,
  );
  const result = await database.execute(
    sql`select count(*)::int as found from information_schema.columns
        where table_schema = current_schema()
          and (table_name, column_name) in (${pairs})`,
  );
  const rows = (
    Array.isArray(result)
      ? result
      : ((result as { rows?: unknown[] }).rows ?? [])
  ) as Array<{ found?: unknown }>;
  return Number(rows[0]?.found ?? 0) >= requiredSchemaColumns.length;
}

export async function checkReadiness(
  now = Date.now(),
): Promise<{ ready: boolean; fresh: boolean }> {
  if (readinessCache && now - readinessCache.at < READINESS_CACHE_MS)
    return { ready: readinessCache.ready, fresh: false };
  if (!readinessInFlight) {
    readinessInFlight = probeReadiness()
      .then((ready) => {
        readinessCache = { at: Date.now(), ready };
        return ready;
      })
      .catch((error: unknown) => {
        readinessCache = { at: Date.now(), ready: false };
        logger.warn(
          { errName: (error as Error)?.name },
          "Readiness check failed; database is not ready",
        );
        return false;
      })
      .finally(() => {
        readinessInFlight = null;
      });
  }
  return { ready: await readinessInFlight, fresh: true };
}

router.get("/readyz", async (_req, res) => {
  const { ready, fresh } = await checkReadiness();
  if (ready) {
    res.json({ status: "ready" });
    return;
  }
  if (fresh) {
    // Optional owner alert webhook, default OFF and throttled per
    // instance (lib/alerts.ts). Awaited only on a fresh failing probe
    // and time-bounded there; it never throws into the probe.
    await sendOperationalAlert("readyz_failed", {
      check: "readyz",
      status: 503,
    });
  }
  res
    .status(503)
    .json({ status: "unavailable", error: "Database is not ready" });
});

export default router;
