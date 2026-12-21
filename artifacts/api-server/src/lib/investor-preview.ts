import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { authRateLimits, type AppDb } from "@workspace/db";

/**
 * Secret investor preview link (owner-approved 20 Dec 2026).
 *
 * The public site stays Coming Soon. One bearer link, shared by the owner
 * with one investor, exchanges a long random token for a short-lived
 * httpOnly cookie that lets that browser view the full website read-only.
 *
 * Server-side only configuration (api-server Vercel project, Production):
 *   RENOVA_INVESTOR_PREVIEW_TOKEN_HASH  sha256 hex of the link token.
 *                                       The token itself is never stored,
 *                                       committed, or logged.
 *   RENOVA_INVESTOR_PREVIEW_EXPIRES_AT  ISO date-time outer bound. The
 *                                       link cannot activate after this,
 *                                       however fresh it looks.
 *   RENOVA_INVESTOR_PREVIEW_SECRET      optional extra HMAC key material
 *                                       for the preview cookie.
 *
 * Expiry is protective by default: the link activates on first open and
 * dies 24 hours after that first open (not from creation, so the owner
 * can create it ahead). First-open state lives in the existing
 * auth_rate_limits table (action INVESTOR_PREVIEW, subject = token hash,
 * windowStartedAt = first open, requestCount = preview sessions), so no
 * migration is needed. Rotating or removing the env hash revokes the
 * link and every cookie it issued, immediately.
 */

export const INVESTOR_PREVIEW_COOKIE = "nirmaq_investor_preview";
export const INVESTOR_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000;
export const INVESTOR_PREVIEW_MAX_SESSIONS = 10;
const ACTION = "INVESTOR_PREVIEW";

export type InvestorPreviewConfig = {
  tokenHash: string;
  outerExpiresAt: Date;
  secret: string;
};

export function investorPreviewConfig(
  env: NodeJS.ProcessEnv = process.env,
): InvestorPreviewConfig | null {
  const tokenHash = (env.RENOVA_INVESTOR_PREVIEW_TOKEN_HASH ?? "")
    .trim()
    .toLowerCase();
  const expiresRaw = (env.RENOVA_INVESTOR_PREVIEW_EXPIRES_AT ?? "").trim();
  if (!/^[0-9a-f]{64}$/.test(tokenHash) || !expiresRaw) return null;
  const outerExpiresAt = new Date(expiresRaw);
  if (Number.isNaN(outerExpiresAt.getTime())) return null;
  return {
    tokenHash,
    outerExpiresAt,
    secret: env.RENOVA_INVESTOR_PREVIEW_SECRET ?? "",
  };
}

export function hashInvestorPreviewToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Constant-time token check. Short tokens are refused outright. */
export function investorPreviewTokenMatches(
  token: unknown,
  config: InvestorPreviewConfig,
): boolean {
  if (typeof token !== "string" || token.length < 32 || token.length > 256)
    return false;
  return safeEqualHex(hashInvestorPreviewToken(token), config.tokenHash);
}

function cookieSignature(
  config: InvestorPreviewConfig,
  expiresAtMs: number,
): string {
  return createHmac("sha256", `${config.tokenHash}:${config.secret}`)
    .update(`investor-preview:${expiresAtMs}`)
    .digest("hex");
}

export function issueInvestorPreviewCookie(
  config: InvestorPreviewConfig,
  expiresAt: Date,
): string {
  const ms = expiresAt.getTime();
  return `v1.${ms}.${cookieSignature(config, ms)}`;
}

/** Verify a preview cookie against the CURRENT config (revoke = rotate). */
export function investorPreviewCookieValid(
  value: unknown,
  config: InvestorPreviewConfig | null,
  now = new Date(),
): boolean {
  if (!config || typeof value !== "string" || value.length > 256) return false;
  const parts = value.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") return false;
  const expiresAtMs = Number(parts[1]);
  if (!Number.isFinite(expiresAtMs)) return false;
  if (expiresAtMs <= now.getTime()) return false;
  if (expiresAtMs > config.outerExpiresAt.getTime()) return false;
  return safeEqualHex(parts[2], cookieSignature(config, expiresAtMs));
}

export type InvestorPreviewState = {
  firstOpenedAt: Date;
  expiresAt: Date;
  sessions: number;
};

/**
 * Record a preview session: first call stamps first-open, later calls
 * increment the session count. Returns null when the 24h window or the
 * session cap is exhausted. The investor may reopen on his own phone
 * inside the window; forwarding the link only helps within the same
 * 24h and counts against the same session cap.
 */
export async function recordInvestorPreviewSession(
  database: AppDb,
  config: InvestorPreviewConfig,
  now = new Date(),
): Promise<InvestorPreviewState | null> {
  if (now.getTime() >= config.outerExpiresAt.getTime()) return null;
  await database
    .insert(authRateLimits)
    .values({
      action: ACTION,
      subjectHash: config.tokenHash,
      windowStartedAt: now,
      requestCount: 0,
    })
    .onConflictDoNothing();
  const [row] = await database
    .select()
    .from(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, ACTION),
        eq(authRateLimits.subjectHash, config.tokenHash),
      ),
    )
    .orderBy(asc(authRateLimits.windowStartedAt))
    .limit(1);
  if (!row) return null;
  const firstOpenedAt = row.windowStartedAt;
  const expiresAt = new Date(
    Math.min(
      firstOpenedAt.getTime() + INVESTOR_PREVIEW_TTL_MS,
      config.outerExpiresAt.getTime(),
    ),
  );
  if (now.getTime() >= expiresAt.getTime()) return null;
  if (row.requestCount >= INVESTOR_PREVIEW_MAX_SESSIONS) return null;
  const [updated] = await database
    .update(authRateLimits)
    .set({
      requestCount: sql`${authRateLimits.requestCount} + 1`,
      updatedAt: now,
    })
    .where(eq(authRateLimits.id, row.id))
    .returning({ requestCount: authRateLimits.requestCount });
  return {
    firstOpenedAt,
    expiresAt,
    sessions: updated?.requestCount ?? row.requestCount + 1,
  };
}

export async function investorPreviewStatus(
  database: AppDb,
  config: InvestorPreviewConfig,
): Promise<InvestorPreviewState | null> {
  const [row] = await database
    .select()
    .from(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, ACTION),
        eq(authRateLimits.subjectHash, config.tokenHash),
      ),
    )
    .orderBy(asc(authRateLimits.windowStartedAt))
    .limit(1);
  if (!row) return null;
  return {
    firstOpenedAt: row.windowStartedAt,
    expiresAt: new Date(
      Math.min(
        row.windowStartedAt.getTime() + INVESTOR_PREVIEW_TTL_MS,
        config.outerExpiresAt.getTime(),
      ),
    ),
    sessions: row.requestCount,
  };
}
