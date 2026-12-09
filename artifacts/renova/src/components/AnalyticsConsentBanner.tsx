import { useEffect, useState } from "react";
import {
  fetchServerAnalyticsConsent,
  getAnalyticsConsent,
  setAnalyticsConsent,
} from "../lib/analytics";

/**
 * Analytics consent banner — PREPARED BUT OFF.
 * Shows only until the visitor chooses. Accepting stores "granted" and loads
 * GA4 (only if a Measurement ID is configured — see analytics.ts).
 * Declining stores "denied" and nothing is ever loaded. No choice stored
 * means no analytics: default is deny.
 *
 * Prompt J Run 4 (H3-1): the banner is re-openable and server-aware. On
 * mount it fetches the server-side choice and adopts it when present — a
 * withdrawal recorded on another device or after localStorage was cleared
 * still holds. The privacy page re-opens the banner by dispatching a
 * "nirmaq:reopen-analytics-consent" window event (see PrivacyPages.tsx),
 * so a visitor who already chose can change their mind at any time.
 *
 * Styling note: no reusable banner class exists in the experience CSS (the
 * only banner class, .experience-demo-banner, is a yellow demo-data warning
 * and would mislead here), so this banner uses the locked design tokens
 * directly — ivory paper, navy ink, hairline sand border, the site's primary
 * button class for Accept. No new visual language is introduced.
 */
export function AnalyticsConsentBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // Server choice wins: adopt it locally, then hide the banner.
    void fetchServerAnalyticsConsent().then((serverChoice) => {
      if (cancelled) return;
      if (serverChoice !== null) {
        try {
          window.localStorage.setItem(
            "nirmaq-analytics-consent",
            serverChoice,
          );
        } catch {
          // Storage unavailable: the banner still hides — the server
          // record holds the choice, and initAnalytics() re-checks it.
        }
        setVisible(false);
      } else {
        setVisible(getAnalyticsConsent() === null);
      }
    });
    const reopen = () => setVisible(true);
    window.addEventListener("nirmaq:reopen-analytics-consent", reopen);
    return () => {
      cancelled = true;
      window.removeEventListener("nirmaq:reopen-analytics-consent", reopen);
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      className="analytics-consent-banner"
      role="region"
      aria-label="Analytics consent"
      style={{
        position: "fixed",
        left: 16,
        right: 16,
        bottom: 16,
        zIndex: 100,
        maxWidth: 640,
        margin: "0 auto",
        background: "#FFFDF9",
        color: "#141D39",
        border: "1px solid #E7E0D6",
        borderRadius: 18,
        padding: "18px 22px",
        display: "flex",
        flexWrap: "wrap",
        gap: 12,
        alignItems: "center",
        justifyContent: "space-between",
        boxShadow: "0 12px 30px rgba(41, 54, 80, 0.07)",
      }}
    >
      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, flex: "1 1 280px" }}>
        NIRMAQ would use Google Analytics to understand which pages visitors
        find useful. Analytics only runs if you accept — declining changes
        nothing.
      </p>
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <button
          type="button"
          className="experience-button"
          onClick={() => {
            setAnalyticsConsent("granted");
            setVisible(false);
          }}
        >
          Accept analytics
        </button>
        <button
          type="button"
          className="experience-button"
          onClick={() => {
            setAnalyticsConsent("denied");
            setVisible(false);
          }}
        >
          Decline
        </button>
      </div>
    </div>
  );
}
