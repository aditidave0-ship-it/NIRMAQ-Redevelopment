// Origin/CSRF guard for state-changing public routes, extracted from
// routes/auth.ts (login CSRF, Prompt J Run 3) so the society enquiry
// routes reuse the exact same check instead of a second spelling of it.
//
// A cross-site form POST can drive a victim's browser at these
// endpoints. SameSite=Lax blocks a cross-site request from SENDING the
// session cookie, but not from SETTING one, and the public society form
// needs no cookie at all — so when Origin (or, failing that, Referer) is
// present it must name an origin the team configured: the CORS
// allow-list, or the app URL. Requests with neither header (curl,
// server-to-server, the staging runner, undici fetch) are unaffected,
// and normal browser use from the site keeps working.

export function requestOrigin(request: {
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

export function isAllowedRequestOrigin(
  origin: string,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const allowed = new Set<string>();
  for (const item of (env.CORS_ORIGINS ?? "").split(",")) {
    const value = item.trim().replace(/\/$/, "");
    if (value) allowed.add(value);
  }
  const appUrl = env.RENOVA_APP_URL?.trim().replace(/\/$/, "");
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
export function rejectCrossSiteRequest(
  request: { get(name: string): string | undefined },
  response: { status(code: number): { json(body: unknown): unknown } },
): boolean {
  const origin = requestOrigin(request);
  if (origin === null || isAllowedRequestOrigin(origin)) return false;
  response.status(403).json({ error: "Request origin is not allowed" });
  return true;
}
