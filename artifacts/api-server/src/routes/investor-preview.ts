import { Router, type IRouter, type RequestHandler } from "express";
import { requireDb } from "@workspace/db";
import {
  INVESTOR_PREVIEW_COOKIE,
  investorPreviewConfig,
  investorPreviewCookieValid,
  investorPreviewStatus,
  investorPreviewTokenMatches,
  issueInvestorPreviewCookie,
  recordInvestorPreviewSession,
} from "../lib/investor-preview";
import { SESSION_COOKIE } from "../lib/session";

const router: IRouter = Router();

function cookieOptions(maxAgeMs?: number) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure:
      process.env.NODE_ENV === "production" ||
      process.env.VERCEL_ENV === "production",
    path: "/",
    ...(maxAgeMs === undefined ? {} : { maxAge: maxAgeMs }),
  };
}

function previewCookie(request: { cookies?: Record<string, unknown> }) {
  const value = request.cookies?.[INVESTOR_PREVIEW_COOKIE];
  return typeof value === "string" ? value : undefined;
}

// Exchange the secret link token for a short-lived httpOnly cookie.
// Generic refusal for every failure (unconfigured, wrong, expired, cap
// exhausted) so the endpoint is not an oracle. The token is never logged
// (request logger records path only) and never stored.
router.post("/preview/investor", async (request, response) => {
  const config = investorPreviewConfig();
  const token = (request.body as { token?: unknown } | undefined)?.token;
  if (!config || !investorPreviewTokenMatches(token, config)) {
    response.status(404).json({ error: "Not found" });
    return;
  }
  const state = await recordInvestorPreviewSession(requireDb(), config);
  if (!state) {
    response.status(404).json({ error: "Not found" });
    return;
  }
  response.cookie(
    INVESTOR_PREVIEW_COOKIE,
    issueInvestorPreviewCookie(config, state.expiresAt),
    cookieOptions(Math.max(0, state.expiresAt.getTime() - Date.now())),
  );
  response.json({
    allowed: true,
    expiresAt: state.expiresAt.toISOString(),
  });
});

// Is this browser inside a live investor preview? Also returns the
// first-opened / expires / sessions status to the link holder.
router.get("/preview/investor", async (request, response) => {
  const config = investorPreviewConfig();
  if (!investorPreviewCookieValid(previewCookie(request), config)) {
    response.json({ allowed: false });
    return;
  }
  const status = config
    ? await investorPreviewStatus(requireDb(), config).catch(() => null)
    : null;
  response.json({
    allowed: true,
    firstOpenedAt: status?.firstOpenedAt.toISOString() ?? null,
    expiresAt: status?.expiresAt.toISOString() ?? null,
    sessions: status?.sessions ?? null,
  });
});

router.delete("/preview/investor", (_request, response) => {
  response.clearCookie(INVESTOR_PREVIEW_COOKIE, cookieOptions());
  response.status(204).end();
});

/**
 * View-only enforcement: a browser holding only an investor preview
 * cookie (no signed-in session) may read, never write. Enquiry,
 * registration, privacy, payment and every other mutation is refused
 * server-side, whatever the frontend shows. Signed-in accounts are
 * unaffected; admin routes still require an ADMIN session as before.
 */
export const investorPreviewReadOnlyGuard: RequestHandler = (
  request,
  response,
  next,
) => {
  if (request.method === "GET" || request.method === "HEAD") return next();
  if (request.path.startsWith("/preview/investor")) return next();
  const session = request.cookies?.[SESSION_COOKIE];
  if (typeof session === "string" && session.length > 0) return next();
  if (
    investorPreviewCookieValid(
      previewCookie(request),
      investorPreviewConfig(),
    )
  ) {
    response.status(403).json({
      error: "Investor preview is view-only",
      code: "INVESTOR_PREVIEW_READ_ONLY",
    });
    return;
  }
  next();
};

export default router;
