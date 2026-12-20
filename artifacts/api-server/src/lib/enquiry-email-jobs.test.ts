import assert from "node:assert/strict";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import {
  enquiries,
  enquiryEmailJobs,
  type AppDb,
} from "@workspace/db";
import type { EmailMessage, EmailProvider } from "./email";
import {
  processEnquiryEmailJobs,
  processEnquiryEmailJobsWithSummary,
  resolveEnquiryEmailJobBatchLimit,
} from "./enquiry-email-jobs";

// Audit 2026-12-20 (email): processor behaviour against an isolated
// PGlite database with a fake provider. No real email is ever sent;
// ACCEPTED here is fake-provider acceptance, not inbox delivery.

const validEnv = {
  NODE_ENV: "production",
  RENOVA_EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "TEST-ONLY-no-real-provider-key",
  RENOVA_EMAIL_FROM: "NIRMAQ <info@example.invalid>",
  RENOVA_APP_URL: "https://example.invalid",
  RENOVA_PRODUCT_NAME: "NIRMAQ",
  RENOVA_ADMIN_ENQUIRY_EMAIL: "info@example.invalid",
};

async function setup() {
  const engine = new PGlite();
  await engine.exec(`
    CREATE TABLE enquiries (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      reference varchar(40) NOT NULL UNIQUE,
      name varchar(160) NOT NULL,
      organization_name varchar(220) NOT NULL,
      email varchar(320) NOT NULL,
      phone varchar(40) NOT NULL,
      city varchar(160) NOT NULL,
      actor_type varchar(80) NOT NULL,
      experience_years integer,
      message text NOT NULL,
      source varchar(80) NOT NULL DEFAULT 'WEBSITE',
      status varchar(40) NOT NULL DEFAULT 'NEW',
      assigned_to_user_id uuid,
      closed_at timestamptz,
      request_fingerprint varchar(64) NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE enquiry_email_jobs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      enquiry_id uuid NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
      kind varchar(24) NOT NULL,
      status varchar(32) NOT NULL DEFAULT 'QUEUED',
      attempt_count integer NOT NULL DEFAULT 0,
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      provider_message_id varchar(160),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (enquiry_id, kind)
    );
  `);
  const db = drizzle(engine) as unknown as AppDb;
  let sequence = 0;
  const addJob = async (
    overrides: Partial<typeof enquiryEmailJobs.$inferInsert> = {},
  ) => {
    sequence += 1;
    const [enquiry] = await db
      .insert(enquiries)
      .values({
        reference: `REQ-TEST-${sequence}`,
        name: "Society Contact",
        organizationName: "Example Society",
        email: "contact@example.invalid",
        phone: "+91 90000 00000",
        city: "Mumbai",
        actorType: "Housing Society",
        message: "TEST ONLY enquiry",
        requestFingerprint: `test-fingerprint-${sequence}`,
      })
      .returning({ id: enquiries.id });
    const [job] = await db
      .insert(enquiryEmailJobs)
      .values({
        enquiryId: enquiry.id,
        kind: "ACKNOWLEDGEMENT",
        nextAttemptAt: new Date(Date.now() - 1000),
        ...overrides,
      })
      .returning();
    return job;
  };
  const readJob = async (id: string) => {
    const [job] = await db
      .select()
      .from(enquiryEmailJobs)
      .where(eq(enquiryEmailJobs.id, id));
    return job;
  };
  return { engine, db, addJob, readJob };
}

function fakeProvider(
  behaviour: (call: number) => Promise<{ providerMessageId: string }>,
) {
  const calls: EmailMessage[] = [];
  const provider: EmailProvider = {
    async send(message) {
      calls.push(message);
      const { providerMessageId } = await behaviour(calls.length);
      return { status: "ACCEPTED", provider: "fake", providerMessageId };
    },
  };
  return { provider, calls };
}

test("missing credentials mark NOT_CONFIGURED without consuming an attempt or calling the provider", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const job = await addJob();
    const { provider, calls } = fakeProvider(async () => ({
      providerMessageId: "fake-1",
    }));
    const summary = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: {},
      provider,
    });
    assert.equal(summary.notConfigured, 1);
    assert.equal(summary.processed, 1);
    assert.equal(calls.length, 0);
    const stored = await readJob(job.id);
    assert.equal(stored.status, "NOT_CONFIGURED");
    assert.equal(stored.attemptCount, 0);
  } finally {
    await engine.close();
  }
});

test("an invalid sender marks NOT_CONFIGURED without consuming an attempt", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const job = await addJob();
    const { provider, calls } = fakeProvider(async () => ({
      providerMessageId: "fake-1",
    }));
    const summary = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: { ...validEnv, RENOVA_EMAIL_FROM: "not-an-address" },
      provider,
    });
    assert.equal(summary.notConfigured, 1);
    assert.equal(calls.length, 0);
    const stored = await readJob(job.id);
    assert.equal(stored.status, "NOT_CONFIGURED");
    assert.equal(stored.attemptCount, 0);
  } finally {
    await engine.close();
  }
});

test("provider rejection marks RETRY with backoff, then a later success is ACCEPTED with the provider message id", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const job = await addJob();
    const { provider, calls } = fakeProvider(async (call) => {
      if (call === 1) throw new Error("TEST ONLY provider rejection");
      return { providerMessageId: "fake-message-2" };
    });
    const before = Date.now();
    const first = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: validEnv,
      provider,
    });
    assert.equal(first.retry, 1);
    let stored = await readJob(job.id);
    assert.equal(stored.status, "RETRY");
    assert.equal(stored.attemptCount, 1);
    assert.ok(
      stored.nextAttemptAt.getTime() >= before + 50_000,
      "first retry backs off by about a minute",
    );
    // Make the retry due, then the fake provider accepts.
    await db
      .update(enquiryEmailJobs)
      .set({ nextAttemptAt: new Date(Date.now() - 1000) })
      .where(eq(enquiryEmailJobs.id, job.id));
    const second = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: validEnv,
      provider,
    });
    assert.equal(second.accepted, 1);
    stored = await readJob(job.id);
    assert.equal(stored.status, "ACCEPTED");
    assert.equal(stored.providerMessageId, "fake-message-2");
    assert.equal(stored.attemptCount, 2);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].idempotencyKey, `enquiry-${job.id}`);
    assert.equal(calls[1].idempotencyKey, `enquiry-${job.id}`);
  } finally {
    await engine.close();
  }
});

test("duplicate and concurrent processing send only once", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const job = await addJob();
    const { provider, calls } = fakeProvider(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { providerMessageId: "fake-message-1" };
    });
    await Promise.all([
      processEnquiryEmailJobsWithSummary(undefined, {
        db,
        env: validEnv,
        provider,
      }),
      processEnquiryEmailJobsWithSummary(undefined, {
        db,
        env: validEnv,
        provider,
      }),
    ]);
    // A later duplicate run also sends nothing: the job is ACCEPTED.
    await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: validEnv,
      provider,
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].idempotencyKey, `enquiry-${job.id}`);
    const stored = await readJob(job.id);
    assert.equal(stored.status, "ACCEPTED");
    assert.equal(stored.attemptCount, 1);
  } finally {
    await engine.close();
  }
});

test("the batch is bounded and oldest-due first, and the array wrapper is preserved", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const now = Date.now();
    const newest = await addJob({ nextAttemptAt: new Date(now - 1000) });
    const oldest = await addJob({ nextAttemptAt: new Date(now - 3000) });
    const middle = await addJob({ nextAttemptAt: new Date(now - 2000) });
    const { provider, calls } = fakeProvider(async () => ({
      providerMessageId: "fake-message",
    }));
    const summary = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: validEnv,
      provider,
      limit: 2,
    });
    assert.equal(summary.processed, 2);
    assert.equal(summary.accepted, 2);
    assert.equal((await readJob(oldest.id)).status, "ACCEPTED");
    assert.equal((await readJob(middle.id)).status, "ACCEPTED");
    assert.equal((await readJob(newest.id)).status, "QUEUED");
    const jobs = await processEnquiryEmailJobs(undefined, {
      db,
      env: validEnv,
      provider,
    });
    assert.ok(Array.isArray(jobs));
    assert.equal((await readJob(newest.id)).status, "ACCEPTED");
    assert.equal(calls.length, 3);
  } finally {
    await engine.close();
  }
});

test("exhausted attempts go to MANUAL_REVIEW without another send", async () => {
  const { engine, db, addJob, readJob } = await setup();
  try {
    const job = await addJob({ status: "RETRY", attemptCount: 5 });
    const { provider, calls } = fakeProvider(async () => ({
      providerMessageId: "fake-1",
    }));
    const summary = await processEnquiryEmailJobsWithSummary(undefined, {
      db,
      env: validEnv,
      provider,
    });
    assert.equal(summary.manualReview, 1);
    assert.equal(calls.length, 0);
    assert.equal((await readJob(job.id)).status, "MANUAL_REVIEW");
  } finally {
    await engine.close();
  }
});

test("batch limit defaults to 10 and clamps to 1..25", () => {
  assert.equal(resolveEnquiryEmailJobBatchLimit(undefined), 10);
  assert.equal(resolveEnquiryEmailJobBatchLimit(Number.NaN), 10);
  assert.equal(resolveEnquiryEmailJobBatchLimit(0), 1);
  assert.equal(resolveEnquiryEmailJobBatchLimit(100), 25);
  assert.equal(resolveEnquiryEmailJobBatchLimit(7), 7);
});
