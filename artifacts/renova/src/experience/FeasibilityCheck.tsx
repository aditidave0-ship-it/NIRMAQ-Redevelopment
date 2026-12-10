import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "wouter";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { ExperienceFooter, ExperienceHeader } from "./Header";
import {
  EMPTY_SOCIETY_STEP1,
  sendSocietyStep1Enquiry,
  validateSocietyStep1,
} from "./feasibility-check";
import type { SocietyStep1Details } from "./feasibility-check";

/**
 * Housing Society Step 1 (/feasibility-check).
 *
 * Aditi's specification (10 Dec 2026): one step only — the six
 * building details, then contact details and consent, submitted
 * directly as an enquiry. No Step 2, no Step 3, no on-page
 * outlook. The enquiry goes through the existing pipeline
 * (frontend -> API -> PostgreSQL -> Admin) with honest errors —
 * never fake success. The detailed feasibility study, with real
 * numbers, is done privately by the NIRMAQ team; this page
 * promises no area, entitlement, figure or return.
 */

export function FeasibilityCheckPage() {
  const [details, setDetails] =
    useState<SocietyStep1Details>(EMPTY_SOCIETY_STEP1);
  const [errors, setErrors] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);

  function setText(
    field: Exclude<keyof SocietyStep1Details, "consent">,
    value: string,
  ) {
    setDetails((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const validationErrors = validateSocietyStep1(details);
    setErrors(validationErrors);
    setSendError(null);
    if (validationErrors.length > 0) return;
    setSending(true);
    try {
      setReference(await sendSocietyStep1Enquiry(details));
    } catch (error) {
      setSendError(
        error instanceof Error
          ? error.message
          : "Your enquiry could not be saved. Please try again later.",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-info-page"
      >
        <span className="experience-eyebrow">
          For housing societies · Step 1
        </span>
        <h1>Tell us about your society.</h1>
        <p>
          One short step — six details about your building, then your
          contact details. Send it to the NIRMAQ team and we will
          review it and be in touch. The detailed feasibility study,
          with real numbers, is prepared by the NIRMAQ team — nothing
          here promises an area, an entitlement or a return.
        </p>
        <p>
          <Link href="/societies">← Back to the societies page</Link>
          {" · "}
          <Link href="/knowledge-centre/dcpr-2034">
            Read the DCPR 2034 guide →
          </Link>
        </p>

        <section
          className="experience-tentative"
          aria-label="Housing society Step 1 enquiry"
        >
          <span className="experience-eyebrow">
            Step 1 — Your building
          </span>

          {reference ? (
            <div className="experience-confirmation" role="status">
              <CheckCircle2 size={32} />
              <h2>Your enquiry is with NIRMAQ.</h2>
              <p>
                Reference: <strong>{reference}</strong>. Keep this for
                your records — the NIRMAQ team will review your
                society&rsquo;s details and be in touch.
              </p>
              <p>
                To help the team prepare, you can also{" "}
                <Link href="/societies/documents">
                  prepare your feasibility documents
                </Link>{" "}
                or give the full record on the{" "}
                <Link href="/feasibility-dashboard">
                  feasibility dashboard
                </Link>
                .
              </p>
            </div>
          ) : (
            <form className="experience-tentative-card" onSubmit={handleSubmit}>
              <h2>Your building</h2>
              <div className="experience-form-row">
                <label>
                  Plot area (square metres)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 1672"
                    value={details.plotAreaSqm}
                    onChange={(event) =>
                      setText("plotAreaSqm", event.target.value)
                    }
                  />
                </label>
              </div>

              <h3>Existing members</h3>
              <div className="experience-form-row">
                <label>
                  Number of existing members
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 40"
                    value={details.totalMembers}
                    onChange={(event) =>
                      setText("totalMembers", event.target.value)
                    }
                  />
                </label>
              </div>
              <div className="experience-form-row">
                <label>
                  Residential members
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 36"
                    value={details.residentialMembers}
                    onChange={(event) =>
                      setText("residentialMembers", event.target.value)
                    }
                  />
                </label>
                <label>
                  Commercial members
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 4"
                    value={details.commercialMembers}
                    onChange={(event) =>
                      setText("commercialMembers", event.target.value)
                    }
                  />
                </label>
              </div>

              <h3>Area consumed by existing members</h3>
              <div className="experience-form-row">
                <label>
                  Total area consumed (square metres)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 1858"
                    value={details.totalAreaSqm}
                    onChange={(event) =>
                      setText("totalAreaSqm", event.target.value)
                    }
                  />
                </label>
              </div>
              <div className="experience-form-row">
                <label>
                  Residential area (square metres)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 1672"
                    value={details.residentialAreaSqm}
                    onChange={(event) =>
                      setText("residentialAreaSqm", event.target.value)
                    }
                  />
                </label>
                <label>
                  Commercial area (square metres)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="e.g. 186"
                    value={details.commercialAreaSqm}
                    onChange={(event) =>
                      setText("commercialAreaSqm", event.target.value)
                    }
                  />
                </label>
              </div>
              <p className="experience-step-note">
                The residential and commercial figures should add up to
                each total — we check this before sending, so the team
                receives one consistent record.
              </p>
              <div className="experience-form-row">
                <label>
                  Age of building (years)
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="e.g. 32"
                    value={details.buildingAgeYears}
                    onChange={(event) =>
                      setText("buildingAgeYears", event.target.value)
                    }
                  />
                </label>
              </div>

              <h3>Your contact — so we can reply</h3>
              <div className="experience-form-row">
                <label>
                  Name of your housing society
                  <input
                    type="text"
                    autoComplete="organization"
                    placeholder="e.g. Shanti Sagar CHS"
                    value={details.societyName}
                    onChange={(event) =>
                      setText("societyName", event.target.value)
                    }
                  />
                </label>
                <label>
                  Your name
                  <input
                    type="text"
                    autoComplete="name"
                    placeholder="e.g. Anita Desai"
                    value={details.contactName}
                    onChange={(event) =>
                      setText("contactName", event.target.value)
                    }
                  />
                </label>
              </div>
              <div className="experience-form-row">
                <label>
                  Phone
                  <input
                    type="tel"
                    autoComplete="tel"
                    placeholder="e.g. 98200 12345"
                    value={details.phone}
                    onChange={(event) =>
                      setText("phone", event.target.value)
                    }
                  />
                </label>
                <label>
                  Email
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="e.g. secretary@society.in"
                    value={details.email}
                    onChange={(event) =>
                      setText("email", event.target.value)
                    }
                  />
                </label>
              </div>

              {/* Honeypot: hidden from people, filled only by bots.
                  The API rejects any submission where this has a value. */}
              <div aria-hidden="true" style={{ display: "none" }}>
                <label>
                  Website
                  <input
                    type="text"
                    tabIndex={-1}
                    autoComplete="off"
                    value={details.website}
                    onChange={(event) =>
                      setText("website", event.target.value)
                    }
                  />
                </label>
              </div>

              <label className="experience-consent">
                <input
                  type="checkbox"
                  checked={details.consent}
                  onChange={(event) =>
                    setDetails((current) => ({
                      ...current,
                      consent: event.target.checked,
                    }))
                  }
                />
                <span>
                  I confirm I am 18 or older, and NIRMAQ may contact our
                  society about this enquiry.{" "}
                  <Link href="/privacy">Read the Privacy Notice</Link>.
                </span>
              </label>

              {errors.length > 0 && (
                <div className="experience-error" role="alert">
                  <strong>Please fix the following:</strong>
                  <ul>
                    {errors.map((error) => (
                      <li key={error}>{error}</li>
                    ))}
                  </ul>
                </div>
              )}
              {sendError && (
                <p className="experience-error" role="alert">
                  {sendError} You can also email your details directly
                  to info@nirmaq.in.
                </p>
              )}

              <button
                type="submit"
                className="experience-button"
                disabled={sending}
              >
                {sending ? "Sending enquiry…" : "Send enquiry to NIRMAQ"}
                <ArrowRight size={16} />
              </button>
              <p className="experience-step-note">
                Prefer to give everything in one place?{" "}
                <Link href="/feasibility-dashboard">
                  Give your society&rsquo;s full details on the
                  feasibility dashboard →
                </Link>
              </p>
            </form>
          )}
        </section>
      </main>
      <ExperienceFooter />
    </div>
  );
}
