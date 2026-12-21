import { useEffect, useState } from "react";
import { Link } from "wouter";
import { ExperienceFooter, ExperienceHeader } from "./Header";
import {
  fetchServerAnalyticsConsent,
  getAnalyticsConsent,
  setAnalyticsConsent,
  type AnalyticsConsent,
} from "../lib/analytics";

type PageName = "privacy" | "terms" | "grievance";

const pageContent: Record<
  PageName,
  { eyebrow: string; title: string; intro: string }
> = {
  privacy: {
    eyebrow: "PRIVACY · DRAFT",
    title: "Privacy information",
    intro:
      "This page is a draft framework for review. It is not a final privacy notice and should not be treated as legal advice.",
  },
  terms: {
    eyebrow: "TERMS · DRAFT",
    title: "Terms of use",
    intro:
      "These terms are placeholders for owner and Indian privacy counsel review. They do not yet define the final terms for using NIRMAQ.",
  },
  grievance: {
    eyebrow: "GRIEVANCE CONTACT · DRAFT",
    title: "Contact NIRMAQ about a concern",
    intro:
      "The contact details below must be completed by the owner before this page is presented as an official grievance channel.",
  },
};

export function PrivacyPage({ page }: { page: PageName }) {
  const content = pageContent[page];
  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-info-page"
      >
        <span className="experience-eyebrow">{content.eyebrow}</span>
        <h1>{content.title}</h1>
        <p>{content.intro}</p>
        {page === "privacy" && <PrivacyDraft />}
        {page === "terms" && <TermsDraft />}
        {page === "grievance" && <GrievanceDraft />}
      </main>
      <ExperienceFooter />
    </div>
  );
}

function PrivacyDraft() {
  return (
    <div className="experience-benefits">
      <article>
        <h2>Information NIRMAQ may receive</h2>
        <p>
          Depending on how you use the current site, this can include contact
          details and enquiry messages, account and organization details,
          Society property information, professional profile information and
          documents you choose to provide.
        </p>
      </article>
      <article>
        <h2>Why it is used and who may access it</h2>
        <p>
          Enquiry details are submitted so NIRMAQ can respond to the enquiry.
          Account, profile and property details support the platform features
          you use. Access depends on the relevant feature and account role; the
          final purposes, recipients and disclosures need owner and counsel
          review.
        </p>
      </article>
      <article>
        <h2>Enquiry delivery — Web3Forms</h2>
        <p>
          Website enquiries (contact, registration, feasibility and
          requirement forms) are delivered by{" "}
          <strong>Web3Forms</strong>, our enquiry delivery processor, to
          NIRMAQ&apos;s email inbox at info@nirmaq.in. Web3Forms
          processes the details you submit only to deliver that email.
          NIRMAQ&apos;s email inbox is the{" "}
          <strong>system of record for enquiries</strong> — enquiries are
          not stored in a website database. If you would rather not use
          the form processor, email info@nirmaq.in directly.
        </p>
      </article>
      <article>
        <h2>Storage and retention</h2>
        <p>
          Enquiries are held in NIRMAQ&apos;s email inbox (see above).
          Account and platform records are designed to use NIRMAQ&apos;s
          API and database. Drafts you prepare on feasibility pages are
          saved only in your own browser, expire after 30 days, and are
          cleared from your device once sent. Do not submit sensitive
          documents through a feature unless it explicitly confirms that
          secure upload is enabled.
        </p>
        <p>
          <strong>Retention period:</strong> [OWNER: specify periods by data
          type and purpose]
        </p>
      </article>
      <article>
        <h2>Privacy contact</h2>
        <p>
          <strong>Legal entity:</strong> [OWNER: provide the responsible legal
          entity name]
        </p>
        <p>
          <strong>Grievance officer:</strong> [OWNER: provide the appointed
          officer&apos;s name and contact email]
        </p>
      </article>
      <article>
        <h2>Before publication</h2>
        <p>
          [INDIAN PRIVACY COUNSEL: review the purposes, legal basis, notice,
          recipients, retention, rights process, security disclosures and
          applicable commencement requirements.]
        </p>
      </article>
      <article>
        <h2>Analytics and cookies</h2>
        <p>
          NIRMAQ uses Google Analytics (GA4) only to understand which pages
          visitors find useful — page views, with IP addresses anonymised.
          Analytics runs only if you accept it, and only once a Measurement
          ID is configured. <strong>No Measurement ID is configured today,
          so nothing is collected at all</strong>, accepted or not.
        </p>
        <p>
          Your choice is stored in your browser and recorded on
          NIRMAQ&apos;s server, so withdrawing it holds even if you clear
          your browser storage. Withdrawing stops any future collection; a
          tag already loaded on the current page is not unloaded by
          withdrawing, but no later page load will load it again.
        </p>
        <AnalyticsChoiceControls />
      </article>
      <article>
        <h2>File a privacy request</h2>
        <p>
          Ask NIRMAQ to show, correct or delete the personal data it holds about
          you. <Link href="/privacy/request">File a privacy request →</Link>{" "}
          To raise a concern, see{" "}
          <Link href="/grievance">grievance redressal →</Link>
        </p>
      </article>
    </div>
  );
}

// Prompt J Run 4 (H3-1) — the withdrawal control. Shows the visitor's
// current analytics choice (server choice wins over the browser's) and
// lets them change it at any time. Withdrawing calls setAnalyticsConsent,
// which records the withdrawal server-side as well as locally.
function AnalyticsChoiceControls() {
  const [choice, setChoice] = useState<AnalyticsConsent | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetchServerAnalyticsConsent().then((serverChoice) => {
      if (cancelled) return;
      setChoice(serverChoice ?? getAnalyticsConsent());
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  function choose(value: AnalyticsConsent) {
    setAnalyticsConsent(value);
    setChoice(value);
  }

  return (
    <p>
      Your current analytics choice:{" "}
      <strong>
        {!loaded
          ? "checking…"
          : choice === "granted"
            ? "accepted"
            : choice === "denied"
              ? "declined"
              : "not chosen yet"}
      </strong>
      .{" "}
      <button
        type="button"
        className="experience-text-link"
        onClick={() => choose("denied")}
      >
        Withdraw analytics consent
      </button>{" "}
      <button
        type="button"
        className="experience-text-link"
        onClick={() => choose("granted")}
      >
        Accept analytics
      </button>{" "}
      <button
        type="button"
        className="experience-text-link"
        onClick={() =>
          window.dispatchEvent(
            new Event("nirmaq:reopen-analytics-consent"),
          )
        }
      >
        Re-open the consent banner
      </button>
    </p>
  );
}

function TermsDraft() {
  return (
    <div className="experience-benefits">
      <article>
        <h2>Draft status</h2>
        <p>
          This placeholder does not establish final service terms, eligibility,
          professional responsibilities, fees, dispute resolution or liability
          arrangements.
        </p>
      </article>
      <article>
        <h2>Owner details to provide</h2>
        <p>
          <strong>Legal entity:</strong> [OWNER: provide the entity name and
          registered address]
        </p>
        <p>
          <strong>Contact:</strong> [OWNER: provide the official support
          contact]
        </p>
      </article>
      <article>
        <h2>Review required</h2>
        <p>
          [INDIAN COUNSEL: prepare and review terms covering platform roles,
          user submissions, third-party professionals, fees if any, account
          closure, complaints, governing law and dispute handling.]
        </p>
      </article>
    </div>
  );
}

function GrievanceDraft() {
  return (
    <div className="experience-benefits">
      <article>
        <h2>Details required before this is active</h2>
        <p>
          <strong>Responsible legal entity:</strong> [OWNER: provide entity
          name]
        </p>
        <p>
          <strong>Grievance officer:</strong> [OWNER: provide full name]
        </p>
        <p>
          <strong>Email address:</strong> [OWNER: provide monitored official
          email]
        </p>
        <p>
          <strong>Postal address:</strong> [OWNER: provide business
          correspondence address, if applicable]
        </p>
      </article>
      <article>
        <h2>Review required</h2>
        <p>
          [INDIAN PRIVACY COUNSEL: confirm the applicable grievance process,
          response periods, escalation details and required public disclosures.]
        </p>
      </article>
    </div>
  );
}
