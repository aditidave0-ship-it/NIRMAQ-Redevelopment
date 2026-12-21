import assert from "node:assert/strict";
import test from "node:test";
import {
  SESSION_COOKIE,
  clearSession,
  hashPassword,
  readSession,
  requireRole,
  sessionCookieSecure,
  verifyPassword,
  verifyPasswordDummy,
} from "./session";

test("password hashes are salted and verify only the original password", () => {
  const first = hashPassword("correct horse battery staple");
  const second = hashPassword("correct horse battery staple");
  assert.notEqual(first, second);
  assert.equal(verifyPassword("correct horse battery staple", first), true);
  assert.equal(verifyPassword("incorrect", first), false);
});

test("server role guards reject cross-role API access", () => {
  let statusCode = 0;
  let payload: unknown;
  let nextCalled = false;
  const response = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(body: unknown) {
      payload = body;
      return this;
    },
  };
  const guard = requireRole("SOCIETY");
  guard(
    { auth: { role: "DEVELOPER" } } as never,
    response as never,
    (() => {
      nextCalled = true;
    }) as never,
  );
  assert.equal(statusCode, 403);
  assert.deepEqual(payload, {
    error: "You do not have permission for this action",
  });
  assert.equal(nextCalled, false);
});

// Prompt J Run 4 (H3-4): cookie-parser with no secret parses a j:{...}
// cookie into an OBJECT, not a string — and hashing a non-string throws
// TypeError. A JSON session cookie must read as "no session" (null, so
// requireAuth answers 401), never throw — and logout must still clear
// the cookie instead of 500ing with the session and cookie alive. There
// is no bypass here: the throw used to happen before any DB lookup.
test("a JSON session cookie reads as no session instead of throwing", async () => {
  const jsonCookie = { parsed: "not-a-token" };
  const session = await readSession({
    cookies: { [SESSION_COOKIE]: jsonCookie },
  } as never);
  assert.equal(session, null);
});

test("logout with a JSON session cookie still clears the cookie", async () => {
  const cleared: Array<{ name: string; options: unknown }> = [];
  const response = {
    clearCookie(name: string, options: unknown) {
      cleared.push({ name, options });
    },
  };
  await clearSession(
    {
      cookies: { [SESSION_COOKIE]: { parsed: "not-a-token" } },
    } as never,
    response as never,
  );
  assert.equal(cleared.length, 1);
  assert.equal(cleared[0].name, SESSION_COOKIE);
});

test("session cookie is Secure unless explicit local development (M4)", () => {
  assert.equal(sessionCookieSecure({} as NodeJS.ProcessEnv), true);
  assert.equal(
    sessionCookieSecure({ NODE_ENV: "production" } as NodeJS.ProcessEnv),
    true,
  );
  assert.equal(
    sessionCookieSecure({
      NODE_ENV: "development",
      RENOVA_LOCAL_DEV: "true",
      VERCEL_ENV: "production",
    } as NodeJS.ProcessEnv),
    true,
  );
  assert.equal(
    sessionCookieSecure({ NODE_ENV: "development" } as NodeJS.ProcessEnv),
    false,
  );
  assert.equal(
    sessionCookieSecure({ RENOVA_LOCAL_DEV: "true" } as NodeJS.ProcessEnv),
    false,
  );
});

// Security audit 2026-12-21: ineligible logins pay the same scrypt
// cost as a wrong password (enumeration timing), and never match.
test("dummy password verification never matches", () => {
  assert.equal(verifyPasswordDummy("any-password-at-all"), false);
});
