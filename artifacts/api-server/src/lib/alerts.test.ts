import assert from "node:assert/strict";
import test from "node:test";
import {
  resetOperationalAlertThrottleForTests,
  sendOperationalAlert,
} from "./alerts";

// Monitoring/alerts gap (21 Dec 2026): the webhook hook is default OFF
// and must stay inert until the owner configures a receiver. These
// tests use a fake fetch only — no network, no real webhook.

function fakeFetch(status = 200) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: unknown, init: RequestInit) => {
    calls.push({ url: String(url), init });
    return { ok: status >= 200 && status < 300, status };
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

test("alerts are disabled (no network call) when the webhook URL is unset", async () => {
  resetOperationalAlertThrottleForTests();
  const { calls, fetchImpl } = fakeFetch();
  const result = await sendOperationalAlert(
    "readyz_failed",
    { check: "readyz", status: 503 },
    { env: {}, fetchImpl },
  );
  assert.deepEqual(result, { sent: false, reason: "disabled" });
  assert.equal(calls.length, 0);
});

test("non-https and credential-bearing webhook URLs are refused", async () => {
  resetOperationalAlertThrottleForTests();
  const { calls, fetchImpl } = fakeFetch();
  for (const bad of [
    "http://hooks.example.com/alert",
    "https://user:pass@hooks.example.com/alert",
    "not a url",
  ]) {
    const result = await sendOperationalAlert(
      "readyz_failed",
      {},
      { env: { RENOVA_ALERT_WEBHOOK_URL: bad }, fetchImpl },
    );
    assert.deepEqual(result, { sent: false, reason: "invalid_url" });
  }
  assert.equal(calls.length, 0);
});

test("configured webhook receives counts-only payload; secret goes in a header, never the body", async () => {
  resetOperationalAlertThrottleForTests();
  const { calls, fetchImpl } = fakeFetch();
  const result = await sendOperationalAlert(
    "enquiry_email_jobs_attention",
    { processed: 4, manualReview: 1, notConfigured: 2 },
    {
      env: {
        RENOVA_ALERT_WEBHOOK_URL: "https://hooks.example.com/nirmaq",
        RENOVA_ALERT_WEBHOOK_SECRET: "TEST-ONLY-secret",
      },
      fetchImpl,
      now: () => Date.parse("2026-12-21T00:00:00.000Z"),
    },
  );
  assert.deepEqual(result, { sent: true, reason: "sent" });
  assert.equal(calls.length, 1);
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers["x-nirmaq-alert-secret"], "TEST-ONLY-secret");
  // Redirects are refused so the secret header cannot leak cross-origin.
  assert.equal(calls[0].init.redirect, "error");
  const body = JSON.parse(String(calls[0].init.body)) as Record<
    string,
    unknown
  >;
  assert.equal(body.source, "nirmaq-api");
  assert.equal(body.event, "enquiry_email_jobs_attention");
  assert.equal(body.at, "2026-12-21T00:00:00.000Z");
  assert.deepEqual(body.details, {
    processed: 4,
    manualReview: 1,
    notConfigured: 2,
  });
  assert.equal(String(calls[0].init.body).includes("TEST-ONLY-secret"), false);
});

test("repeat alerts for the same event are throttled inside the window", async () => {
  resetOperationalAlertThrottleForTests();
  const { calls, fetchImpl } = fakeFetch();
  const env = { RENOVA_ALERT_WEBHOOK_URL: "https://hooks.example.com/nirmaq" };
  let now = 1_000_000;
  const options = { env, fetchImpl, now: () => now, throttleMs: 60_000 };
  assert.equal(
    (await sendOperationalAlert("readyz_failed", {}, options)).reason,
    "sent",
  );
  now += 30_000;
  assert.equal(
    (await sendOperationalAlert("readyz_failed", {}, options)).reason,
    "throttled",
  );
  // A different event is not blocked by the first event's window.
  assert.equal(
    (await sendOperationalAlert("enquiry_email_jobs_attention", {}, options))
      .reason,
    "sent",
  );
  now += 31_000;
  assert.equal(
    (await sendOperationalAlert("readyz_failed", {}, options)).reason,
    "sent",
  );
  assert.equal(calls.length, 3);
});

test("webhook failure or rejection never throws into the caller", async () => {
  resetOperationalAlertThrottleForTests();
  const env = { RENOVA_ALERT_WEBHOOK_URL: "https://hooks.example.com/nirmaq" };
  const rejecting = fakeFetch(500);
  assert.deepEqual(
    await sendOperationalAlert(
      "readyz_failed",
      {},
      { env, fetchImpl: rejecting.fetchImpl },
    ),
    { sent: false, reason: "failed" },
  );
  resetOperationalAlertThrottleForTests();
  const throwing = (async () => {
    throw new Error("network down");
  }) as unknown as typeof fetch;
  assert.deepEqual(
    await sendOperationalAlert("readyz_failed", {}, { env, fetchImpl: throwing }),
    { sent: false, reason: "failed" },
  );
});
