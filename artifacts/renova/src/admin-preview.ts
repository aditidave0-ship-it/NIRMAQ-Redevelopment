/**
 * Admin-only preview of the full NIRMAQ website while the public site is
 * in COMING_SOON mode.
 *
 * Access is decided by the existing server-side session: the browser asks
 * /api/auth/me with its same-origin session cookie and only an account
 * whose server-assigned role is ADMIN may preview. Nothing is stored in
 * localStorage and no preview token is placed in the URL. Every failure —
 * signed out, non-admin, API unavailable, timeout, malformed response —
 * fails closed to the public Coming Soon page.
 */

export type AdminPreviewAccess = "checking" | "allowed" | "denied";

export const ADMIN_PREVIEW_RECHECK_EVENT = "nirmaq-admin-preview-recheck";

type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<{
  ok: boolean;
  json: () => Promise<unknown>;
}>;

export function hasAdminPreviewAccess(payload: unknown): boolean {
  if (!payload || typeof payload !== "object") return false;
  const user = (payload as { user?: unknown }).user;
  if (!user || typeof user !== "object") return false;
  return (user as { role?: unknown }).role === "ADMIN";
}

export async function checkAdminPreviewAccess(
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  const timeout = controller
    ? setTimeout(() => controller.abort(), 5_000)
    : null;

  try {
    const response = await fetchImpl("/api/auth/me", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: controller?.signal,
    });
    if (!response.ok) return false;
    return hasAdminPreviewAccess(await response.json());
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}
