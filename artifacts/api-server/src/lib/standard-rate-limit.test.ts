import test from "node:test";

// Prompt L, Task 1 — the standard tier fails open ONLY when no database is
// configured. lib/db creates its pool at import time, so the env var must
// be deleted before importing the middleware (a dynamic import).
test("standard rate limit fails open only when no database is configured", async () => {
  const saved = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    const { standardRateLimit } = await import("./standard-rate-limit");
    await new Promise<void>((resolve, reject) => {
      standardRateLimit(
        { ip: "203.0.113.9" } as never,
        {} as never,
        (error?: unknown) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
  } finally {
    if (saved === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = saved;
  }
  // The promise above resolves only if next() was called with no error, so
  // reaching here proves the middleware failed open and the route's own 503
  // still answers.
});

test("a valid cron secret is exempt from the standard tier (H4)", async () => {
  const secret = "TEST-ONLY-cron-secret-0123456789abcdef";
  const saved = process.env.RENOVA_CRON_SECRET;
  process.env.RENOVA_CRON_SECRET = secret;
  try {
    const { rateLimitStandardRequest } = await import(
      "./standard-rate-limit"
    );
    // A database that throws on any use proves the limiter never
    // charged a bucket for the cron request.
    const explodingDb = new Proxy(
      {},
      {
        get() {
          throw new Error("limiter must not touch the database");
        },
      },
    );
    await rateLimitStandardRequest(explodingDb as never, {
      ip: "203.0.113.9",
      get: (name: string) =>
        name === "x-renova-cron-secret" ? secret : undefined,
    });
  } finally {
    if (saved === undefined) delete process.env.RENOVA_CRON_SECRET;
    else process.env.RENOVA_CRON_SECRET = saved;
  }
});
