/**
 * Secret investor preview link (owner-approved 20 Dec 2026).
 *
 * The owner shares one private link, /preview/<long-random-token>, with
 * one investor. On open, the token is exchanged with the API for a
 * short-lived httpOnly cookie (server-validated, 24h from first open,
 * revocable by rotating the server env hash), the token is stripped
 * from the address bar, and that browser may view the full website
 * read-only. Everyone else keeps seeing Coming Soon. Nothing about the
 * token is stored in localStorage or the JS bundle.
 */

export type InvestorPreviewAccess = "checking" | "allowed" | "denied";

export const INVESTOR_PREVIEW_PATH_PREFIX = "/preview/";

export function investorPreviewTokenFromPath(pathname: string): string | null {
  if (!pathname.startsWith(INVESTOR_PREVIEW_PATH_PREFIX)) return null;
  const token = pathname.slice(INVESTOR_PREVIEW_PATH_PREFIX.length);
  if (!token || token.includes("/")) return null;
  try {
    return decodeURIComponent(token);
  } catch {
    return null;
  }
}

type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

async function previewRequest(
  fetchImpl: FetchLike,
  init: RequestInit,
): Promise<boolean> {
  const controller =
    typeof AbortController === "function" ? new AbortController() : null;
  const timeout = controller
    ? setTimeout(() => controller.abort(), 5_000)
    : null;
  try {
    const response = await fetchImpl("/api/preview/investor", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "application/json", "content-type": "application/json" },
      signal: controller?.signal,
      ...init,
    });
    if (!response.ok) return false;
    const payload = (await response.json()) as { allowed?: unknown };
    return payload?.allowed === true;
  } catch {
    return false;
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Exchange a link token for the preview cookie. Fails closed. */
export function exchangeInvestorPreviewToken(
  token: string,
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  return previewRequest(fetchImpl, {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

/** Does this browser already hold a live investor preview cookie? */
export function checkInvestorPreviewAccess(
  fetchImpl: FetchLike = fetch,
): Promise<boolean> {
  return previewRequest(fetchImpl, { method: "GET" });
}
