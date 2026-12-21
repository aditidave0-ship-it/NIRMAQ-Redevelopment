import assert from "node:assert/strict";
import test from "node:test";
import emailJobsRouter, {
  alertOnEmailJobsAttention,
  buildEnquiryEmailJobStatusCounts,
  handleEnquiryEmailJobsCron,
} from "./email-jobs";
import { isValidCronSecret } from "./rate-limit-maintenance";

// Audit 2026-12-20 (email): the cron retry endpoint reuses the existing
// timing-safe, fail-closed cron secret guard. Unconfigured and wrong
// secrets answer identically and process nothing; the right secret runs
// one bounded batch and audit-logs it. No real email is sent here.

function routeMethods(router: unknown) {
  return (
    router as {
      stack: Array<{
        route?: { path: string; methods: Record<string, boolean> };
      }>;
    }
  ).stack
    .filter((layer) => layer.route)
    .map(
      (layer) =>
        `${Object.keys(layer.route!.methods)[0].toUpperCase()} ${layer.route!.path}`,
    );
}

function mockResponse() {
  const result: { statusCode: number; body: unknown } = {
    statusCode: 200,
    body: undefined,
  };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return {
        json(body: unknown) {
          result.body = body;
          return body;
        },
      };
    },
    json(body: unknown) {
      result.body = body;
      return body;
    },
  };
  return { res, result };
}

const requestWith = (headers: Record<string, string>) => ({
  get(name: string) {
    return headers[name.toLowerCase()] ?? undefined;
  },
});

test("email job routes include the secret-guarded cron retry endpoint", () => {
  const routes = routeMethods(emailJobsRouter);
  assert.equal(routes.includes("GET /admin/enquiry-email-jobs"), true);
  assert.equal(routes.includes("POST /admin/enquiry-email-jobs/process"), true);
  assert.equal(
    routes.includes("GET /admin/enquiry-email-jobs/process-cron"),
    true,
  );
});

test("cron auth rejects unconfigured and wrong secrets identically and processes nothing", async () => {
  let processed = 0;
  const deps = {
    processJobs: async () => {
      processed += 1;
      throw new Error("must not run");
    },
    audit: async () => {},
  };
  const bodies: unknown[] = [];
  // Nothing configured: even a presented secret is refused.
  for (const env of [
    {},
    { RENOVA_CRON_SECRET: "TEST-ONLY-cron-secret-0123456789abcdef" },
  ] as Array<Record<string, string>>) {
    const { res, result } = mockResponse();
    await handleEnquiryEmailJobsCron(
      requestWith({ authorization: "Bearer wrong-secret" }),
      res,
      (error) => {
        throw error;
      },
      {
        ...deps,
        isValidSecret: (request) =>
          isValidCronSecret(request, env as NodeJS.ProcessEnv),
      },
    );
    assert.equal(result.statusCode, 503);
    bodies.push(result.body);
  }
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(processed, 0);
});

test("cron auth accepts the configured secret, runs one batch and audit-logs the summary", async () => {
  const env = { RENOVA_CRON_SECRET: "TEST-ONLY-cron-secret-0123456789abcdef" };
  let audited: unknown;
  const { res, result } = mockResponse();
  await handleEnquiryEmailJobsCron(
    requestWith({ authorization: "Bearer TEST-ONLY-cron-secret-0123456789abcdef" }),
    res,
    (error) => {
      throw error;
    },
    {
      isValidSecret: (request) =>
        isValidCronSecret(request, env as NodeJS.ProcessEnv),
      processJobs: async () => ({
        processed: 3,
        accepted: 2,
        retry: 1,
        notConfigured: 0,
        manualReview: 0,
        jobs: [],
      }),
      audit: async (summary) => {
        audited = summary;
      },
    },
  );
  assert.equal(result.statusCode, 200);
  assert.deepEqual((result.body as { summary: unknown }).summary, {
    processed: 3,
    accepted: 2,
    retry: 1,
    notConfigured: 0,
    manualReview: 0,
  });
  assert.match(
    (result.body as { notice: string }).notice,
    /not inbox delivery/,
  );
  assert.equal((audited as { processed: number }).processed, 3);
});

test("status counts default every known status to zero", () => {
  assert.deepEqual(
    buildEnquiryEmailJobStatusCounts([
      { status: "QUEUED", value: 2 },
      { status: "NOT_CONFIGURED", value: 5 },
      { status: "UNKNOWN", value: 9 },
    ]),
    {
      QUEUED: 2,
      ACCEPTED: 0,
      NOT_CONFIGURED: 5,
      RETRY: 0,
      MANUAL_REVIEW: 0,
    },
  );
});

test("email-job alert fires only when a run needs human attention", async () => {
  const seen: unknown[] = [];
  const alert = async (event: string, details: unknown) => {
    seen.push({ event, details });
    return { sent: true, reason: "sent" as const };
  };
  const base = {
    processed: 2,
    accepted: 2,
    retry: 0,
    notConfigured: 0,
    manualReview: 0,
    jobs: [],
  };
  await alertOnEmailJobsAttention(base, alert as never);
  assert.equal(seen.length, 0);
  await alertOnEmailJobsAttention(
    { ...base, processed: 3, accepted: 1, manualReview: 1, notConfigured: 1 },
    alert as never,
  );
  assert.deepEqual(seen, [
    {
      event: "enquiry_email_jobs_attention",
      details: {
        processed: 3,
        accepted: 1,
        retry: 0,
        notConfigured: 1,
        manualReview: 1,
      },
    },
  ]);
});

test("cron run passes its summary to the alert hook", async () => {
  const env = { RENOVA_CRON_SECRET: "TEST-ONLY-cron-secret-0123456789abcdef" };
  let alerted: unknown;
  const { res, result } = mockResponse();
  await handleEnquiryEmailJobsCron(
    requestWith({ authorization: "Bearer TEST-ONLY-cron-secret-0123456789abcdef" }),
    res,
    (error) => {
      throw error;
    },
    {
      isValidSecret: (request) =>
        isValidCronSecret(request, env as NodeJS.ProcessEnv),
      processJobs: async () => ({
        processed: 1,
        accepted: 0,
        retry: 0,
        notConfigured: 0,
        manualReview: 1,
        jobs: [],
      }),
      audit: async () => {},
      alert: async (summary) => {
        alerted = summary;
      },
    },
  );
  assert.equal(result.statusCode, 200);
  assert.equal((alerted as { manualReview: number }).manualReview, 1);
});
