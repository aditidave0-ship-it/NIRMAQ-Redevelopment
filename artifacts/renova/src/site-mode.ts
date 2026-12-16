/**
 * Reversible public-site switch for NIRMAQ.
 *
 * Set VITE_NIRMAQ_SITE_MODE in the existing Vercel `renova` project and
 * redeploy that same project:
 *   COMING_SOON — public routes show the Coming Soon page; the authorised
 *                 workspace at /platform/live remains available and a
 *                 signed-in ADMIN may preview the full website.
 *   LIVE        — the full existing public website is shown again.
 *
 * The default is deliberately COMING_SOON. Only an explicit LIVE value
 * opens the public site, so a missing or mistyped value cannot accidentally
 * publish pages the owner intended to restrict. This is a presentation
 * switch only: it does not change the domain, hosting, API, database,
 * authentication, or role permissions.
 */

export type SiteMode = "COMING_SOON" | "LIVE";

export const COMING_SOON_HEADLINE = "REDEVELOPMENT, REIMAGINED.";
export const COMING_SOON_SUPPORTING_HEADLINE =
  "Something New Is Taking Shape.";
export const ADMIN_WORKSPACE_PATH = "/platform/live";

export function resolveSiteMode(value: unknown): SiteMode {
  return typeof value === "string" && value.trim().toUpperCase() === "LIVE"
    ? "LIVE"
    : "COMING_SOON";
}

export const SITE_MODE: SiteMode = resolveSiteMode(
  typeof import.meta.env === "object"
    ? import.meta.env.VITE_NIRMAQ_SITE_MODE
    : undefined,
);

export function isAdminWorkspacePath(pathname: string): boolean {
  return (
    pathname === ADMIN_WORKSPACE_PATH ||
    pathname === `${ADMIN_WORKSPACE_PATH}/`
  );
}

export function shouldShowComingSoon(
  pathname: string,
  mode: SiteMode = SITE_MODE,
): boolean {
  return mode === "COMING_SOON" && !isAdminWorkspacePath(pathname);
}
