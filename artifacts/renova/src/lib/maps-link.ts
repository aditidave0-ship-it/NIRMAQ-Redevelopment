/**
 * Strict Google Maps link validation.
 *
 * A pasted "Google location" is rendered as a clickable link on the
 * feasibility pages and travels in the enquiry email, so a loose
 * substring check ("contains google. / maps") would let a phishing
 * URL such as https://google.com.evil.example/maps or
 * https://evil.example/?google.com/maps be presented as a Maps link.
 * Only https URLs on an exact host allowlist count, and the general
 * Google hosts must actually point at /maps.
 */

const MAPS_SHORT_HOSTS = new Set(["maps.app.goo.gl"]);
const MAPS_HOST_HOSTS = new Set(["maps.google.com"]);
const MAPS_PATH_HOSTS = new Set([
  "goo.gl",
  "www.google.com",
  "google.co.in",
  "www.google.co.in",
]);

export function isMapsLink(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  // Embedded credentials are a classic host-spoofing trick
  // (https://www.google.com@evil.example/maps) and never appear in a
  // genuine Maps share link.
  if (url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (MAPS_SHORT_HOSTS.has(host)) return url.pathname.length > 1;
  if (MAPS_HOST_HOSTS.has(host)) return true;
  if (MAPS_PATH_HOSTS.has(host))
    return url.pathname === "/maps" || url.pathname.startsWith("/maps/");
  return false;
}
