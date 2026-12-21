import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import authRouter, { PASSWORD_MIN_LENGTH } from "./auth";
import app from "../renova-app";

test("the complete verification and password recovery API surface is registered", () => {
  const paths = new Set(
    (
      authRouter as unknown as { stack: Array<{ route?: { path: string } }> }
    ).stack
      .map((layer) => layer.route?.path)
      .filter((path): path is string => Boolean(path)),
  );
  for (const path of [
    "/auth/register",
    "/auth/verify-email",
    "/auth/resend-verification",
    "/auth/forgot-password",
    "/auth/reset-password",
    "/auth/login",
    "/auth/logout",
    "/auth/change-password",
    "/auth/sessions",
    "/auth/sessions/revoke-all",
    "/auth/me",
  ])
    assert.equal(paths.has(path), true, `${path} should be registered`);
});

test("a forced server error returns a generic message, never a stack trace", async () => {
  // Prompt H, Task 7.1: debug mode is off and error pages are generic.
  // The DB pool is created at module load (lib/db/src/index.ts), so the
  // dead-host DATABASE_URL must be set BEFORE the app is imported — this
  // test therefore runs the app in a child process with the env preset,
  // then forces a raw connection error through registration and records
  // the response. The child prints one JSON line: { status, body }.
  const { execFile } = await import("node:child_process");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const apiServerDirectory = new URL("../..", import.meta.url).pathname;
  const childCode = `
    import { createServer } from "node:http";
    import app from ${JSON.stringify(`${apiServerDirectory}src/renova-app.ts`)};
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const response = await fetch(
      "http://127.0.0.1:" + address.port + "/api/auth/register",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-renova-registration-test": "TEST-ONLY-local-registration",
        },
        body: JSON.stringify({
          email: "forced-error@example.invalid",
          password: "test-password-valid",
          displayName: "TEST ONLY forced error",
          participantType: "SOCIETY",
          organizationName: "TEST ONLY forced error",
          ageAttestation: true,
        }),
      },
    );
    console.log(JSON.stringify({ status: response.status, body: await response.json() }));
    server.close();
  `;
  // The child runs from a temp file (not -e: --input-type conflicts with
  // the tsx loader). It is deleted after the test.
  const folder = await mkdtemp(join(tmpdir(), "renova-forced-error-"));
  const childFile = join(folder, "server.mjs");
  await writeFile(childFile, childCode);
  let output: string;
  try {
    output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        ["--import", "tsx", childFile],
        {
          cwd: apiServerDirectory,
          env: {
            ...process.env,
            DATABASE_URL: "postgres://127.0.0.1:1/renova-test-unreachable",
            DATABASE_URL_UNPOOLED:
              "postgres://127.0.0.1:1/renova-test-unreachable",
            RENOVA_EMAIL_PROVIDER: "resend",
            RESEND_API_KEY: "TEST-ONLY-no-real-provider-key",
            RENOVA_REGISTRATION_TEST_TOKEN: "TEST-ONLY-local-registration",
            RENOVA_APP_URL: "https://qa.example.invalid",
            RENOVA_EMAIL_FROM: "TEST ONLY <no-mail@example.invalid>",
            // Registration issues the email OTP before touching the database.
            RENOVA_AUTH_TOKEN_SECRET:
              "TEST-ONLY-otp-secret-at-least-thirty-two-characters",
          },
          timeout: 30_000,
        },
        (error, stdout, stderr) => {
          if (error) reject(new Error(`forced-error server failed: ${stderr}`));
          else resolve(stdout.trim());
        },
      );
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  // The child also prints pino log lines to stdout, so take the one line
  // that is the JSON result (it starts with {"status":).
  const resultLine = output
    .split("\n")
    .find((line) => line.startsWith('{"status":'));
  assert.ok(resultLine, "forced-error server must print a JSON result line");
  const { status, body } = JSON.parse(resultLine) as {
    status: number;
    body: Record<string, unknown>;
  };
  assert.equal(status, 500);
  assert.equal(body.error, "Internal server error");
  assert.ok(body.requestId, "error body carries a request id");
  assert.equal("stack" in body, false);
});

// Prompt J Run 3 (B2) — the registration test bypass must refuse real
// production even with the correct token. The child runs the app with the
// given env and POSTs /api/auth/register with the test header; it prints
// one JSON line { status, body }. The two legs of
// isRealProductionEnvironment are pinned separately: VERCEL_ENV, and
// NODE_ENV + a live database pool (the dead-host DATABASE_URL creates a
// pool at import but is never connected, because the guard fires first).
async function registerInChildProcess(
  extraEnv: Record<string, string>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { execFile } = await import("node:child_process");
  const { mkdtemp, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const apiServerDirectory = new URL("../..", import.meta.url).pathname;
  const childCode = `
    import { createServer } from "node:http";
    import app from ${JSON.stringify(`${apiServerDirectory}src/renova-app.ts`)};
    const server = createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const response = await fetch(
      "http://127.0.0.1:" + address.port + "/api/auth/register",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-renova-registration-test": "TEST-ONLY-local-registration",
        },
        body: JSON.stringify({
          email: "b2-guard@example.invalid",
          password: "test-password-valid",
          displayName: "TEST ONLY b2 guard",
          participantType: "SOCIETY",
          organizationName: "TEST ONLY b2 guard",
          ageAttestation: true,
        }),
      },
    );
    console.log(JSON.stringify({ status: response.status, body: await response.json() }));
    server.close();
  `;
  const folder = await mkdtemp(join(tmpdir(), "renova-b2-guard-"));
  const childFile = join(folder, "server.mjs");
  await writeFile(childFile, childCode);
  let output: string;
  try {
    output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        ["--import", "tsx", childFile],
        {
          cwd: apiServerDirectory,
          env: { ...process.env, ...extraEnv },
          timeout: 30_000,
        },
        (error, stdout, stderr) => {
          if (error) reject(new Error(`b2-guard server failed: ${stderr}`));
          else resolve(stdout.trim());
        },
      );
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  // The child also prints pino log lines to stdout, so take the one line
  // that is the JSON result (it starts with {"status":).
  const resultLine = output
    .split("\n")
    .find((line) => line.startsWith('{"status":'));
  assert.ok(resultLine, "b2-guard server must print a JSON result line");
  return JSON.parse(resultLine) as {
    status: number;
    body: Record<string, unknown>;
  };
}

test("B2: registration test bypass is refused on Vercel production even with the correct token", async () => {
  const { status, body } = await registerInChildProcess({
    NODE_ENV: "test",
    VERCEL_ENV: "production",
    DATABASE_URL: "",
    RENOVA_REGISTRATION_TEST_TOKEN: "TEST-ONLY-local-registration",
  });
  assert.equal(status, 503);
  assert.deepEqual(body, { error: "Registration is not open yet" });
});

test("B2: production predicate — NODE_ENV alone does not refuse, a live pool does", async () => {
  // Pinned directly, not over HTTP: a live HTTP check against a dead-host
  // DATABASE_URL never reaches the register route — the pre-route standard
  // rate limiter fails loudly first (lib/standard-rate-limit.ts). The
  // VERCEL_ENV leg above is the end-to-end pin; this is the truth table
  // for the other leg.
  const { isRealProductionEnvironment } = await import("./auth");
  // Deployed production (Vercel) refuses with or without a pool.
  assert.equal(
    isRealProductionEnvironment({ VERCEL_ENV: "production" }, false),
    true,
  );
  assert.equal(
    isRealProductionEnvironment({ VERCEL_ENV: "production" }, true),
    true,
  );
  // NODE_ENV=production + a live pool refuses (real self-hosted production).
  assert.equal(
    isRealProductionEnvironment({ NODE_ENV: "production" }, true),
    true,
  );
  // NODE_ENV=production against the isolated in-memory test database
  // (pool is null there) does NOT refuse — that is the integration suites'
  // deliberate setup (NODE_ENV=production tests production-labelled secure
  // cookies against PGlite). Without a pool the API cannot write anyway.
  assert.equal(
    isRealProductionEnvironment({ NODE_ENV: "production" }, false),
    false,
  );
  // Anything else does not refuse.
  assert.equal(isRealProductionEnvironment({ NODE_ENV: "test" }, true), false);
  assert.equal(isRealProductionEnvironment({}, false), false);
});

test("an oversized request body is rejected generically, not with a stack trace", async () => {
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Over the 256kb JSON body limit (renova-app.ts), so express.json
        // rejects the request with 413 before any route runs.
        body: JSON.stringify({ padding: "x".repeat(300_000) }),
      },
    );
    assert.equal(response.status, 413);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.error, "Request body is too large");
    assert.ok(body.requestId, "error body carries a request id");
    assert.equal("stack" in body, false);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("CORS allows only the origins in CORS_ORIGINS, with credentials", async () => {
  // Prompt H, Task 9.1. The allow-list is evaluated per request, so the
  // test can set it. A listed origin gets Access-Control-Allow-Origin +
  // credentials; an unlisted origin gets no CORS headers at all (no `*`,
  // no reflected Origin); with CORS_ORIGINS empty, nothing is allowed.
  const previous = process.env.CORS_ORIGINS;
  process.env.CORS_ORIGINS = "https://qa.example.invalid";
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}/api/healthz`;
    const listed = await fetch(base, {
      headers: { Origin: "https://qa.example.invalid" },
    });
    assert.equal(listed.status, 200);
    assert.equal(
      listed.headers.get("access-control-allow-origin"),
      "https://qa.example.invalid",
    );
    assert.equal(
      listed.headers.get("access-control-allow-credentials"),
      "true",
    );
    const unlisted = await fetch(base, {
      headers: { Origin: "https://evil.example.invalid" },
    });
    assert.equal(unlisted.status, 200);
    assert.equal(unlisted.headers.get("access-control-allow-origin"), null);
    assert.equal(
      unlisted.headers.get("access-control-allow-credentials"),
      null,
    );
    delete process.env.CORS_ORIGINS;
    const closed = await fetch(base, {
      headers: { Origin: "https://qa.example.invalid" },
    });
    assert.equal(closed.status, 200);
    assert.equal(closed.headers.get("access-control-allow-origin"), null);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    if (previous === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = previous;
  }
});

test("API responses carry the security headers", async () => {
  // Prompt H, Task 9.2: Strict-Transport-Security, nosniff, DENY,
  // Referrer-Policy and a restrictive CSP on every /api response.
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/healthz`,
    );
    assert.equal(response.status, 200);
    assert.equal(
      response.headers.get("strict-transport-security"),
      "max-age=31536000; includeSubDomains",
    );
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("x-frame-options"), "DENY");
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(
      response.headers.get("content-security-policy"),
      "default-src 'none'; frame-ancestors 'none'",
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
});

test("public registration stays closed without both release flags", async () => {
  const previousOpen = process.env.RENOVA_REGISTRATION_OPEN;
  const previousApproved = process.env.RENOVA_BETA_RELEASE_APPROVED;
  const previousProvider = process.env.RENOVA_EMAIL_PROVIDER;
  delete process.env.RENOVA_REGISTRATION_OPEN;
  delete process.env.RENOVA_BETA_RELEASE_APPROVED;
  delete process.env.RENOVA_EMAIL_PROVIDER;
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const response = await fetch(
      `http://127.0.0.1:${address.port}/api/auth/register`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      error: "Registration is not open yet",
    });
    const forgotResponse = await fetch(
      `http://127.0.0.1:${address.port}/api/auth/forgot-password`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "release-check@example.invalid" }),
      },
    );
    assert.equal(forgotResponse.status, 503);
    const forgotBody = (await forgotResponse.json()) as Record<string, unknown>;
    assert.equal(
      forgotBody.error,
      "Account email verification is not configured yet",
    );
    assert.ok(forgotBody.requestId, "error body carries a request id");
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    if (previousOpen === undefined) delete process.env.RENOVA_REGISTRATION_OPEN;
    else process.env.RENOVA_REGISTRATION_OPEN = previousOpen;
    if (previousApproved === undefined)
      delete process.env.RENOVA_BETA_RELEASE_APPROVED;
    else process.env.RENOVA_BETA_RELEASE_APPROVED = previousApproved;
    if (previousProvider === undefined)
      delete process.env.RENOVA_EMAIL_PROVIDER;
    else process.env.RENOVA_EMAIL_PROVIDER = previousProvider;
  }
});

// Security audit 2026-12-21: password floor raised to 12.
test("password floor is 12 characters", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 12);
});
