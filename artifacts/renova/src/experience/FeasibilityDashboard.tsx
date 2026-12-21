import { useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent } from "react";
import { Link } from "wouter";
import {
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  FileUp,
  Printer,
} from "lucide-react";
import { ExperienceFooter, ExperienceHeader } from "./Header";
import { sendRequirementEnquiry } from "./requirement-enquiry";
import {
  draftString,
  draftStringArray,
  isRecord,
  unwrapDraft,
  wrapDraft,
} from "../lib/draft-storage";
import {
  DISTRICT_OPTIONS,
  EMPTY_DASHBOARD_ANSWERS,
  EMPTY_DASHBOARD_CONTACT,
  PROPERTY_CARD_OPTIONS,
  ROAD_WIDTH_OPTIONS,
  TALUKA_OPTIONS,
  buildDashboardEnquiryDetails,
  carpetTotalSqm,
  dashboardReadiness,
  isMapsLink,
  membersTotal,
  validateDashboardSendFields,
  villagesForTaluka,
} from "./feasibility-dashboard";
import type {
  DashboardAnswers,
  DashboardContact,
} from "./feasibility-dashboard";
import {
  DOCUMENT_EXTENSIONS,
  DOCUMENT_MIME_TYPES,
  MAX_UPLOAD_BYTES,
  PHONE_PATTERN,
  focusFirstFieldError,
  validateFileSelection,
  type FieldErrors,
} from "../lib/validation";

/**
 * Feasibility Dashboard (/feasibility-dashboard).
 *
 * The society contact-person dashboard — the standalone file Aditi
 * sent on 27 Nov 2026, as a page on the site in its approved no-box
 * "Society File" look. The society fills it in here. The NIRMAQ
 * team sees the record through the enquiry, at info@nirmaq.in —
 * there is no team view on this page (Aditi, 27 Nov 2026).
 *
 * Honest about what this page does and does not do: the working
 * record is saved on the visitor's own device only while they
 * prepare it. Sending the record goes through the existing
 * requirement enquiry pipeline — the details travel in the enquiry,
 * and the files themselves are emailed by the society to
 * info@nirmaq.in. A failed send shows an honest error with the email
 * fallback, never fake success. Nothing here promises an area, an
 * FSI, or a return — the totals shown are the society's own figures
 * added up, nothing more.
 */

const STORAGE_KEY = "nirmaq.feasibility-dashboard.v1";
const FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png";

type SavedState = {
  answers: DashboardAnswers;
  contact: DashboardContact;
};

const ANSWER_STRING_FIELDS = [
  "contactPerson",
  "societyName",
  "ctsNumber",
  "district",
  "taluka",
  "village",
  "address",
  "googleLocation",
  "propertyCard",
  "plotAreaSqm",
  "roadWidth",
  "resMembers",
  "resArea",
  "comMembers",
  "comArea",
  "additionalInfo",
] as const;

function loadSavedState(): SavedState {
  const empty: SavedState = {
    answers: EMPTY_DASHBOARD_ANSWERS,
    contact: EMPTY_DASHBOARD_CONTACT,
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return empty;
    // 30-day expiry (legacy unwrapped drafts still load once); an
    // expired or malformed draft is removed, never half-trusted.
    const parsed = unwrapDraft(raw);
    if (!isRecord(parsed)) {
      window.localStorage.removeItem(STORAGE_KEY);
      return empty;
    }
    const storedAnswers = isRecord(parsed.answers) ? parsed.answers : {};
    const storedContact = isRecord(parsed.contact) ? parsed.contact : {};
    const answers: DashboardAnswers = { ...EMPTY_DASHBOARD_ANSWERS };
    for (const field of ANSWER_STRING_FIELDS)
      answers[field] = draftString(storedAnswers[field]);
    answers.conveyanceFiles = draftStringArray(storedAnswers.conveyanceFiles);
    answers.dpRemarkFiles = draftStringArray(storedAnswers.dpRemarkFiles);
    return {
      answers,
      contact: {
        role: draftString(storedContact.role, 120),
        phone: draftString(storedContact.phone, 40),
        email: draftString(storedContact.email, 320),
        // Consent is never restored from storage — it must be given
        // afresh for each send.
        consent: false,
      },
    };
  } catch {
    return empty;
  }
}

export function FeasibilityDashboardPage() {
  const [saved] = useState(loadSavedState);
  const [answers, setAnswers] = useState<DashboardAnswers>(saved.answers);
  const [contact, setContact] = useState<DashboardContact>(saved.contact);
  const [sendErrors, setSendErrors] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const submittingRef = useRef(false);
  const fieldError = (field: string) =>
    fieldErrors[field] ? (
      <span className="experience-field-error" id={`dashboard-${field}-error`}>
        {fieldErrors[field]}
      </span>
    ) : null;
  const invalid = (field: string) => ({
    "aria-invalid": Boolean(fieldErrors[field]) || undefined,
    "aria-describedby": fieldErrors[field] ? `dashboard-${field}-error` : undefined,
  });
  const [sending, setSending] = useState(false);
  const [sentReference, setSentReference] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  // Honeypot — deliberately never saved in the local draft.
  const [website, setWebsite] = useState("");

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        wrapDraft({ answers, contact: { ...contact, consent: false } }),
      );
    } catch {
      // Saving on this device is a convenience, not the handover — a
      // full or blocked local store must never break the page.
    }
  }, [answers, contact]);

  const readiness = dashboardReadiness(answers);
  const members = membersTotal(answers);
  const carpetTotal = carpetTotalSqm(answers);

  // The Village dropdown follows the Taluka picked — and a village saved
  // on this device before the dropdown existed (typed free text) is kept
  // as a choice rather than silently dropped.
  const villageOptions = villagesForTaluka(answers.taluka);
  const villageChoices =
    answers.village !== "" && !villageOptions.includes(answers.village)
      ? [answers.village, ...villageOptions]
      : villageOptions;

  function setText(
    field:
      | "contactPerson"
      | "societyName"
      | "ctsNumber"
      | "district"
      | "taluka"
      | "village"
      | "address"
      | "googleLocation"
      | "propertyCard"
      | "plotAreaSqm"
      | "roadWidth"
      | "resMembers"
      | "resArea"
      | "comMembers"
      | "comArea"
      | "additionalInfo",
    value: string,
  ) {
    setAnswers((current) => ({ ...current, [field]: value }));
  }

  function handleFiles(
    field: "conveyanceFiles" | "dpRemarkFiles",
    event: ChangeEvent<HTMLInputElement>,
  ) {
    const files = event.target.files;
    if (!files || files.length === 0) return;
    const fileError = validateFileSelection(Array.from(files), {
      label: "document",
      extensions: DOCUMENT_EXTENSIONS,
      mimeTypes: DOCUMENT_MIME_TYPES,
      maxBytes: MAX_UPLOAD_BYTES,
      maxCount: 20,
    });
    if (fileError) {
      setFieldErrors((current) => ({ ...current, [field]: fileError }));
      event.target.value = "";
      return;
    }
    setFieldErrors((current) => ({ ...current, [field]: "" }));
    const names = Array.from(files, (file) => file.name);
    setAnswers((current) => ({
      ...current,
      [field]: [...current[field], ...names],
    }));
    event.target.value = "";
  }

  function removeFile(
    field: "conveyanceFiles" | "dpRemarkFiles",
    index: number,
  ) {
    setAnswers((current) => ({
      ...current,
      [field]: current[field].filter((_, i) => i !== index),
    }));
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    if (submittingRef.current) return; // prevent double submit
    const fields = validateDashboardSendFields(answers, contact);
    setFieldErrors(fields);
    setSendErrors(Object.values(fields));
    setSendError(null);
    if (Object.keys(fields).length > 0) {
      focusFirstFieldError(document, fields);
      return;
    }
    submittingRef.current = true;
    setSending(true);
    try {
      const reference = await sendRequirementEnquiry({
        ...buildDashboardEnquiryDetails(answers, contact),
        website,
      });
      // Clear-on-submit: the record now lives in NIRMAQ's email, so
      // the on-device draft (contact details included) is removed.
      // The in-memory copy stays for printing; the autosave effect
      // only runs again if the visitor edits something.
      try {
        window.localStorage.removeItem(STORAGE_KEY);
      } catch {
        // Storage unavailable — nothing to clear.
      }
      setSentReference(reference);
    } catch (error) {
      setSendError(
        error instanceof Error
          ? error.message
          : "Your record could not be sent. Please try again later.",
      );
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  }

  function renderFileField(
    field: "conveyanceFiles" | "dpRemarkFiles",
    label: string,
    hint: string,
  ) {
    const files = answers[field];
    return (
      <>
        <p className="no-print">
          <label className="experience-button">
            <FileUp size={16} />
            {files.length === 0 ? "Choose files" : "Choose more files"}
            <input
              type="file"
              accept={FILE_ACCEPT}
              multiple
              hidden
              onChange={(event) => handleFiles(field, event)}
            />
          </label>
          {fieldError(field)}
        </p>
        {files.length > 0 ? (
          <ul className="experience-dashboard-filelist">
            {files.map((name, index) => (
              <li key={`${field}-${index}`}>
                <span>{name}</span>
                <button
                  type="button"
                  className="experience-text-button"
                  onClick={() => removeFile(field, index)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="experience-step-note">{hint}</p>
        )}
      </>
    );
  }

  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-info-page experience-feasibility-dashboard"
      >
        <div className="print-only">
          <h2>NIRMAQ.IN — Society Feasibility Dashboard</h2>
          <p>
            For the Managing Committee — your society and property details
            for feasibility preparation. Complete online at
            nirmaq.in/feasibility-dashboard.
          </p>
        </div>
        <span className="experience-eyebrow">
          For housing societies · Feasibility dashboard
        </span>
        <h1>Your feasibility dashboard.</h1>
        <p>
          Start with your society and property information. Request an
          assessment from the NIRMAQ team to understand the next steps.
          Feasibility requires professional review — no automated
          development potential or financial projections are promised.
        </p>
        <p>
          <Link href="/">← Back to the homepage</Link>
          {" · "}
          <Link href="/feasibility-check">
            See the feasibility check →
          </Link>
        </p>
        <p className="experience-step-note">
          This page saves your record on this device only while you
          prepare it (for up to 30 days, and it is cleared from this
          device once sent). Sending delivers it via Web3Forms, our
          enquiry delivery processor, to NIRMAQ&rsquo;s email inbox;
          the files themselves you email to info@nirmaq.in.
        </p>

        <>
            <section
              className={`experience-tentative-result ${
                readiness.ready
                  ? "experience-tentative-result--favourable"
                  : "experience-tentative-result--challenging"
              }`}
              aria-label="Readiness for the team to review"
            >
              <ClipboardCheck size={26} />
              <span className="experience-eyebrow">
                Readiness for the team to review
              </span>
              <h3>
                {readiness.ready
                  ? "Ready for the team to review"
                  : `${readiness.sectionsGiven} of ${readiness.sectionsTotal} sections given`}
              </h3>
              <p>
                Society details and members are what the team needs first —
                documents and notes can follow.
              </p>
              {!readiness.ready && (
                <ul>
                  {readiness.missing.map((section) => (
                    <li key={section.id}>Still needed: {section.title}</li>
                  ))}
                </ul>
              )}
            </section>

            <section className="experience-dashboard-section">
              <h2>
                <span className="experience-dashboard-number">01</span>{" "}
                Society &amp; Property
              </h2>
              <div className="experience-dashboard-grid">
                <label>
                  Name of the Society *
                  <input
                    type="text"
                    placeholder="Enter name"
                    value={answers.societyName}
                    onChange={(event) =>
                      setText("societyName", event.target.value)
                    }
                   name="societyName" data-field="societyName" {...invalid("societyName")} required minLength={2} maxLength={220} autoComplete="organization" />{fieldError("societyName")}
                </label>
                <label>
                  CTS No. / F.P. No. *
                  <input
                    type="text"
                    placeholder="Enter CTS No. / F.P. No."
                    value={answers.ctsNumber}
                    onChange={(event) =>
                      setText("ctsNumber", event.target.value)
                    }
                   name="ctsNumber" data-field="ctsNumber" {...invalid("ctsNumber")} required maxLength={120} />{fieldError("ctsNumber")}
                </label>
                <label>
                  District *
                  <select
                    value={answers.district}
                    onChange={(event) =>
                      setText("district", event.target.value)
                    }
                   name="district" data-field="district" {...invalid("district")} required>
                    <option value="">Select District</option>
                    {DISTRICT_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>{fieldError("district")}
                </label>
                <label>
                  Taluka
                  <select
                    value={answers.taluka}
                    onChange={(event) => {
                      // The Village list follows the Taluka — a village
                      // picked for the old taluka must not carry over.
                      const nextTaluka = event.target.value;
                      setAnswers((current) => ({
                        ...current,
                        taluka: nextTaluka,
                        village: "",
                      }));
                    }}
                  >
                    <option value="">Select Taluka</option>
                    {TALUKA_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Village
                  <select
                    value={answers.village}
                    disabled={answers.taluka === ""}
                    onChange={(event) =>
                      setText("village", event.target.value)
                    }
                   name="village" data-field="village" {...invalid("village")}>
                    <option value="">
                      {answers.taluka === ""
                        ? "Select Taluka first"
                        : "Select Village"}
                    </option>
                    {villageChoices.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>{fieldError("village")}
                </label>
                <label className="experience-dashboard-field--full">
                  Google Location
                  <input
                    type="text"
                    inputMode="url"
                    placeholder="Paste Google Maps link"
                    value={answers.googleLocation}
                    onChange={(event) =>
                      setText("googleLocation", event.target.value)
                    }
                   name="googleLocation" data-field="googleLocation" {...invalid("googleLocation")} maxLength={2048} />{fieldError("googleLocation")}
                </label>
                <label className="experience-dashboard-field--full">
                  Society Address
                  <textarea
                    rows={3}
                    placeholder="Enter complete address"
                    value={answers.address}
                    onChange={(event) =>
                      setText("address", event.target.value)
                    }
                   name="address" data-field="address" {...invalid("address")} maxLength={1000} autoComplete="street-address" />{fieldError("address")}
                </label>
                <label>
                  Plot Area (sq.m)
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="Enter plot area"
                    value={answers.plotAreaSqm}
                    onChange={(event) =>
                      setText("plotAreaSqm", event.target.value)
                    }
                   name="plotAreaSqm" data-field="plotAreaSqm" {...invalid("plotAreaSqm")} pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("plotAreaSqm")}
                </label>
                <label>
                  Road Width
                  <select
                    value={answers.roadWidth}
                    onChange={(event) =>
                      setText("roadWidth", event.target.value)
                    }
                   name="roadWidth" data-field="roadWidth" {...invalid("roadWidth")}>
                    <option value="">Select Road Width</option>
                    {ROAD_WIDTH_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>{fieldError("roadWidth")}
                </label>
              </div>
              {answers.googleLocation.trim() !== "" &&
                !isMapsLink(answers.googleLocation) && (
                  <p className="experience-step-note">
                    This does not look like a Google Maps link — please
                    check it before sending.
                  </p>
                )}
              {answers.googleLocation.trim() !== "" &&
                isMapsLink(answers.googleLocation) && (
                  <p className="experience-step-note">
                    <a
                      href={answers.googleLocation.trim()}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open this location in Google Maps →
                    </a>
                  </p>
                )}
            </section>

            <section className="experience-dashboard-section">
              <h2>
                <span className="experience-dashboard-number">02</span>{" "}
                Number of Members &amp; Carpet Area Utilized
              </h2>
              <div className="experience-dashboard-grid">
                <label>
                  Residential Members
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={answers.resMembers}
                    onChange={(event) =>
                      setText("resMembers", event.target.value)
                    }
                   name="resMembers" data-field="resMembers" {...invalid("resMembers")} pattern="[0-9,]+" maxLength={12} />{fieldError("resMembers")}
                </label>
                <label>
                  Commercial Members
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={answers.comMembers}
                    onChange={(event) =>
                      setText("comMembers", event.target.value)
                    }
                   name="comMembers" data-field="comMembers" {...invalid("comMembers")} pattern="[0-9,]+" maxLength={12} />{fieldError("comMembers")}
                </label>
                <label>
                  Residential Carpet Area (sq.m)
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={answers.resArea}
                    onChange={(event) =>
                      setText("resArea", event.target.value)
                    }
                   name="resArea" data-field="resArea" {...invalid("resArea")} pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("resArea")}
                </label>
                <label>
                  Commercial Carpet Area (sq.m)
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={answers.comArea}
                    onChange={(event) =>
                      setText("comArea", event.target.value)
                    }
                   name="comArea" data-field="comArea" {...invalid("comArea")} pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("comArea")}
                </label>
              </div>
              <div className="experience-dashboard-totals">
                <div>
                  <span>Total Members</span>
                  <strong>
                    {members === null ? "—" : members.toLocaleString("en-IN")}
                  </strong>
                </div>
                <div>
                  <span>Total Carpet Area (sq.m)</span>
                  <strong>
                    {carpetTotal === null
                      ? "—"
                      : carpetTotal.toLocaleString("en-IN")}
                  </strong>
                </div>
              </div>
            </section>

            <section className="experience-dashboard-section">
              <h2>
                <span className="experience-dashboard-number">03</span>{" "}
                Documents
              </h2>
              <div className="experience-dashboard-grid">
                <div>
                  <span className="experience-dashboard-label">
                    Conveyance – Attachment
                  </span>
                  {renderFileField(
                    "conveyanceFiles",
                    "Conveyance – Attachment",
                    "Upload one or more conveyance photos or documents · JPG, JPEG, PNG, PDF — the file name is included when you send the record. Email the file itself to info@nirmaq.in.",
                  )}
                </div>
                <label>
                  PRC (Property Card)
                  <select
                    value={answers.propertyCard}
                    onChange={(event) =>
                      setText("propertyCard", event.target.value)
                    }
                   name="propertyCard" data-field="propertyCard" {...invalid("propertyCard")}>
                    <option value="">Select Status</option>
                    {PROPERTY_CARD_OPTIONS.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>{fieldError("propertyCard")}
                </label>
                <div>
                  <span className="experience-dashboard-label">
                    DP Remarks – Attachment
                  </span>
                  {renderFileField(
                    "dpRemarkFiles",
                    "DP Remarks – Attachment",
                    "Upload one or more photos or documents · JPG, JPEG, PNG, PDF — the file name is included when you send the record. Email the file itself to info@nirmaq.in.",
                  )}
                </div>
              </div>
            </section>

            <section className="experience-dashboard-section">
              <h2>
                <span className="experience-dashboard-number">04</span>{" "}
                Additional Information
              </h2>
              <label>
                Additional Information
                <textarea
                  rows={4}
                  placeholder="Enter additional information"
                  value={answers.additionalInfo}
                  onChange={(event) =>
                    setText("additionalInfo", event.target.value)
                  }
                 name="additionalInfo" data-field="additionalInfo" {...invalid("additionalInfo")} maxLength={4000} />{fieldError("additionalInfo")}
              </label>
            </section>

            <section className="experience-dashboard-section">
              <h2>Your contact — so we can reply</h2>
              <p>
                Add the contact person, phone number and email so the team can
                reach your society.
              </p>
              <div className="experience-dashboard-grid">
                <label>
                  Contact Person *
                  <input
                    type="text"
                    autoComplete="name"
                    placeholder="Enter contact person"
                    value={answers.contactPerson}
                    onChange={(event) =>
                      setText("contactPerson", event.target.value)
                    }
                   name="contactPerson" data-field="contactPerson" {...invalid("contactPerson")} required minLength={2} maxLength={160} />{fieldError("contactPerson")}
                </label>
                <label>
                  Role in the society
                  <input
                    type="text"
                    placeholder="e.g. Secretary"
                    value={contact.role}
                    onChange={(event) =>
                      setContact((current) => ({
                        ...current,
                        role: event.target.value,
                      }))
                    }
                   name="role" data-field="role" {...invalid("role")} maxLength={120} autoComplete="organization-title" />{fieldError("role")}
                </label>
                <label>
                  Phone
                  <input
                    type="tel"
                    autoComplete="tel"
                    inputMode="tel"
                    placeholder="e.g. 98200 12345"
                    value={contact.phone}
                    onChange={(event) =>
                      setContact((current) => ({
                        ...current,
                        phone: event.target.value,
                      }))
                    }
                   name="phone" data-field="phone" {...invalid("phone")} required minLength={10} maxLength={40} pattern={PHONE_PATTERN} />{fieldError("phone")}
                </label>
                <label>
                  Email
                  <input
                    type="email"
                    autoComplete="email"
                    placeholder="e.g. secretary@society.in"
                    value={contact.email}
                    onChange={(event) =>
                      setContact((current) => ({
                        ...current,
                        email: event.target.value,
                      }))
                    }
                   name="email" data-field="email" {...invalid("email")} required maxLength={320} />{fieldError("email")}
                </label>
              </div>
              <label className="experience-consent">
                <input
                  type="checkbox"
                  checked={contact.consent}
                  onChange={(event) =>
                    setContact((current) => ({
                      ...current,
                      consent: event.target.checked,
                    }))
                  }
                 name="consent" data-field="consent" {...invalid("consent")} required />{fieldError("consent")}
                I confirm I am 18 or older, and NIRMAQ may contact our society about this enquiry. Delivery is via Web3Forms, our enquiry delivery processor, to NIRMAQ&rsquo;s email inbox, which is the system of record for enquiries.
              </label>
              <Link href="/privacy">Read the Privacy Notice</Link>.
            </section>

            {sentReference ? (
              <div className="experience-confirmation" role="status">
                <CheckCircle2 size={32} />
                <h3>Your record is with NIRMAQ.</h3>
                <p>
                  Reference: <strong>{sentReference}</strong>. Keep this
                  for your records — the NIRMAQ team will review your
                  record and be in touch.
                </p>
                <p>
                  Remember to email the files you chose to info@nirmaq.in —
                  the record alone does not carry the files.
                </p>
              </div>
            ) : (
              <form
                className="experience-tentative-card no-print"
                onSubmit={handleSend}
                noValidate
              >
                <h2>Send this record to NIRMAQ</h2>
                {/* Honeypot: hidden from people, filled only by bots. */}
                <div aria-hidden="true" style={{ display: "none" }}>
                  <label>
                    Website
                    <input
                      type="text"
                      name="website"
                  maxLength={500}
                      tabIndex={-1}
                      autoComplete="off"
                      value={website}
                      onChange={(event) => setWebsite(event.target.value)}
                    />
                  </label>
                </div>
                <p>
                  Sending the record does not send the files — attach the
                  files you chose to an email to info@nirmaq.in. The record
                  tells the team what is coming.
                </p>
                {sendErrors.length > 0 && (
                  <div className="experience-error" role="alert">
                    <strong>Please fix the following:</strong>
                    <ul>
                      {sendErrors.map((error) => (
                        <li key={error}>{error}</li>
                      ))}
                    </ul>
                  </div>
                )}
                {sendError && (
                  <p className="experience-error" role="alert">
                    {sendError} You can also email your record directly to
                    info@nirmaq.in.
                  </p>
                )}
                <button
                  type="submit"
                  className="experience-button"
                  disabled={sending}
                >
                  {sending ? "Sending…" : "Send this record to NIRMAQ"}
                  <ArrowRight size={16} />
                </button>
              </form>
            )}

            <p className="no-print experience-dashboard-print">
              <button
                type="button"
                className="experience-button"
                onClick={() => window.print()}
              >
                <Printer size={16} />
                Print this record for your committee
              </button>
            </p>
          </>

      </main>
      <ExperienceFooter />
    </div>
  );
}
