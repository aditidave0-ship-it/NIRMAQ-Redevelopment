import { BRAND_NAME } from "../brand";
import {
  COMING_SOON_HEADLINE,
  COMING_SOON_SUPPORTING_HEADLINE,
} from "../site-mode";
import "./coming-soon.css";

/**
 * Temporary public face of NIRMAQ while SITE_MODE is COMING_SOON.
 * It intentionally has no public navigation or enquiry form. Authorised
 * administrators continue to use the existing /platform/live workspace.
 */
export function ComingSoonPage() {
  return (
    <main className="nirmaq-coming-soon" id="main-content">
      <div className="nirmaq-coming-soon-card">
        <img
          className="nirmaq-coming-soon-logo"
          src="/brand/nirmaq-logo-navy.png"
          alt={BRAND_NAME}
          width={720}
          height={353}
          decoding="async"
        />
        <p className="nirmaq-coming-soon-eyebrow">Coming Soon</p>
        <h1>{COMING_SOON_HEADLINE}</h1>
        <p className="nirmaq-coming-soon-supporting">
          {COMING_SOON_SUPPORTING_HEADLINE}
        </p>
      </div>
    </main>
  );
}
