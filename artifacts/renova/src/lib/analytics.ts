/**
 * GA4 — PREPARED BUT OFF.
 *
 * This module never loads Google Analytics by itself. initAnalytics() returns
 * false — and loads nothing — unless BOTH hold:
 *   1. the visitor accepted analytics in the consent banner
 *      (localStorage key "nirmaq-analytics-consent" === "granted"), and
 *   2. a Measurement ID is configured via VITE_GA4_MEASUREMENT_ID.
 *
 * There is no hard-coded Measurement ID in this file: Aditi creates the GA4
 * property and supplies the ID (format G-XXXXXXXXXX) as an environment
 * variable. Without it, this module is inert.
 *
 * Prompt J Run 4 (H3-1): consent is no longer localStorage-only. Every
 * choice is also recorded server-side — POST /privacy/consent/analytics
 * (ledger row for signed-in visitors, server record keyed by the browser
 * visitor id for anonymous ones) — and the banner / privacy page fetch
 * the server choice on load and adopt it, so a withdrawal survives the
 * visitor clearing localStorage. The visitor id itself is NOT created
 * pre-consent: it is minted only when a choice is recorded, or reused
 * if one already exists — a first-time visitor who has not chosen gets
 * no identifier and no consent-record request. Withdrawing (choice "denied") never
 * loads the tag; a tag already loaded in this page load is not unloaded
 * by withdrawing, but no further page load will load it again. The CSP
 * (H3-2, vercel.json) allows the tag hosts ONLY because this withdrawal
 * path exists — never widen the CSP without it.
 * Default is deny: no choice stored means no analytics.
 */

const ANALYTICS_CONSENT_KEY = "nirmaq-analytics-consent";
const ANALYTICS_VISITOR_KEY = "nirmaq-analytics-visitor";

export type AnalyticsConsent = "granted" | "denied";

/** The visitor's stored analytics choice, or null if they have not chosen. */
export function getAnalyticsConsent(): AnalyticsConsent | null {
  try {
    const value = window.localStorage.getItem(ANALYTICS_CONSENT_KEY);
    return value === "granted" || value === "denied" ? value : null;
  } catch {
    return null;
  }
}

/**
 * The browser visitor id: a random UUID kept in localStorage, used ONLY
 * to key the server-side analytics-consent record for anonymous visitors.
 * It identifies a browser, not a person — no email or account is attached
 * to it server-side. It is created only after a consent choice (see
 * recordAnalyticsConsent); peeking never creates one.
 */
export function getExistingAnalyticsVisitorId(): string | null {
  try {
    const existing = window.localStorage.getItem(ANALYTICS_VISITOR_KEY);
    return existing && /^[A-Za-z0-9-]{8,128}$/.test(existing) ? existing : null;
  } catch {
    return null;
  }
}

function ensureAnalyticsVisitorId(): string {
  const existing = getExistingAnalyticsVisitorId();
  if (existing) return existing;
  try {
    const id =
      typeof window.crypto?.randomUUID === "function"
        ? window.crypto.randomUUID()
        : `visitor-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.localStorage.setItem(ANALYTICS_VISITOR_KEY, id);
    return id;
  } catch {
    return "unknown-visitor";
  }
}

/**
 * The visitor id if one already exists or a choice has been made;
 * null pre-consent, so callers cannot mint an identifier by accident.
 */
export function getAnalyticsVisitorId(): string | null {
  const existing = getExistingAnalyticsVisitorId();
  if (existing) return existing;
  return getAnalyticsConsent() !== null ? ensureAnalyticsVisitorId() : null;
}

/** Record the choice server-side (best-effort — the local gate below applies immediately regardless). */
export async function recordAnalyticsConsent(
  value: AnalyticsConsent,
): Promise<void> {
  try {
    await fetch("/api/privacy/consent/analytics", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        // Recording a choice is the moment the id may be created.
        visitorId: ensureAnalyticsVisitorId(),
        choice: value,
      }),
    });
  } catch {
    // The server record is best-effort from the browser: the localStorage
    // gate is what enforces the choice in this browser, and the next page
    // load re-syncs from the server.
    return;
  }
}

/** The visitor's server-side choice, or null if none is recorded. */
export async function fetchServerAnalyticsConsent(): Promise<AnalyticsConsent | null> {
  // Pre-consent there is no visitor id and nothing to look up: do not
  // create an identifier (or a server record) just to ask.
  const visitorId = getAnalyticsVisitorId();
  if (!visitorId) return null;
  try {
    const response = await fetch(
      `/api/privacy/consent/analytics?visitorId=${encodeURIComponent(visitorId)}`,
      { method: "GET", credentials: "same-origin" },
    );
    if (!response.ok) return null;
    const result = (await response.json()) as { choice?: unknown };
    return result.choice === "granted" || result.choice === "denied"
      ? result.choice
      : null;
  } catch {
    return null;
  }
}

/**
 * Record the visitor's choice. Accepting triggers initAnalytics(); declining
 * never loads anything and leaves any not-yet-loaded tag unloaded. The
 * choice is stored locally (the enforcement gate) and recorded server-side
 * (the withdrawal path) — the POST is fire-and-forget so a slow or failed
 * record never blocks the banner.
 */
export function setAnalyticsConsent(value: AnalyticsConsent): void {
  try {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, value);
  } catch {
    // Storage unavailable (private mode, blocked cookies): treat as no
    // consent. initAnalytics() will refuse to load.
    return;
  }
  void recordAnalyticsConsent(value);
  if (value === "granted") initAnalytics();
}

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

let analyticsLoaded = false;

/**
 * Load the gtag script and configure GA4. Returns true only if the script was
 * loaded (or was already loaded). Returns false — loading nothing — when
 * consent is not granted or no valid Measurement ID is configured.
 */
export function initAnalytics(): boolean {
  if (analyticsLoaded) return true;
  if (typeof window === "undefined") return false;
  if (getAnalyticsConsent() !== "granted") return false;

  const measurementId = (
    typeof import.meta.env === "object"
      ? import.meta.env.VITE_GA4_MEASUREMENT_ID
      : undefined
  ) as string | undefined;
  if (!measurementId || !/^G-[A-Z0-9]{4,}$/.test(measurementId)) return false;

  window.dataLayer = window.dataLayer ?? [];
  window.gtag = (...args: unknown[]) => {
    window.dataLayer?.push(args);
  };
  window.gtag("js", new Date());
  window.gtag("config", measurementId, { anonymize_ip: true });

  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
  document.head.appendChild(script);
  analyticsLoaded = true;
  return true;
}
