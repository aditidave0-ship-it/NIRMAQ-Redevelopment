import { Router, type IRouter } from "express";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { isPublicRegistrationOpen as reviewedRegistrationOpen } from "../lib/registration-release";
import { z } from "@workspace/api-zod";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import {
  SESSION_COOKIE,
  getDb,
  clearSession,
  createSession,
  hashPassword,
  listUserSessions,
  passwordHashNeedsRehash,
  readSession,
  revokeUserSessions,
  sessionCookieSecure,
  verifyPassword,
  verifyPasswordDummy,
} from "../lib/session";
import { writeAuditLog, writeAuditLogBestEffort } from "../lib/audit";
import {
  emailOtpForLiveToken,
  ensureEmailOtpConfigured,
  hashAuthToken,
  issueEmailOtp,
  isUsableAuthToken,
  issueAuthToken,
  type AuthTokenPurpose,
  verifyEmailOtpHash,
} from "../lib/auth-tokens";
import {
  getEmailBrand,
  getEmailProvider,
  isEmailDeliveryConfigured,
  passwordResetEmail,
  verificationEmail,
  welcomeEmail,
} from "../lib/email";
import {
  authRateLimitSubject,
  chargeAuthAttempt,
  clearAuthFailures,
  enforceAuthRateLimit,
  tooManyRequestsError,
  retryAfterSecondsForWindow,
  AUTH_RATE_LIMIT_POLICIES,
  type AuthRateLimitAction,
  type AuthRateLimitPolicy,
} from "../lib/auth-rate-limit";
import {
  AUTH_CHALLENGE_HEADER,
  authChallengeRequired,
  authChallengeRequiredError,
  verifyAuthChallengeToken,
} from "../lib/auth-challenge";
import { logger } from "../lib/logger";
import {
  isCommonOrPatternedPassword,
  PASSWORD_POLICY_MESSAGE,
} from "../lib/password-policy";
import { pool, requireDb } from "@workspace/db";
import {
  authSessions,
  authTokens,
  organizationMembers,
  organizations,
  professionalProfiles,
  societies,
  userAttestations,
  users,
} from "@workspace/db";
import {
  dashboardPath,
  REGISTRATION_PARTICIPANTS,
  registrationIdentity,
} from "../lib/role-policy";

const router: IRouter = Router();
const participantSchema = z.enum(REGISTRATION_PARTICIPANTS);
const emailSchema = z
  .string()
  .trim()
  .email()
  .max(320)
  .transform((email) => email.toLowerCase());
// Video 4 gap (20 Dec 2026): the old 8-character floor alone accepted
// "password123" and "qwertyui". Every password SET (register, reset,
// change) shares this schema, so common/patterned passwords are refused
// server-side in one place. Login does not use it — an existing password
// keeps working until its owner changes it. Security audit 2026-12-21:
// the owner authorised raising the floor to 12 (matching the first-admin
// provisioning rule); existing shorter passwords still log in and are
// only refused when next set.
export const PASSWORD_MIN_LENGTH = 12;
const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, "Use at least 12 characters")
  .max(128)
  .refine((password) => !isCommonOrPatternedPassword(password), {
    message: PASSWORD_POLICY_MESSAGE,
  });
const registrationSchema = z
  .object({
    email: emailSchema,
    password: passwordSchema,
    displayName: z.string().trim().min(2).max(160),
    participantType: participantSchema,
    organizationName: z.string().trim().min(2).max(220),
    location: z.string().trim().max(160).optional(),
    // Server-side 18+ attestation (Phase B privacy): the declaration is a
    // required field and a row is recorded in user_attestations — no date of
    // birth or identity documents are collected.
    ageAttestation: z.literal(true, {
      message: "You must confirm you are at least 18 years old",
    }),
  })
  .strict()
  .superRefine((input, ctx) => {
    // A password built from the account's own email/name/organisation is
    // guessable from public details; only registration knows all three.
    if (
      isCommonOrPatternedPassword(input.password, {
        email: input.email,
        displayName: input.displayName,
        organizationName: input.organizationName,
      })
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["password"],
        message: PASSWORD_POLICY_MESSAGE,
      });
    }
  });
const loginSchema = z
  .object({
    email: emailSchema,
    password: z.string().min(1).max(128),
  })
  .strict();
const emailRequestSchema = z.object({ email: emailSchema }).strict();
const verificationOtpSchema = z
  .object({
    email: emailSchema,
    otp: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "Enter the six-digit code"),
  })
  .strict();
const tokenSchema = z.object({ token: z.string().min(32).max(256) }).strict();
const resetPasswordSchema = tokenSchema
  .extend({ password: passwordSchema })
  .strict();
// Prompt J Run 2 follow-up, Task 8 (B4) — logged-in password change.
// The current password is required and checked server-side; a successful
// change bumps credentialVersion and revokes every session (including the
// one making the request), so the user signs in again with the new password.
const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    password: passwordSchema,
  })
  .strict()
  .refine((input) => input.password !== input.currentPassword, {
    message: "Choose a password different from your current password",
    path: ["password"],
  });

const AUTH_RATE_LIMITS: Record<AuthRateLimitAction, AuthRateLimitPolicy> =
  AUTH_RATE_LIMIT_POLICIES;

function publicUser(
  user: { id: string; email: string; displayName: string; role: string },
  organizationId: string | null = null,
) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    organizationId,
    dashboardPath: dashboardPath(
      user.role as "SOCIETY" | "DEVELOPER" | "PMC" | "PROFESSIONAL" | "ADMIN",
    ),
  };
}

// Prompt J Run 3 (B2) — whether this process is genuinely production.
// VERCEL_ENV=production is the deployed-production signal (the api-server
// runs on Vercel). NODE_ENV=production alone is NOT enough: the isolated
// integration suites deliberately run with NODE_ENV=production (to test
// production-labelled secure cookies) against an in-memory PGlite DB, where
// the @workspace/db stub exports pool = null. A real production deployment
// always has a live pool (DATABASE_URL set), so NODE_ENV=production + a
// live pool refuses too. And without a pool the API cannot write anything
// anyway — requireDb() throws before registration can proceed — so the
// bypass is useless there. Guarding on NODE_ENV alone (the first Run 3
// attempt) broke the project's own integration suites; this predicate is
// the correction. The VERCEL_ENV leg is pinned by an end-to-end
// child-process test in routes/auth.test.ts; the NODE_ENV+pool leg is
// pinned by direct unit tests there, because a live HTTP check against a
// dead-host DATABASE_URL never reaches the route — the pre-route standard
// rate limiter fails loudly first (lib/standard-rate-limit.ts).
// The env/pool parameters exist only so tests can pin the truth table;
// production callers use the defaults.
export function isRealProductionEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  hasLivePool: boolean = pool !== null,
): boolean {
  if (env.VERCEL_ENV === "production") return true;
  return env.NODE_ENV === "production" && hasLivePool;
}

// Prompt J Run 3 (B2) — true when the registration test token is set in a
// production environment. Used for the startup warning in renova-app.ts:
// the code guard below refuses production, but the token is confirmed
// present in Production, so the guard alone is not enough — the token
// must also be unset or rotated in Vercel (Aditi's step).
export function registrationTestTokenSetInProduction(): boolean {
  return (
    isRealProductionEnvironment() &&
    Boolean(process.env.RENOVA_REGISTRATION_TEST_TOKEN)
  );
}

function hasRegistrationTestAccess(request: {
  get(name: string): string | undefined;
}): boolean {
  // Prompt J Run 3 (B2) — the test bypass is staging-only and refuses
  // outright in real production, even when the token is set. The header
  // name is public in the repo and the token is confirmed present in
  // Production, so secret-equality alone was never a sufficient control.
  // This also honours the repo rule that staging-only fixture code must
  // refuse production configuration (AGENTS.md). NODE_ENV=production
  // against the isolated in-memory test database is NOT production for
  // this purpose — see isRealProductionEnvironment above.
  if (isRealProductionEnvironment()) return false;
  const expected = process.env.RENOVA_REGISTRATION_TEST_TOKEN;
  const provided = request.get("x-renova-registration-test");
  if (!expected || !provided || provided.length > 512) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}

// Prompt J Run 3 (login CSRF) — a cross-site form POST can log the victim
// in as the attacker: SameSite=Lax blocks a cross-site request from
// SENDING the session cookie, but not from SETTING one. A plain HTML form
// always sends an Origin header in a modern browser, so when Origin (or,
// failing that, Referer) is present it must name an origin the team
// configured — the CORS allow-list, or the app URL. Requests with neither
// header (curl, server-to-server, the staging runner, undici fetch) are
// unaffected, and normal browser login keeps working.
function requestOrigin(request: {
  get(name: string): string | undefined;
}): string | null {
  const origin = request.get("origin");
  if (origin !== undefined)
    return origin.length <= 2048 ? origin : "oversized-origin";
  const referer = request.get("referer");
  if (referer === undefined) return null;
  if (referer.length > 2048) return "oversized-referer";
  try {
    return new URL(referer).origin;
  } catch {
    return referer; // unparseable: never allow-listed, so refused below
  }
}

function isAllowedRequestOrigin(origin: string): boolean {
  const allowed = new Set<string>();
  for (const item of (process.env.CORS_ORIGINS ?? "").split(",")) {
    const value = item.trim().replace(/\/$/, "");
    if (value) allowed.add(value);
  }
  const appUrl = process.env.RENOVA_APP_URL?.trim().replace(/\/$/, "");
  if (appUrl) {
    allowed.add(appUrl);
    try {
      allowed.add(new URL(appUrl).origin);
    } catch {
      // An unparseable app URL adds nothing; the raw value above still applies.
    }
  }
  return allowed.has(origin);
}

// Returns true when the request was refused (response already sent).
function rejectCrossSiteRequest(
  request: { get(name: string): string | undefined },
  response: { status(code: number): { json(body: unknown): unknown } },
): boolean {
  const origin = requestOrigin(request);
  if (origin === null || isAllowedRequestOrigin(origin)) return false;
  response.status(403).json({ error: "Request origin is not allowed" });
  return true;
}

// Prompt J Run 3 (register enumeration) — the neutral registration
// response, identical for a new email and an already-registered one.
// Returning 409 for an existing email vs 202 for a new one let anyone
// validate email lists. The caller supplied the email, so echoing it
// leaks nothing. For a VERIFIED existing address no account is created
// and no email is sent. For an UNVERIFIED existing address (H2) the
// response is the same and only the existing verification code is
// re-sent to that inbox — no stored field is replaced.
function neutralRegistrationResponse(email: string) {
  return {
    message: "Enter the six-digit code sent to your email",
    email,
    verificationRequired: true,
  };
}

function isPublicRegistrationOpen(): boolean {
  return (
    reviewedRegistrationOpen(process.env) &&
    process.env.RENOVA_BETA_RELEASE_APPROVED === "true"
  );
}

function ensureEmailDeliveryConfigured(): void {
  // Full core config (provider, key, valid sender, valid app URL), aligned
  // with the enquiry outbox check — provider + key alone could pass here
  // and then throw in getEmailBrand().
  if (!isEmailDeliveryConfigured()) {
    const error = new Error(
      "Email delivery is waiting for sender configuration",
    );
    Object.assign(error, { status: 503, code: "EMAIL_DELIVERY_UNAVAILABLE" });
    throw error;
  }
}

async function rateLimitAuthRequest(
  database: ReturnType<typeof getDb>,
  request: { ip?: string },
  email: string,
  action: AuthRateLimitAction,
  // Prompt J Run 2 follow-up, Task 7 (B1) — the per-account bucket for
  // LOGIN / VERIFY_EMAIL / CHANGE_PASSWORD is no longer charged here. It
  // is charged after the credential check, only on a real failure (see
  // chargeAuthAttemptBeforeCheck): counting every attempt up front let anyone
  // who knew a victim's email exhaust the victim's budget. The per-IP
  // bucket (10x) still runs up front — it bounds floods from one IP and
  // cannot target a single account. Resend / forgot / registration keep
  // the default "ip-and-account" scope: they send email or create an
  // account, so their per-account bucket is the email-flood protection.
  scope: "ip-and-account" | "ip-only" = "ip-and-account",
) {
  await enforceAuthRateLimit(
    database,
    action,
    authRateLimitSubject(request.ip || "unknown", "*"),
    { ...AUTH_RATE_LIMITS[action], limit: AUTH_RATE_LIMITS[action].limit * 10 },
  );
  if (scope === "ip-and-account") {
    await enforceAuthRateLimit(
      database,
      action,
      authRateLimitSubject("account", email),
      AUTH_RATE_LIMITS[action],
    );
  }
}

// Security audit 2026-12-21 (H1) — charge the per-account bucket
// BEFORE the credential/OTP comparison and refuse once the budget is
// spent, so guessing is bounded per account across all source IPs and
// parallel attempts are all counted. A successful check clears the
// bucket (clearAuthFailuresBestEffort), so legitimate sign-in does not
// consume it. Callers charge only when a real credential/token exists
// to check against, so unknown addresses mint no buckets.
async function chargeAuthAttemptBeforeCheck(
  database: ReturnType<typeof getDb>,
  email: string,
  action: AuthRateLimitAction,
): Promise<number> {
  const count = await chargeAuthAttempt(
    database,
    action,
    email,
    AUTH_RATE_LIMITS[action],
  );
  if (count > AUTH_RATE_LIMITS[action].limit)
    throw tooManyRequestsError(
      retryAfterSecondsForWindow(AUTH_RATE_LIMITS[action]),
    );
  return count;
}

// After a failed check, the CAPTCHA hook may tighten the refusal once
// the challenge threshold is reached (see lib/auth-challenge.ts). The
// attempt was already charged before the check (H1).
async function assertChallengeAfterFailure(
  request: { get?(name: string): string | undefined },
  count: number,
): Promise<void> {
  if (authChallengeRequired(count)) {
    const challenge = await verifyAuthChallengeToken(
      request.get?.(AUTH_CHALLENGE_HEADER),
    );
    if (!challenge.verified) throw authChallengeRequiredError();
  }
}

// A successful credential check resets the per-account failure count, so
// failures accumulated by an attacker do not linger after the owner signs
// in. Best-effort: a good sign-in must never fail over a rate-limit
// cleanup — the failure is logged and the sign-in proceeds.
async function clearAuthFailuresBestEffort(
  database: ReturnType<typeof getDb>,
  action: AuthRateLimitAction,
  email: string,
): Promise<void> {
  try {
    await clearAuthFailures(database, action, email, AUTH_RATE_LIMITS[action]);
  } catch (error) {
    logger.warn(
      { operation: "clear-auth-failures", action, error },
      "Could not clear the per-account failure count after a successful sign-in",
    );
  }
}

async function rateLimitResetPassword(
  database: ReturnType<typeof getDb>,
  request: { ip?: string },
  token: string,
) {
  // Prompt L, Task 1 — the reset-password route had no limit. Two buckets,
  // same shape as rateLimitAuthRequest: a per-IP bucket at 10x and a
  // per-token bucket at the policy limit. The per-token bucket is keyed by
  // the sha256 of the token, so the raw token is never stored — and because
  // each guess uses a different token value, the per-IP bucket is the one
  // that binds a guessing flood. The token is 32–256 chars, so brute force
  // is infeasible either way; the limit bounds floods and DB load.
  // /auth/logout is deliberately NOT limited: clearSession only deletes the
  // presented session, creates nothing and sends nothing, and it cannot
  // invalidate another user's session without that user's cookie. See
  // docs/predeploy-security-checks-2026-11-28.md.
  await enforceAuthRateLimit(
    database,
    "RESET_PASSWORD",
    authRateLimitSubject(request.ip || "unknown", "*"),
    {
      ...AUTH_RATE_LIMITS.RESET_PASSWORD,
      limit: AUTH_RATE_LIMITS.RESET_PASSWORD.limit * 10,
    },
  );
  await enforceAuthRateLimit(
    database,
    "RESET_PASSWORD",
    authRateLimitSubject("reset-token", token),
    AUTH_RATE_LIMITS.RESET_PASSWORD,
  );
}

// Prompt J Run 2 follow-up, Task 7 (B1) — resend re-sends the EXISTING
// live code instead of rotating it, and rotates only when no live code
// exists (expired or used). The old shape deleted the
// live token on every resend, so the code already in the user's inbox went
// stale — and every resend also reset the token's failed-attempt counter,
// giving an attacker a fresh guessing budget. Reuse keeps one live code:
// the inbox code keeps working, and its attempt counter keeps
// accumulating across resends.
//
// The code is stored only as an HMAC hash, so reuse works because the OTP
// is deterministic per (user, expiry) — see deriveEmailOtp in
// lib/auth-tokens.ts. emailOtpForLiveToken() reproduces the code from the
// stored row and returns null for a pre-reuse token (random code), in
// which case this rotates instead of re-sending a code that would not
// verify. Re-sending re-arms the 60 s cooldown (createdAt is updated),
// so the cooldown still bounds email volume.
async function resendVerificationOtp(
  database: ReturnType<typeof getDb>,
  userId: string,
  cooldownMs = 0,
) {
  return database.transaction(async (tx) => {
    const [user] = await tx
      .select({ emailVerifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!user || user.emailVerifiedAt !== null) return null;
    const now = new Date();
    const [latest] = await tx
      .select({ createdAt: authTokens.createdAt })
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, userId),
          eq(authTokens.purpose, "EMAIL_VERIFICATION"),
        ),
      )
      .orderBy(desc(authTokens.createdAt))
      .limit(1);
    if (cooldownMs > 0) {
      if (latest && latest.createdAt.getTime() > Date.now() - cooldownMs)
        return null;
    }
    const [live] = await tx
      .select()
      .from(authTokens)
      .where(
        and(
          eq(authTokens.userId, userId),
          eq(authTokens.purpose, "EMAIL_VERIFICATION"),
          isNull(authTokens.usedAt),
        ),
      )
      .orderBy(desc(authTokens.createdAt))
      .limit(1)
      .for("update");
    if (live && isUsableAuthToken(live, "EMAIL_VERIFICATION", now)) {
      const otp = emailOtpForLiveToken(userId, live);
      if (otp) {
        // Same code, same row — only the cooldown is re-armed.
        await tx
          .update(authTokens)
          .set({ createdAt: now })
          .where(eq(authTokens.id, live.id));
        return otp;
      }
      // Pre-reuse token (random code): fall through to rotation.
    }
    // No live code — rotate: drop the stale rows and issue a fresh code.
    const issued = issueEmailOtp(userId);
    await tx
      .delete(authTokens)
      .where(
        and(
          eq(authTokens.userId, userId),
          eq(authTokens.purpose, "EMAIL_VERIFICATION"),
          isNull(authTokens.usedAt),
        ),
      );
    await tx.insert(authTokens).values({
      userId,
      purpose: "EMAIL_VERIFICATION",
      tokenHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
      failedAttempts: 0,
    });
    return issued.otp;
  });
}

async function replaceAuthToken(
  database: ReturnType<typeof getDb>,
  userId: string,
  purpose: AuthTokenPurpose,
  cooldownMs = 0,
) {
  return database.transaction(async (tx) => {
    // All credential/token mutations lock the user first. This serializes the
    // cooldown across instances and avoids user/token lock-order deadlocks.
    const [user] = await tx
      .select({
        id: users.id,
        isActive: users.isActive,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (
      !user ||
      (purpose === "EMAIL_VERIFICATION"
        ? user.emailVerifiedAt !== null
        : !user.isActive || user.emailVerifiedAt === null)
    )
      return null;
    if (cooldownMs > 0) {
      const [latest] = await tx
        .select({ createdAt: authTokens.createdAt })
        .from(authTokens)
        .where(
          and(eq(authTokens.userId, userId), eq(authTokens.purpose, purpose)),
        )
        .orderBy(desc(authTokens.createdAt))
        .limit(1);
      if (latest && latest.createdAt.getTime() > Date.now() - cooldownMs)
        return null;
    }
    // Prompt J Run 2 follow-up, Task 7 (B1) — a forgot-password request
    // no longer invalidates the victim's live reset link. The old shape
    // deleted every unused reset token before issuing a new one, so the
    // link already in the user's inbox went stale. The reset token is a
    // 32-byte random value stored only as a hash, so it cannot be
    // re-derived and re-sent the way the OTP can — instead the live token
    // is KEPT: the new link is issued alongside it, and either link works
    // until it is used or expires. Only expired tokens are cleaned up.
    // Using any reset link still consumes every live reset token for the
    // user (see the reset-password route), so a successful reset leaves
    // no live link behind. The 60 s cooldown and the 5/hr per-account
    // bucket still bound how many links one account can be sent.
    const issued = issueAuthToken(purpose);
    await tx
      .delete(authTokens)
      .where(
        and(
          eq(authTokens.userId, userId),
          eq(authTokens.purpose, purpose),
          isNull(authTokens.usedAt),
          lt(authTokens.expiresAt, new Date()),
        ),
      );
    await tx.insert(authTokens).values({
      userId,
      purpose,
      tokenHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
    });
    return issued.token;
  });
}

router.post("/auth/register", async (request, response, next) => {
  try {
    const controlledTest = hasRegistrationTestAccess(request);
    if (!isPublicRegistrationOpen() && !controlledTest)
      return response
        .status(503)
        .json({ error: "Registration is not open yet" });
    if (rejectCrossSiteRequest(request, response)) return;
    ensureEmailDeliveryConfigured();
    const brand = getEmailBrand();
    const input = registrationSchema.parse(request.body);
    const identity = registrationIdentity(input.participantType);
    const database = getDb();
    await rateLimitAuthRequest(database, request, input.email, "REGISTER");
    // Security audit 2026-12-21 (H2): re-registering an existing email
    // must never replace the pending account's password, role,
    // organisation or name — an unauthenticated caller who knows only
    // the email could otherwise take over / re-role an unverified
    // account before its owner verifies. For an UNVERIFIED address the
    // only effect is re-sending the existing verification code to that
    // inbox (rate-limited above, 60s cooldown inside); no stored field
    // changes. For a VERIFIED address nothing is sent. Both answer the
    // same neutral 202 as a fresh registration.
    const existing = await database
      .select({ id: users.id, emailVerifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.email, input.email))
      .limit(1);
    if (existing.length) {
      if (existing[0].emailVerifiedAt === null) {
        try {
          const otp = await resendVerificationOtp(
            database,
            existing[0].id,
            60_000,
          );
          if (otp)
            await getEmailProvider(brand).send({
              to: input.email,
              ...verificationEmail(brand, otp),
            });
        } catch {
          // Neutral response either way; delivery failure must not
          // distinguish an existing address from a new one.
          logger.warn(
            { statusCode: 503 },
            "Re-registration verification email was not accepted",
          );
        }
      }
      return response
        .status(202)
        .json(neutralRegistrationResponse(input.email));
    }
    const userId = randomUUID();
    const verification = issueEmailOtp(userId);
    const result = await database.transaction(async (tx) => {
      const [user] = await tx
        .insert(users)
        .values({
          id: userId,
          email: input.email,
          passwordHash: hashPassword(input.password),
          displayName: input.displayName,
          role: identity.role,
          isActive: false,
          emailVerifiedAt: null,
        })
        .onConflictDoNothing({ target: users.email })
        .returning({
          id: users.id,
          email: users.email,
          displayName: users.displayName,
          role: users.role,
        });
      if (!user) return null;
      const [organization] = await tx
        .insert(organizations)
        .values({
          name: input.organizationName,
          kind: identity.role,
          location: input.location ?? null,
        })
        .returning({ id: organizations.id });
      await tx.insert(organizationMembers).values({
        organizationId: organization.id,
        userId: user.id,
        role: identity.role,
      });
      if (identity.role === "SOCIETY")
        await tx.insert(societies).values({
          organizationId: organization.id,
          marketplaceVisible: false,
        });
      if (identity.role === "PROFESSIONAL" && identity.professionalType)
        await tx.insert(professionalProfiles).values({
          organizationId: organization.id,
          specialization: identity.professionalType,
          marketplaceVisible: false,
        });
      await tx.insert(authTokens).values({
        userId: user.id,
        purpose: "EMAIL_VERIFICATION",
        tokenHash: verification.tokenHash,
        expiresAt: verification.expiresAt,
        failedAttempts: 0,
      });
      await tx.insert(userAttestations).values({
        userId: user.id,
        attestationType: "AGE_18_PLUS",
        attestationVersion: "v1",
        source: "REGISTRATION",
      });
      // Prompt J Run 3 (audit trail) — the registration and its audit row
      // commit together, so a created account is never unattributed.
      await writeAuditLog(tx, {
        actorUserId: user.id,
        action: "AUTH_REGISTER",
        entityType: "USER",
        entityId: user.id,
        metadata: { role: identity.role },
      });
      return { user, organizationId: organization.id };
    });
    if (!result)
      // Lost a race with a concurrent registration of the same email:
      // same neutral 202 as an existing email, never a 409.
      return response
        .status(202)
        .json(neutralRegistrationResponse(input.email));
    await getEmailProvider(brand).send({
      to: result.user.email,
      ...verificationEmail(brand, verification.otp),
    });
    return response.status(202).json({
      message: "Enter the six-digit code sent to your email",
      email: result.user.email,
      verificationRequired: true,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/auth/verify-email", async (request, response, next) => {
  try {
    const input = verificationOtpSchema.parse(request.body);
    ensureEmailOtpConfigured();
    const database = requireDb();
    await rateLimitAuthRequest(
      database,
      request,
      input.email,
      "VERIFY_EMAIL",
      "ip-only",
    );
    // H1: charge the per-account bucket BEFORE the OTP comparison when
    // a live code exists to check against (unknown email / already
    // verified / no live or capped code consumes nothing). The
    // transaction below re-checks usability under lock, including the
    // per-token 5-attempt cap.
    let attemptCount = 0;
    {
      const [pending] = await database
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.email, input.email), isNull(users.emailVerifiedAt)))
        .limit(1);
      if (pending) {
        const [live] = await database
          .select()
          .from(authTokens)
          .where(
            and(
              eq(authTokens.userId, pending.id),
              eq(authTokens.purpose, "EMAIL_VERIFICATION"),
              isNull(authTokens.usedAt),
            ),
          )
          .orderBy(desc(authTokens.createdAt))
          .limit(1);
        if (live && isUsableAuthToken(live, "EMAIL_VERIFICATION"))
          attemptCount = await chargeAuthAttemptBeforeCheck(
            database,
            input.email,
            "VERIFY_EMAIL",
          );
      }
    }
    const verified = await database.transaction(async (tx) => {
      // Issuance, verification and reset all acquire the user before token locks.
      const [user] = await tx
        .select({
          id: users.id,
          email: users.email,
          emailVerifiedAt: users.emailVerifiedAt,
        })
        .from(users)
        .where(eq(users.email, input.email))
        .for("update");
      if (!user || user.emailVerifiedAt !== null)
        return { outcome: "invalid" as const };
      const [record] = await tx
        .select()
        .from(authTokens)
        .where(
          and(
            eq(authTokens.userId, user.id),
            eq(authTokens.purpose, "EMAIL_VERIFICATION"),
            isNull(authTokens.usedAt),
          ),
        )
        .orderBy(desc(authTokens.createdAt))
        .limit(1)
        .for("update");
      const now = new Date();
      if (!record || !isUsableAuthToken(record, "EMAIL_VERIFICATION", now))
        return { outcome: "invalid" as const };
      if (!verifyEmailOtpHash(user.id, input.otp, record.tokenHash)) {
        await tx
          .update(authTokens)
          .set({
            failedAttempts: sql`${authTokens.failedAttempts} + 1`,
            lastAttemptAt: now,
          })
          .where(eq(authTokens.id, record.id));
        // A wrong code against a live token: a failed OTP attempt.
        return { outcome: "wrong-otp" as const };
      }
      const [consumed] = await tx
        .update(authTokens)
        .set({ usedAt: now, lastAttemptAt: now })
        .where(
          and(
            eq(authTokens.id, record.id),
            isNull(authTokens.usedAt),
            gt(authTokens.expiresAt, now),
          ),
        )
        .returning({ id: authTokens.id });
      if (!consumed) return { outcome: "invalid" as const };
      await tx
        .update(users)
        .set({
          isActive: true,
          emailVerifiedAt: now,
          updatedAt: now,
          credentialVersion: sql`${users.credentialVersion} + 1`,
        })
        .where(eq(users.id, user.id));
      // Legacy pre-verification sessions must not spring back into validity
      // when the account owner verifies. Activation requires a fresh login.
      await tx.delete(authSessions).where(eq(authSessions.userId, user.id));
      return { outcome: "verified" as const, user };
    });
    if (verified.outcome === "wrong-otp") {
      // Already charged before the check (H1); the challenge hook may
      // tighten this refusal, otherwise the answer stays a plain 400.
      await assertChallengeAfterFailure(request, attemptCount);
      return response
        .status(400)
        .json({ error: "Verification code is incorrect or expired" });
    }
    if (verified.outcome !== "verified")
      return response
        .status(400)
        .json({ error: "Verification code is incorrect or expired" });
    // A correct code clears the attempt bucket: the owner's success
    // resets whatever an attacker accumulated.
    await clearAuthFailuresBestEffort(database, "VERIFY_EMAIL", input.email);
    const verifiedUser = verified.user;
    try {
      const brand = getEmailBrand();
      await getEmailProvider(brand).send({
        to: verifiedUser.email,
        ...welcomeEmail(brand),
      });
    } catch {
      logger.warn(
        { statusCode: 503 },
        "Welcome email was not accepted after verification",
      );
    }
    return response.json({
      message: "Email verified. Your account is active; you can now sign in.",
    });
  } catch (error) {
    // Missing production migrations or a disconnected database must not look
    // like a bad OTP, and must not expose SQL/schema details to the browser.
    // Keep unexpected application errors on the central error handler.
    const dbError = error as { code?: unknown; cause?: { code?: unknown } };
    const code =
      typeof dbError?.code === "string"
        ? dbError.code
        : typeof dbError?.cause?.code === "string"
          ? dbError.cause.code
          : "";
    if (
      code.startsWith("08") || // PostgreSQL connection errors
      ["42P01", "42703", "3D000", "57P01", "57P02", "57P03"].includes(code)
    ) {
      logger.warn(
        { operation: "verify-email", errorCode: code },
        "Email verification is blocked by database readiness",
      );
      return response.status(503).json({
        error:
          "Email verification is temporarily unavailable. Please try again later.",
        code: "VERIFICATION_TEMPORARILY_UNAVAILABLE",
      });
    }
    return next(error);
  }
});

router.post("/auth/resend-verification", async (request, response, next) => {
  try {
    ensureEmailDeliveryConfigured();
    ensureEmailOtpConfigured();
    const brand = getEmailBrand();
    const input = emailRequestSchema.parse(request.body);
    const database = requireDb();
    await rateLimitAuthRequest(
      database,
      request,
      input.email,
      "RESEND_VERIFICATION",
    );
    const [user] = await database
      .select({
        id: users.id,
        email: users.email,
        isActive: users.isActive,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(and(eq(users.email, input.email), isNull(users.emailVerifiedAt)))
      .limit(1);
    if (user) {
      const otp = await resendVerificationOtp(database, user.id, 60_000);
      if (otp) {
        try {
          await getEmailProvider(brand).send({
            to: user.email,
            ...verificationEmail(brand, otp),
          });
        } catch {
          /* Neutral response, no account enumeration or token logging. */
        }
      }
    }
    return response.status(202).json({
      message:
        "If an eligible unverified account exists, you will receive a verification email",
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/auth/forgot-password", async (request, response, next) => {
  try {
    ensureEmailDeliveryConfigured();
    const brand = getEmailBrand();
    const input = emailRequestSchema.parse(request.body);
    const database = requireDb();
    await rateLimitAuthRequest(
      database,
      request,
      input.email,
      "FORGOT_PASSWORD",
    );
    const [user] = await database
      .select({
        id: users.id,
        email: users.email,
        isActive: users.isActive,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, input.email))
      .limit(1);
    if (user) {
      if (!user.isActive || !user.emailVerifiedAt) {
        // Prompt J Run 4 (N1): an unverified account cannot use a
        // password reset — the account is not active, and the victim of
        // a pre-registration squat could not self-recover this way at
        // all. They get a re-verification code instead, so they can
        // claim the account from their inbox (the same code
        // resend-verification sends). The response stays the same
        // neutral 202 either way, so this branch reveals nothing.
        ensureEmailOtpConfigured();
        const otp = await resendVerificationOtp(database, user.id, 60_000);
        if (otp) {
          try {
            await getEmailProvider(brand).send({
              to: user.email,
              ...verificationEmail(brand, otp),
            });
          } catch {
            // Delivery failure must not distinguish an eligible account
            // from an unknown email.
            logger.warn(
              { statusCode: 503 },
              "Re-verification email was not accepted",
            );
          }
        }
      } else {
        const token = await replaceAuthToken(
          database,
          user.id,
          "PASSWORD_RESET",
          60_000,
        );
        if (token) {
          try {
            await getEmailProvider(brand).send({
              to: user.email,
              ...passwordResetEmail(brand, token),
            });
          } catch {
            // Delivery failure must not distinguish an eligible account from an
            // unknown email. Persisted cooldown/expiry still govern later retries.
            logger.warn(
              { statusCode: 503 },
              "Password reset email was not accepted",
            );
          }
        }
      }
    }
    return response.status(202).json({
      message:
        "If an eligible account exists, you will receive an email with next steps",
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/auth/reset-password", async (request, response, next) => {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    const input = resetPasswordSchema.parse(request.body);
    const database = requireDb();
    await rateLimitResetPassword(database, request, input.token);
    const now = new Date();
    const [record] = await database
      .select({
        id: authTokens.id,
        userId: authTokens.userId,
        purpose: authTokens.purpose,
        expiresAt: authTokens.expiresAt,
        usedAt: authTokens.usedAt,
      })
      .from(authTokens)
      .where(eq(authTokens.tokenHash, hashAuthToken(input.token)))
      .limit(1);
    if (!record || !isUsableAuthToken(record, "PASSWORD_RESET", now))
      return response
        .status(400)
        .json({ error: "Password reset link is invalid or expired" });
    const changed = await database.transaction(async (tx) => {
      const [user] = await tx
        .select({
          isActive: users.isActive,
          emailVerifiedAt: users.emailVerifiedAt,
          email: users.email,
          displayName: users.displayName,
        })
        .from(users)
        .where(eq(users.id, record.userId))
        .for("update");
      if (!user || !user.isActive || !user.emailVerifiedAt) return false;
      // Context check (same rule as registration): a reset password
      // built from the account's own email/name is guessable. Checked
      // BEFORE the token is consumed, so the link stays usable for a
      // compliant retry.
      if (
        isCommonOrPatternedPassword(input.password, {
          email: user.email,
          displayName: user.displayName,
        })
      )
        return "PASSWORD_CONTEXT" as const;
      const changedAt = new Date();
      const updated = await tx
        .update(authTokens)
        .set({ usedAt: changedAt })
        .where(
          and(
            eq(authTokens.id, record.id),
            isNull(authTokens.usedAt),
            gt(authTokens.expiresAt, changedAt),
          ),
        )
        .returning({ id: authTokens.id });
      if (!updated.length) return false;
      await tx
        .update(users)
        .set({
          passwordHash: hashPassword(input.password),
          credentialVersion: sql`${users.credentialVersion} + 1`,
          updatedAt: changedAt,
        })
        .where(eq(users.id, record.userId));
      // Prompt J Run 3 (audit trail) — the password change and its audit
      // row commit together, so a reset is never unattributed.
      await writeAuditLog(tx, {
        actorUserId: record.userId,
        action: "AUTH_PASSWORD_RESET",
        entityType: "USER",
        entityId: record.userId,
      });
      await tx
        .delete(authSessions)
        .where(eq(authSessions.userId, record.userId));
      await tx
        .update(authTokens)
        .set({ usedAt: changedAt })
        .where(
          and(
            eq(authTokens.userId, record.userId),
            eq(authTokens.purpose, "PASSWORD_RESET"),
            isNull(authTokens.usedAt),
          ),
        );
      return true;
    });
    if (changed === "PASSWORD_CONTEXT")
      return response.status(400).json({ error: PASSWORD_POLICY_MESSAGE });
    if (!changed)
      return response
        .status(400)
        .json({ error: "Password reset link is invalid or expired" });
    response.clearCookie("renova_session", {
      httpOnly: true,
      sameSite: "lax",
      secure: sessionCookieSecure(),
      path: "/",
    });
    return response.json({
      message: "Password changed. Sign in with your new password.",
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/auth/login", async (request, response, next) => {
  try {
    // Prompt J Run 3 (login CSRF): refuse a cross-site login before any
    // credential is checked or any rate-limit bucket is charged.
    if (rejectCrossSiteRequest(request, response)) return;
    const input = loginSchema.parse(request.body);
    const database = requireDb();
    await rateLimitAuthRequest(
      database,
      request,
      input.email,
      "LOGIN",
      "ip-only",
    );
    const rows = await database
      .select({
        user: users,
        organizationId: organizations.id,
      })
      .from(users)
      .leftJoin(organizationMembers, eq(organizationMembers.userId, users.id))
      .leftJoin(
        organizations,
        eq(organizations.id, organizationMembers.organizationId),
      )
      .where(
        and(
          eq(users.email, input.email),
          eq(users.isActive, true),
          gt(users.emailVerifiedAt, new Date(0)),
        ),
      )
      .limit(1);
    const row = rows[0];
    // H1: charge the per-account bucket before comparing the password
    // (only for a real, eligible account — unknown addresses mint no
    // buckets). Refuses with 429 once the budget is spent.
    const attemptCount = row
      ? await chargeAuthAttemptBeforeCheck(database, input.email, "LOGIN")
      : 0;
    // Enumeration timing: an ineligible address (unknown, inactive or
    // unverified) must cost the same scrypt work as a wrong password
    // for a real account, or response time alone reveals which emails
    // have accounts. The per-IP LOGIN bucket bounds the CPU this adds.
    const passwordMatches = row
      ? verifyPassword(input.password, row.user.passwordHash)
      : verifyPasswordDummy(input.password);
    if (!row || !passwordMatches) {
      if (row) {
        await assertChallengeAfterFailure(request, attemptCount);
        // Prompt J Run 3 (audit trail) — a failed login against a real
        // account is attributable; unknown emails write nothing, so a
        // stranger cannot mint audit rows for addresses that do not exist.
        await writeAuditLogBestEffort(database, {
          actorUserId: row.user.id,
          action: "AUTH_LOGIN_FAILED",
          entityType: "USER",
          entityId: row.user.id,
        });
      }
      return response
        .status(401)
        .json({ error: "Email or password is incorrect" });
    }
    // Success clears the attempt bucket, so an attacker's accumulated
    // charges do not linger after the owner signs in.
    await clearAuthFailuresBestEffort(database, "LOGIN", input.email);
    // Prompt J Run 3 (scrypt) — a hash made at the old N=2^14 cost is
    // re-hashed at the current N=2^17 cost on this successful login, so
    // the raise locks nobody out and old hashes age out on their own.
    // Best-effort: a failed re-hash must never fail the sign-in (the old
    // hash still verifies, and the next login retries).
    if (passwordHashNeedsRehash(row.user.passwordHash)) {
      try {
        await database
          .update(users)
          .set({
            passwordHash: hashPassword(input.password),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(users.id, row.user.id),
              eq(users.passwordHash, row.user.passwordHash),
              eq(users.credentialVersion, row.user.credentialVersion),
            ),
          );
      } catch (error) {
        logger.warn(
          { operation: "rehash-password", userId: row.user.id, error },
          "Could not re-hash a legacy password hash after login; the old hash still verifies",
        );
      }
    }
    await createSession(
      database,
      row.user.id,
      response,
      row.user.credentialVersion,
      // B4: signing in revokes every prior session for the user, so a
      // stolen session stops working the moment the owner signs in again.
      { revokePriorSessions: true },
    );
    // Prompt J Run 3 (audit trail) — a successful login is attributable.
    // Best-effort: the session is already set, so a failed audit write
    // must not turn a good sign-in into an error.
    await writeAuditLogBestEffort(database, {
      actorUserId: row.user.id,
      action: "AUTH_LOGIN_SUCCESS",
      entityType: "USER",
      entityId: row.user.id,
    });
    return response.json({ user: publicUser(row.user, row.organizationId) });
  } catch (error) {
    return next(error);
  }
});

router.post("/auth/logout", async (request, response, next) => {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    await clearSession(request, response);
    return response.status(204).send();
  } catch (error) {
    return next(error);
  }
});

// Prompt J Run 2 follow-up, Task 8 (B4) — logged-in password change.
// Requires the current password, bumps credentialVersion and revokes
// every session (including the one making the request), so a password
// change made after a suspected theft signs every device out — the user
// signs in again with the new password. The per-account bucket is
// charged before the current-password check (H1), so a stolen session
// cannot be used to brute-force it. A successful change also revokes
// every outstanding PASSWORD_RESET token (M2).
router.post("/auth/change-password", async (request, response, next) => {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    const auth = await readSession(request);
    if (!auth)
      return response.status(401).json({ error: "Authentication required" });
    const input = changePasswordSchema.parse(request.body);
    const database = requireDb();
    await rateLimitAuthRequest(
      database,
      request,
      auth.email,
      "CHANGE_PASSWORD",
      "ip-only",
    );
    const [user] = await database
      .select({
        id: users.id,
        passwordHash: users.passwordHash,
        credentialVersion: users.credentialVersion,
      })
      .from(users)
      .where(eq(users.id, auth.userId))
      .limit(1);
    const attemptCount = user
      ? await chargeAuthAttemptBeforeCheck(
          database,
          auth.email,
          "CHANGE_PASSWORD",
        )
      : 0;
    if (!user || !verifyPassword(input.currentPassword, user.passwordHash)) {
      if (user) await assertChallengeAfterFailure(request, attemptCount);
      return response
        .status(401)
        .json({ error: "Current password is incorrect" });
    }
    // Context check (same rule as registration/reset): the new
    // password must not be built from the account's own email/name.
    if (
      isCommonOrPatternedPassword(input.password, {
        email: auth.email,
        displayName: auth.displayName,
      })
    )
      return response.status(400).json({ error: PASSWORD_POLICY_MESSAGE });
    await clearAuthFailuresBestEffort(database, "CHANGE_PASSWORD", auth.email);
    const changedAt = new Date();
    const changed = await database.transaction(async (tx) => {
      // M3: conditional on the hash + credentialVersion just verified,
      // so a concurrent credential change cannot be overwritten.
      const updated = await tx
        .update(users)
        .set({
          passwordHash: hashPassword(input.password),
          credentialVersion: sql`${users.credentialVersion} + 1`,
          updatedAt: changedAt,
        })
        .where(
          and(
            eq(users.id, auth.userId),
            eq(users.passwordHash, user.passwordHash),
            eq(users.credentialVersion, user.credentialVersion),
          ),
        )
        .returning({ id: users.id });
      if (!updated.length) return false;
      // Prompt J Run 3 (audit trail) — the password change and its audit
      // row commit together, so a change is never unattributed.
      await writeAuditLog(tx, {
        actorUserId: auth.userId,
        action: "AUTH_PASSWORD_CHANGE",
        entityType: "USER",
        entityId: auth.userId,
      });
      await tx.delete(authSessions).where(eq(authSessions.userId, auth.userId));
      // M2: outstanding reset links must not survive a password change.
      await tx
        .update(authTokens)
        .set({ usedAt: changedAt })
        .where(
          and(
            eq(authTokens.userId, auth.userId),
            eq(authTokens.purpose, "PASSWORD_RESET"),
            isNull(authTokens.usedAt),
          ),
        );
      return true;
    });
    if (!changed)
      return response
        .status(409)
        .json({ error: "Password was changed concurrently; sign in again" });
    await clearSession(request, response);
    return response.json({
      message: "Password changed. Sign in with your new password.",
    });
  } catch (error) {
    return next(error);
  }
});

// Prompt J Run 2 follow-up, Task 8 (B4) — list the caller's live
// sessions. Token hashes are never returned; `current` marks the session
// this request presented. Deliberately NOT rate-limited: it reads only
// the caller's own rows and creates nothing.
router.get("/auth/sessions", async (request, response, next) => {
  try {
    const auth = await readSession(request);
    if (!auth)
      return response.status(401).json({ error: "Authentication required" });
    const database = requireDb();
    const sessions = await listUserSessions(
      database,
      auth.userId,
      request.cookies?.[SESSION_COOKIE],
    );
    return response.json({ sessions });
  } catch (error) {
    return next(error);
  }
});

// Prompt J Run 2 follow-up, Task 8 (B4) — "log out everywhere": revoke
// every session for the caller, including the one making the request,
// and clear the presented cookie. Deliberately NOT rate-limited (same
// reasoning as /auth/logout): it only ever touches the caller's own
// sessions. A single-session logout stays on /auth/logout.
router.post("/auth/sessions/revoke-all", async (request, response, next) => {
  try {
    if (rejectCrossSiteRequest(request, response)) return;
    const auth = await readSession(request);
    if (!auth)
      return response.status(401).json({ error: "Authentication required" });
    const database = requireDb();
    await revokeUserSessions(database, auth.userId);
    await clearSession(request, response);
    return response.json({ message: "Signed out on all devices." });
  } catch (error) {
    return next(error);
  }
});

router.get("/auth/me", async (request, response, next) => {
  try {
    const auth = await readSession(request);
    if (!auth)
      return response.status(401).json({ error: "Authentication required" });
    return response.json({
      user: { ...auth, dashboardPath: dashboardPath(auth.role) },
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/auth/attestations/me", async (request, response, next) => {
  try {
    const auth = await readSession(request);
    if (!auth)
      return response.status(401).json({ error: "Authentication required" });
    const database = requireDb();
    const rows = await database
      .select()
      .from(userAttestations)
      .where(eq(userAttestations.userId, auth.userId))
      .orderBy(desc(userAttestations.createdAt));
    return response.json({
      attestations: rows.map((row) => ({
        id: row.id,
        type: row.attestationType,
        version: row.attestationVersion,
        source: row.source,
        attestedAt: row.attestedAt,
        createdAt: row.createdAt,
      })),
    });
  } catch (error) {
    return next(error);
  }
});

export default router;
