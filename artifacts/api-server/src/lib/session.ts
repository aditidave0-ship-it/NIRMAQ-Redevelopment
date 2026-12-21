import {
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import type { Request, Response, RequestHandler } from "express";
import { and, eq, gt } from "drizzle-orm";
import {
  requireDb,
  authSessions,
  organizationMembers,
  organizations,
  users,
  type AppDb,
} from "@workspace/db";

export const SESSION_COOKIE = "renova_session";

// Security audit 2026-12-21 (M4): session cookies are Secure by default
// in every environment. The only exception is explicit local
// development (NODE_ENV=development, or RENOVA_LOCAL_DEV=true) outside
// production — plain-http localhost cannot carry a Secure cookie.
// Production signals always win over the local-dev exception.
export function sessionCookieSecure(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.NODE_ENV === "production" || env.VERCEL_ENV === "production")
    return true;
  if (env.NODE_ENV === "development" || env.RENOVA_LOCAL_DEV === "true")
    return false;
  return true;
}
const SESSION_DAYS = 14;

export type AuthContext = {
  userId: string;
  email: string;
  displayName: string;
  role: "SOCIETY" | "DEVELOPER" | "PMC" | "PROFESSIONAL" | "ADMIN";
  organizationId: string | null;
};

// Prompt J Run 3 follow-up — scrypt cost raised to the OWASP minimum.
// The pinned parameters were exactly Node's defaults (N=16384, r=8, p=1),
// 8x cheaper than OWASP's headline minimum (N=2^17, r=8, p=1). New
// hashes use N=131072. N=2^17/r=8 needs ~128 MiB of derived-key memory
// and Node/OpenSSL refuses maxmem at exactly 128 MiB ("memory limit
// exceeded"), so maxmem allows 2x headroom (see scryptMaxmem). The
// same values are pinned in lib/db/scripts/provision-first-admin.mjs
// (ADMIN_PASSWORD_SCRYPT). Do NOT switch to Argon2id/bcrypt, and do NOT
// change the password floor here (it lives in routes/auth.ts; raised
// to 12 on 2026-12-21 with owner authorisation).
export const PASSWORD_SCRYPT = Object.freeze({
  N: 131072,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
  keyLength: 64,
});

// Legacy parameters (pre-Run-3, N=2^14). Hashes made at this cost still
// verify; a successful login re-hashes them at the current cost (see
// passwordHashNeedsRehash), so no user is locked out by the raise.
export const LEGACY_PASSWORD_SCRYPT = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
  keyLength: 64,
});

// Versioned stored format: `v1$N$r$p$salt$derived` (hex salt + derived
// key, `$`-separated so the parameters travel with the hash). A future
// cost raise needs no flag day: verify reads the recorded parameters and
// login re-hashes anything below the current cost. The pre-Run-3 format
// was `salt:derived` with no parameters; it still verifies via
// LEGACY_PASSWORD_SCRYPT.
export const PASSWORD_HASH_VERSION = "v1";

// OpenSSL refuses maxmem at exactly the derived-key memory
// (128 * N * r bytes), so allow 2x headroom. N=2^17/r=8 -> 256 MiB;
// N=2^14/r=8 -> 64 MiB (the legacy value).
function scryptMaxmem(N: number, r: number): number {
  return 128 * N * r * 2;
}

type ScryptParams = {
  N: number;
  r: number;
  p: number;
  maxmem: number;
  keyLength: number;
};

function parsePasswordHash(encoded: string): {
  params: ScryptParams;
  salt: string;
  stored: string;
} | null {
  const versioned = encoded.split("$");
  if (versioned.length === 6 && versioned[0] === PASSWORD_HASH_VERSION) {
    const [, n, r, p, salt, stored] = versioned;
    const N = Number(n);
    const rValue = Number(r);
    const pValue = Number(p);
    // Hashes only ever come from this database (written by hashPassword
    // or the first-admin script), but a corrupted or tampered row must
    // fail closed, never attempt an unbounded derivation.
    const validIntegers =
      Number.isInteger(N) &&
      Number.isInteger(rValue) &&
      Number.isInteger(pValue);
    const validRange =
      validIntegers &&
      N >= 2 ** 10 &&
      N <= 2 ** 18 &&
      (N & (N - 1)) === 0 && // N must be a power of two
      rValue >= 1 &&
      rValue <= 8 &&
      pValue >= 1 &&
      pValue <= 8;
    if (!validRange || !salt || !stored) return null;
    return {
      params: {
        N,
        r: rValue,
        p: pValue,
        maxmem: scryptMaxmem(N, rValue),
        keyLength: 64,
      },
      salt,
      stored,
    };
  }
  const legacy = encoded.split(":");
  if (legacy.length === 2 && legacy[0] && legacy[1])
    return {
      params: { ...LEGACY_PASSWORD_SCRYPT },
      salt: legacy[0],
      stored: legacy[1],
    };
  return null;
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, PASSWORD_SCRYPT.keyLength, {
    N: PASSWORD_SCRYPT.N,
    r: PASSWORD_SCRYPT.r,
    p: PASSWORD_SCRYPT.p,
    maxmem: PASSWORD_SCRYPT.maxmem,
  }).toString("hex");
  return `${PASSWORD_HASH_VERSION}$${PASSWORD_SCRYPT.N}$${PASSWORD_SCRYPT.r}$${PASSWORD_SCRYPT.p}$${salt}$${derived}`;
}

// Enumeration timing (security audit 2026-12-21): a login attempt for
// an ineligible address (unknown / inactive / unverified) runs the
// same scrypt derivation as a wrong password for a real account, so
// response time does not reveal which emails have accounts. The dummy
// hash is a fixed, well-formed current-cost hash whose derived key is
// all zeroes — no password can match it in practice, and the result
// is discarded by the caller either way.
const DUMMY_PASSWORD_HASH = `${PASSWORD_HASH_VERSION}$${PASSWORD_SCRYPT.N}$${PASSWORD_SCRYPT.r}$${PASSWORD_SCRYPT.p}$${"0".repeat(32)}$${"0".repeat(128)}`;

export function verifyPasswordDummy(password: string): boolean {
  return verifyPassword(password, DUMMY_PASSWORD_HASH);
}

export function verifyPassword(password: string, encoded: string): boolean {
  const parsed = parsePasswordHash(encoded);
  if (!parsed) return false;
  let actual: Buffer;
  try {
    actual = scryptSync(password, parsed.salt, parsed.params.keyLength, {
      N: parsed.params.N,
      r: parsed.params.r,
      p: parsed.params.p,
      maxmem: parsed.params.maxmem,
    });
  } catch {
    return false;
  }
  const expected = Buffer.from(parsed.stored, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// True when a stored hash was made below the current cost (legacy
// `salt:derived` format, or versioned parameters below N=2^17/r=8/p=1).
// Call only after verifyPassword succeeded; a successful login then
// re-hashes the password at the current cost.
export function passwordHashNeedsRehash(encoded: string): boolean {
  const parsed = parsePasswordHash(encoded);
  if (!parsed) return true;
  return (
    parsed.params.N !== PASSWORD_SCRYPT.N ||
    parsed.params.r !== PASSWORD_SCRYPT.r ||
    parsed.params.p !== PASSWORD_SCRYPT.p
  );
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Prompt J Run 4 follow-up (H3-4): cookie-parser with no secret parses a
// `j:{...}` cookie into a JavaScript OBJECT, not a string — and
// hashToken's crypto update() throws TypeError for a non-string. That
// made readSession/clearSession/listUserSessions throw, so logout 500d
// leaving the session and the cookie alive, and authenticated requests
// 500d instead of 401. There is NO bypass here (the throw happens before
// any DB lookup — Run 3's rejected cookie-parser-json-cookie-bypass
// stands rejected); this is availability/logout only. A non-string
// session cookie is therefore treated as absent: the session is not
// found, the cookie is still cleared on logout, and the session list
// simply has no "current" row. Signing cookies (cookieParser(secret))
// would also stop a tossed unsigned cookie being parsed at all — a
// later hardening step, not this fix.
function sessionCookieToken(request: Request): string | null {
  const rawToken = request.cookies?.[SESSION_COOKIE];
  // Real tokens are 43-char base64url; anything oversized is not a
  // session and is refused before hashing/lookup.
  return typeof rawToken === "string" &&
    rawToken.length >= 20 &&
    rawToken.length <= 256
    ? rawToken
    : null;
}

export async function createSession(
  database: AppDb,
  userId: string,
  response: Response,
  credentialVersion: number,
  // Prompt J Run 2 follow-up, Task 8 (B4) — login revokes prior sessions.
  // A stolen session stays usable for the full 14 days if login only ever
  // INSERTs; revoking first closes the theft window the moment the owner
  // signs in again. The delete + insert run in one transaction so a
  // concurrent login cannot resurrect a revoked session, and the new
  // session is the only live one afterwards. Opt-in (default off) so the
  // existing direct callers — password-reset races, legacy pre-verification
  // sessions — keep their exact behaviour; only the login route opts in.
  options?: { revokePriorSessions?: boolean },
): Promise<void> {
  const rawToken = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  const values = {
    userId,
    tokenHash: hashToken(rawToken),
    expiresAt,
    credentialVersion,
  };
  if (options?.revokePriorSessions) {
    await database.transaction(async (tx) => {
      await tx.delete(authSessions).where(eq(authSessions.userId, userId));
      await tx.insert(authSessions).values(values);
    });
  } else {
    await database.insert(authSessions).values(values);
  }
  response.cookie(SESSION_COOKIE, rawToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieSecure(),
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
    path: "/",
  });
}

// Prompt J Run 2 follow-up, Task 8 (B4) — revoke every session for a user
// (the "log out everywhere" action, and the shared primitive behind
// login revocation when it is not done inside createSession). The caller
// clears the presented cookie itself; this only touches the database.
export async function revokeUserSessions(
  database: AppDb,
  userId: string,
): Promise<void> {
  await database.delete(authSessions).where(eq(authSessions.userId, userId));
}

export type ListedSession = {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  // True for the session the request itself presented.
  current: boolean;
};

// Prompt J Run 2 follow-up, Task 8 (B4) — list a user's live sessions for
// the logged-in session list. Token hashes are never returned; `current`
// is derived server-side from the presented cookie. Expired rows are
// listed too (they read as dead on use) — the caller may filter them, but
// showing them keeps the list honest about what exists.
export async function listUserSessions(
  database: AppDb,
  userId: string,
  currentRawToken?: string,
): Promise<ListedSession[]> {
  const rows = await database
    .select({
      id: authSessions.id,
      tokenHash: authSessions.tokenHash,
      createdAt: authSessions.createdAt,
      expiresAt: authSessions.expiresAt,
    })
    .from(authSessions)
    .where(eq(authSessions.userId, userId))
    .orderBy(authSessions.createdAt);
  // H3-4: a JSON cookie (j:{...}) arrives here as an object, not a
  // string — hashing it would throw. A non-string token simply has no
  // "current" row.
  const currentHash =
    typeof currentRawToken === "string" && currentRawToken.length <= 256
      ? hashToken(currentRawToken)
      : null;
  return rows.map((row) => ({
    id: row.id,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    current: currentHash !== null && row.tokenHash === currentHash,
  }));
}

export async function clearSession(
  request: Request,
  response: Response,
): Promise<void> {
  // H3-4: a JSON cookie is not a string — there is no session row to
  // delete for it, but the cookie itself must still be cleared, so logout
  // succeeds instead of 500ing with the session and cookie alive.
  const rawToken = sessionCookieToken(request);
  if (rawToken) {
    const database = requireDb();
    await database
      .delete(authSessions)
      .where(eq(authSessions.tokenHash, hashToken(rawToken)));
  }
  response.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieSecure(),
    path: "/",
  });
}

export async function readSession(
  request: Request,
): Promise<AuthContext | null> {
  // H3-4: a JSON cookie is not a string — treat it as no session (401
  // downstream), never throw.
  const rawToken = sessionCookieToken(request);
  if (!rawToken) return null;
  const database = requireDb();
  const rows = await database
    .select({
      userId: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      organizationId: organizations.id,
    })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .leftJoin(organizationMembers, eq(organizationMembers.userId, users.id))
    .leftJoin(
      organizations,
      eq(organizations.id, organizationMembers.organizationId),
    )
    .where(
      and(
        eq(authSessions.tokenHash, hashToken(rawToken)),
        gt(authSessions.expiresAt, new Date()),
        eq(users.isActive, true),
        eq(authSessions.credentialVersion, users.credentialVersion),
        gt(users.emailVerifiedAt, new Date(0)),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

export function requireAuth(): RequestHandler {
  return async (request, response, next) => {
    try {
      const auth = await readSession(request);
      if (!auth)
        return response.status(401).json({ error: "Authentication required" });
      request.auth = auth;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function requireRole(...roles: AuthContext["role"][]): RequestHandler {
  return (request, response, next) => {
    if (!request.auth || !roles.includes(request.auth.role))
      return response
        .status(403)
        .json({ error: "You do not have permission for this action" });
    return next();
  };
}

export function getDb(): AppDb {
  return requireDb();
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}
