import assert from "node:assert/strict";
import test from "node:test";
import { isValidCronSecret } from "./rate-limit-maintenance";

// Prompt J Run 4 (C3/N5): the prune cron endpoint is secret-guarded so
// a public caller cannot make the API delete its own session/token rows
// (a denial-of-service on every user) and cannot use the endpoint as an
// oracle. The guard is timing-safe and fail-closed: no configured secret
// and a wrong secret answer the same way.
test("the prune cron secret guard accepts only the configured secret", () => {
  const requestWith = (headers: Record<string, string>) => ({
    get(name: string) {
      return headers[name.toLowerCase()] ?? undefined;
    },
  });
  const env = process.env;
  const original = env.RENOVA_CRON_SECRET;
  const originalVercel = env.CRON_SECRET;
  delete env.RENOVA_CRON_SECRET;
  delete env.CRON_SECRET;
  try {
    // Nothing configured: every caller is refused.
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "anything" }) as never,
      ),
      false,
    );
    env.RENOVA_CRON_SECRET = "cron-secret-1-0123456789abcdefghij";
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "cron-secret-1-0123456789abcdefghij" }) as never,
      ),
      true,
    );
    assert.equal(
      isValidCronSecret(
        requestWith({ authorization: "Bearer cron-secret-1-0123456789abcdefghij" }) as never,
      ),
      true,
    );
    // A wrong secret, a wrong scheme and a near-miss are all refused.
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "cron-secret-2-0123456789abcdefghij" }) as never,
      ),
      false,
    );
    assert.equal(
      isValidCronSecret(
        requestWith({ authorization: "cron-secret-1-0123456789abcdefghij" }) as never,
      ),
      false,
    );
    assert.equal(
      isValidCronSecret(requestWith({}) as never),
      false,
    );
    // A configured secret shorter than 32 chars fails closed.
    env.RENOVA_CRON_SECRET = "short-secret";
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "short-secret" }) as never,
      ),
      false,
    );
    delete env.RENOVA_CRON_SECRET;
    // Vercel's CRON_SECRET is the fallback when no RENOVA_CRON_SECRET
    // is set (Vercel sets CRON_SECRET itself on the api-server project).
    delete env.RENOVA_CRON_SECRET;
    env.CRON_SECRET = "vercel-cron-secret-0123456789abcdef";
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "vercel-cron-secret-0123456789abcdef" }) as never,
      ),
      true,
    );
    assert.equal(
      isValidCronSecret(
        requestWith({ "x-renova-cron-secret": "cron-secret-1-0123456789abcdefghij" }) as never,
      ),
      false,
    );
  } finally {
    if (original === undefined) delete env.RENOVA_CRON_SECRET;
    else env.RENOVA_CRON_SECRET = original;
    if (originalVercel === undefined) delete env.CRON_SECRET;
    else env.CRON_SECRET = originalVercel;
  }
});
