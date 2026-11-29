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
 * Why localStorage and not the Phase B ledger: the ledger
 * (artifacts/api-server/src/lib/consent-policy.ts) is server-side only, its
 * only purpose is ENQUIRY_RESPONSE, and no browser endpoint exists to check
 * it. The ledger extension is recorded as follow-up in the addendum pack.
 * Default is deny: no choice stored means no analytics.
 */

const ANALYTICS_CONSENT_KEY = "nirmaq-analytics-consent";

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
 * Record the visitor's choice. Accepting triggers initAnalytics(); declining
 * never loads anything and leaves any not-yet-loaded tag unloaded.
 */
export function setAnalyticsConsent(value: AnalyticsConsent): void {
  try {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, value);
  } catch {
    // Storage unavailable (private mode, blocked cookies): treat as no
    // consent. initAnalytics() will refuse to load.
    return;
  }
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

  const measurementId = import.meta.env.VITE_GA4_MEASUREMENT_ID as
    | string
    | undefined;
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
