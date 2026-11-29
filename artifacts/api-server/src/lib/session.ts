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
const SESSION_DAYS = 14;

export type AuthContext = {
  userId: string;
  email: string;
  displayName: string;
  role: "SOCIETY" | "DEVELOPER" | "PMC" | "PROFESSIONAL" | "ADMIN";
  organizationId: string | null;
};

// Pinned scrypt parameters (Prompt H, Task 7.2). These are exactly Node's
// defaults (N=16384, r=8, p=1), written out so the hash does not silently
// change if a future Node version changes its defaults — and so the
// parameters are visible to an auditor. Existing hashes still verify:
// the parameters (and therefore the derived keys) are unchanged, so no
// password reset or re-hash is needed. The same values are pinned in
// lib/db/scripts/provision-first-admin.mjs (ADMIN_PASSWORD_SCRYPT).
export const PASSWORD_SCRYPT = Object.freeze({
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
  keyLength: 64,
});

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, PASSWORD_SCRYPT.keyLength, {
    N: PASSWORD_SCRYPT.N,
    r: PASSWORD_SCRYPT.r,
    p: PASSWORD_SCRYPT.p,
    maxmem: PASSWORD_SCRYPT.maxmem,
  }).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, encoded: string): boolean {
  const [salt, stored] = encoded.split(":");
  if (!salt || !stored) return false;
  const actual = scryptSync(password, salt, PASSWORD_SCRYPT.keyLength, {
    N: PASSWORD_SCRYPT.N,
    r: PASSWORD_SCRYPT.r,
    p: PASSWORD_SCRYPT.p,
    maxmem: PASSWORD_SCRYPT.maxmem,
  });
  const expected = Buffer.from(stored, "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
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
    secure: process.env.NODE_ENV === "production",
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
  await database
    .delete(authSessions)
    .where(eq(authSessions.userId, userId));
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
  const currentHash = currentRawToken ? hashToken(currentRawToken) : null;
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
  const rawToken = request.cookies?.[SESSION_COOKIE];
  if (rawToken) {
    const database = requireDb();
    await database
      .delete(authSessions)
      .where(eq(authSessions.tokenHash, hashToken(rawToken)));
  }
  response.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  });
}

export async function readSession(
  request: Request,
): Promise<AuthContext | null> {
  const rawToken = request.cookies?.[SESSION_COOKIE];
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
