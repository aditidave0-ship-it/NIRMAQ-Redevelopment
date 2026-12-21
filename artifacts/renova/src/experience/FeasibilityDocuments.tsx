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
  isRecord,
  unwrapDraft,
  wrapDraft,
} from "../lib/draft-storage";
import {
  DOCUMENT_ITEMS,
  EMPTY_DOCUMENTS_CONTACT,
  EMPTY_DOCUMENT_ANSWERS,
  buildDocumentsEnquiryDetails,
  bifurcationTotal,
  carpetRowsGiven,
  carpetTotalSqft,
  documentsReadiness,
  isItemGiven,
  isMapsLink,
  validateDocumentsSendFields,
} from "./feasibility-documents";
import type {
  DocumentAnswers,
  DocumentId,
  DocumentItem,
  DocumentsContact,
} from "./feasibility-documents";
import {
  CHECKLIST_EXTENSIONS,
  MAX_UPLOAD_BYTES,
  PHONE_PATTERN,
  focusFirstFieldError,
  validateFileSelection,
  type FieldErrors,
} from "../lib/validation";

/**
 * Feasibility documents dashboard (/societies/documents).
 *
 * Aditi's eight items, 25 Nov 2026: the documents and details NIRMAQ
 * needs from a housing society before feasibility preparation can start.
 * Society view only — the committee gives each item (upload a file
 * where there is a document, type the detail where it is a number or a
 * link). Team tracking lives on the separate team dashboard, not on
 * this public page.
 *
 * Honest about what this page does and does not do: the working
 * checklist is saved on the visitor's own device only while they
 * prepare it. Sending the checklist goes through the existing
 * requirement enquiry pipeline — the file names chosen and the details
 * typed in travel in the enquiry, and the files themselves are emailed
 * by the society to info@nirmaq.in. A failed save shows an honest
 * error with the email fallback, never fake success. Nothing here
 * promises an area, an FSI, or a return.
 */

const STORAGE_KEY = "nirmaq.feasibility-documents.v1";
const FILE_ACCEPT = ".pdf,.jpg,.jpeg,.png,.doc,.docx,.xls,.xlsx,.csv";

type SavedState = {
  societyName: string;
  answers: DocumentAnswers;
  contact: DocumentsContact;
};

function loadSavedState(): SavedState {
  const empty: SavedState = {
    societyName: "",
    answers: EMPTY_DOCUMENT_ANSWERS,
    contact: EMPTY_DOCUMENTS_CONTACT,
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
    const bifurcation = isRecord(storedAnswers.bifurcation)
      ? storedAnswers.bifurcation
      : {};
    const carpetAreas = Array.isArray(storedAnswers.carpet_areas)
      ? storedAnswers.carpet_areas
          .filter(isRecord)
          .slice(0, 200)
          .map((row, index) => ({
            id: draftString(row.id, 80) || `carpet-row-restored-${index}`,
            label: draftString(row.label, 120),
            area: draftString(row.area, 40),
          }))
      : [];
    return {
      societyName: draftString(parsed.societyName, 220),
      answers: {
        google_location: draftString(storedAnswers.google_location, 2048),
        cts_number: draftString(storedAnswers.cts_number, 120),
        dp_remark: draftString(storedAnswers.dp_remark, 255),
        property_card: draftString(storedAnswers.property_card, 255),
        conveyance: draftString(storedAnswers.conveyance, 255),
        member_list: draftString(storedAnswers.member_list, 255),
        bifurcation: {
          residential: draftString(bifurcation.residential, 40),
          commercial: draftString(bifurcation.commercial, 40),
        },
        carpet_areas: carpetAreas,
        remarks: draftString(storedAnswers.remarks, 4000),
      },
      contact: {
        name: draftString(storedContact.name, 160),
        role: draftString(storedContact.role, 120),
        phone: draftString(storedContact.phone, 40),
        email: draftString(storedContact.email, 320),
        // Consent is never restored from storage.
        consent: false,
      },
    };
  } catch {
    return empty;
  }
}

export function FeasibilityDocumentsPage() {
  const [saved] = useState(loadSavedState);
  const [societyName, setSocietyName] = useState(saved.societyName);
  const [answers, setAnswers] = useState<DocumentAnswers>(saved.answers);
  const [contact, setContact] = useState<DocumentsContact>(saved.contact);
  const [sendErrors, setSendErrors] = useState<string[]>([]);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const submittingRef = useRef(false);
  const fieldError = (field: string) =>
    fieldErrors[field] ? (
      <span className="experience-field-error" id={`documents-${field}-error`}>
        {fieldErrors[field]}
      </span>
    ) : null;
  const invalid = (field: string) => ({
    "aria-invalid": Boolean(fieldErrors[field]) || undefined,
    "aria-describedby": fieldErrors[field] ? `documents-${field}-error` : undefined,
  });
  const [sending, setSending] = useState(false);
  const [sentReference, setSentReference] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  // Honeypot — deliberately never saved in the local draft.
  const [website, setWebsite] = useState("");
  const rowCounter = useRef(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        wrapDraft({
          societyName,
          answers,
          contact: { ...contact, consent: false },
        }),
      );
    } catch {
      // Saving on this device is a convenience, not the handover — a
      // full or blocked local store must never break the page.
    }
  }, [societyName, answers, contact]);

  const readiness = documentsReadiness(answers);
  const bifurcation = bifurcationTotal(answers);
  const carpetTotal = carpetTotalSqft(answers);
  const carpetRows = carpetRowsGiven(answers);

  function setTextAnswer(id: "google_location" | "cts_number", value: string) {
    setAnswers((current) => ({ ...current, [id]: value }));
  }

  function setFileAnswer(id: DocumentId, fileName: string) {
    setAnswers((current) => ({ ...current, [id]: fileName }));
  }

  function handleFileChange(id: DocumentId, event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const fileError = validateFileSelection([file], {
      label: "document",
      extensions: CHECKLIST_EXTENSIONS,
      maxBytes: MAX_UPLOAD_BYTES,
      maxCount: 1,
    });
    if (fileError) {
      setFieldErrors((current) => ({ ...current, [id]: fileError }));
      event.target.value = "";
      return;
    }
    setFieldErrors((current) => ({ ...current, [id]: "" }));
    setFileAnswer(id, file.name);
  }

  function setBifurcation(
    field: "residential" | "commercial",
    value: string,
  ) {
    setAnswers((current) => ({
      ...current,
      bifurcation: { ...current.bifurcation, [field]: value },
    }));
  }

  function addCarpetRow() {
    rowCounter.current += 1;
    const id = `carpet-row-${rowCounter.current}`;
    setAnswers((current) => ({
      ...current,
      carpet_areas: [...current.carpet_areas, { id, label: "", area: "" }],
    }));
  }

  function setCarpetRow(
    id: string,
    field: "label" | "area",
    value: string,
  ) {
    setAnswers((current) => ({
      ...current,
      carpet_areas: current.carpet_areas.map((row) =>
        row.id === id ? { ...row, [field]: value } : row,
      ),
    }));
  }

  function removeCarpetRow(id: string) {
    setAnswers((current) => ({
      ...current,
      carpet_areas: current.carpet_areas.filter((row) => row.id !== id),
    }));
  }

  async function handleSend(event: FormEvent) {
    event.preventDefault();
    if (submittingRef.current) return; // prevent double submit
    const fields = validateDocumentsSendFields(societyName, contact, answers);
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
        ...buildDocumentsEnquiryDetails(societyName, contact, answers),
        website,
      });
      // Clear-on-submit (see FeasibilityDashboard): the checklist now
      // lives in NIRMAQ's email, so the on-device draft is removed.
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
          : "Your checklist could not be sent. Please try again later.",
      );
    } finally {
      submittingRef.current = false;
      setSending(false);
    }
  }

  function itemStatus(item: DocumentItem): {
    label: string;
    className: string;
  } {
    if (isItemGiven(item, answers))
      return {
        label: "Given — awaiting check",
        className: "experience-document-status--given",
      };
    return {
      label: "Not given yet",
      className: "experience-document-status--pending",
    };
  }

  function renderItemInput(item: DocumentItem) {
    switch (item.id) {
      case "google_location":
        return (
          <>
            <label>
              Google Maps link
              <input
                type="text"
                inputMode="url"
                placeholder={item.placeholder}
                value={answers.google_location}
                onChange={(event) =>
                  setTextAnswer("google_location", event.target.value)
                }
               name="google_location" data-field="google_location" {...invalid("google_location")} maxLength={2048} />{fieldError("google_location")}
            </label>
            {answers.google_location.trim() !== "" &&
              !isMapsLink(answers.google_location) && (
                <p className="experience-step-note">
                  This does not look like a Google Maps link — please check
                  it before sending.
                </p>
              )}
            {answers.google_location.trim() !== "" &&
              isMapsLink(answers.google_location) && (
                <p className="experience-step-note">
                  <a
                    href={answers.google_location.trim()}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open this location in Google Maps →
                  </a>
                </p>
              )}
          </>
        );
      case "cts_number":
        return (
          <label>
            CTS number
            <input
              type="text"
              placeholder={item.placeholder}
              value={answers.cts_number}
              onChange={(event) =>
                setTextAnswer("cts_number", event.target.value)
              }
             name="cts_number" data-field="cts_number" {...invalid("cts_number")} maxLength={120} />{fieldError("cts_number")}
          </label>
        );
      case "dp_remark":
      case "property_card":
      case "conveyance":
      case "member_list": {
        const fileName = answers[item.id];
        return (
          <>
            <p className="no-print">
              <label className="experience-button">
                <FileUp size={16} />
                {fileName === "" ? "Choose file" : "Choose a different file"}
                <input
                  key={fileName || "empty"}
                  type="file"
                  accept={FILE_ACCEPT}
                  hidden
                  onChange={(event) => handleFileChange(item.id, event)}
                />
              </label>
            </p>
            {fileName !== "" ? (
              <p>
                Chosen: <strong>{fileName}</strong>{" "}
                <button
                  type="button"
                  className="experience-text-button"
                  onClick={() => setFileAnswer(item.id, "")}
                >
                  Remove
                </button>
              </p>
            ) : (
              <p className="experience-step-note">
                PDF, photo or scan — the file name is included when you
                send the checklist. Email the file itself to
                info@nirmaq.in.
              </p>
            )}
          </>
        );
      }
      case "bifurcation":
        return (
          <>
            <div className="experience-form-row">
              <label>
                Residential members
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="e.g. 38"
                  value={answers.bifurcation.residential}
                  onChange={(event) =>
                    setBifurcation("residential", event.target.value)
                  }
                 name="bifurcationResidential" data-field="bifurcationResidential" {...invalid("bifurcationResidential")} pattern="[0-9,]+" maxLength={12} />{fieldError("bifurcationResidential")}
              </label>
              <label>
                Commercial members (shops / offices)
                <input
                  type="text"
                  inputMode="numeric"
                  placeholder="e.g. 2"
                  value={answers.bifurcation.commercial}
                  onChange={(event) =>
                    setBifurcation("commercial", event.target.value)
                  }
                 name="bifurcationCommercial" data-field="bifurcationCommercial" {...invalid("bifurcationCommercial")} pattern="[0-9,]+" maxLength={12} />{fieldError("bifurcationCommercial")}
              </label>
            </div>
            {bifurcation !== null && (
              <p className="experience-step-note">
                Total members: <strong>{bifurcation}</strong>
              </p>
            )}
          </>
        );
      case "carpet_areas":
        return (
          <>
            <div className="experience-carpet-rows">
              {answers.carpet_areas.map((row, index) => (
                <div
                  className="experience-carpet-row"
                  key={row.id}
                >
                  <label>
                    Flat / member {index + 1}
                    <input
                      type="text"
                      placeholder={`e.g. Flat ${index + 1}`}
                      value={row.label}
                      onChange={(event) =>
                        setCarpetRow(row.id, "label", event.target.value)
                      }
                     name="carpetLabel" data-field="carpet_areas" {...invalid("carpet_areas")} maxLength={120} />{fieldError("carpet_areas")}
                  </label>
                  <label>
                    Carpet area (sq.ft)
                    <input
                      type="text"
                      inputMode="numeric"
                      placeholder="e.g. 520"
                      value={row.area}
                      onChange={(event) =>
                        setCarpetRow(row.id, "area", event.target.value)
                      }
                     name="carpetArea" data-field="carpet_areas" {...invalid("carpet_areas")} pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("carpet_areas")}
                  </label>
                  <button
                    type="button"
                    className="experience-text-button"
                    onClick={() => removeCarpetRow(row.id)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
            <p className="no-print">
              <button
                type="button"
                className="experience-button"
                onClick={addCarpetRow}
              >
                Add a flat
              </button>
            </p>
            {carpetRows > 0 && (
              <p className="experience-step-note">
                Total carpet area:{" "}
                <strong>{carpetTotal.toLocaleString("en-IN")} sq.ft</strong>{" "}
                across {carpetRows} flat{carpetRows === 1 ? "" : "s"}.
              </p>
            )}
          </>
        );
    }
  }


  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-info-page"
      >
        <div className="print-only">
          <h2>NIRMAQ.IN — Society Feasibility Documents</h2>
          <p>
            For the Managing Committee — the eight things NIRMAQ needs for
            feasibility preparation. Complete online at
            nirmaq.in/societies/documents.
          </p>
        </div>
        <span className="experience-eyebrow">
          For housing societies · Feasibility documents
        </span>
        <h1>Your feasibility documents — in one place.</h1>
        <p>
          The eight things NIRMAQ needs from your society before feasibility
          preparation can start. Give each one here — upload the document
          where there is one, type the detail where it is a number or a
          link. Nothing here is a promise of area, FSI or returns — the
          detailed study is where real numbers are worked out.
        </p>
        <p>
          <Link href="/societies">← Back to the societies page</Link>
          {" · "}
          <Link href="/societies/intake-form">
            Fill in the intake form →
          </Link>
        </p>
        <p className="experience-step-note">
          This page saves your checklist on this device only while you
          prepare it (for up to 30 days, and it is cleared from this
          device once sent). Sending delivers it via Web3Forms, our
          enquiry delivery processor, to NIRMAQ&rsquo;s email inbox;
          the files themselves you email to info@nirmaq.in.
        </p>

        <div className="experience-tentative-card no-print">
          <label>
            Name of Co-operative Housing Society
            <input
              type="text"
              placeholder="e.g. Shanti Sagar Co-op Housing Society Ltd."
              value={societyName}
              onChange={(event) => setSocietyName(event.target.value)}
             name="societyName" data-field="societyName" {...invalid("societyName")} required minLength={2} maxLength={220} autoComplete="organization" />{fieldError("societyName")}
          </label>
        </div>


        <section
          className={`experience-tentative-result ${
            readiness.ready
              ? "experience-tentative-result--favourable"
              : "experience-tentative-result--challenging"
          }`}
          aria-label="Readiness for feasibility preparation"
        >
          <ClipboardCheck size={26} />
          <span className="experience-eyebrow">
            Readiness for feasibility preparation
          </span>
          <h3>
            {readiness.ready
              ? "Ready for feasibility preparation"
              : `${readiness.compulsoryGiven} of ${readiness.compulsoryTotal} compulsory items given`}
          </h3>
          <div
            className="experience-readiness-bar"
            role="progressbar"
            aria-valuenow={readiness.compulsoryGiven}
            aria-valuemin={0}
            aria-valuemax={readiness.compulsoryTotal}
            aria-label="Compulsory items given"
          >
            <span
              style={{
                width: `${(readiness.compulsoryGiven / readiness.compulsoryTotal) * 100}%`,
              }}
            />
          </div>
          <p>
            {readiness.totalGiven} of {readiness.total} items given in
            total.
          </p>
          {readiness.ready ? (
            <p>
              All six compulsory items are given. Send the checklist
              below and the team can start feasibility preparation.
            </p>
          ) : (
            <ul>
              {readiness.missingCompulsory.map((item) => (
                <li key={item.id}>Still needed: {item.title}</li>
              ))}
            </ul>
          )}
        </section>

        <div className="experience-documents-list">
          {DOCUMENT_ITEMS.map((item, index) => {
            const status = itemStatus(item);
            return (
              <section
                className="experience-tentative-card experience-document-card"
                key={item.id}
                aria-label={item.title}
              >
                <div className="experience-document-head">
                  <h2>
                    {index + 1}. {item.title}
                  </h2>
                  <span
                    className={`experience-document-status ${status.className}`}
                  >
                    {status.label}
                  </span>
                </div>
                <p>
                  {item.compulsory ? (
                    <strong>Compulsory. </strong>
                  ) : (
                    <strong>Optional. </strong>
                  )}
                  {item.help}
                </p>
                {renderItemInput(item)}
              </section>
            );
          })}
        </div>

        <section className="experience-tentative-card">
          <h2>Your contact — so we can reply</h2>
          <div className="experience-form-row">
            <label>
              Committee contact name
              <input
                type="text"
                placeholder="e.g. Anita Desai"
                value={contact.name}
                onChange={(event) =>
                  setContact((current) => ({
                    ...current,
                    name: event.target.value,
                  }))
                }
               name="name" data-field="name" {...invalid("name")} required minLength={2} maxLength={160} autoComplete="name" />{fieldError("name")}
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
          </div>
          <div className="experience-form-row">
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
                placeholder="e.g. secretary@society.in"
                value={contact.email}
                onChange={(event) =>
                  setContact((current) => ({
                    ...current,
                    email: event.target.value,
                  }))
                }
               name="email" data-field="email" {...invalid("email")} required maxLength={320} autoComplete="email" />{fieldError("email")}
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

        <section className="experience-tentative-card">
          <h2>Anything specific to tell us? (compulsory)</h2>
          <p>
            If you want a specific regulation, a percentage of extra
            area, or anything else — write it here. The NIRMAQ team
            reads this before the detailed study, and it travels with
            your enquiry.
          </p>
          <label>
            Your remarks
            <textarea
              rows={4}
              placeholder="e.g. We would like 20% extra area. If possible, we would like the redevelopment under Regulation 33(7)(B)."
              value={answers.remarks}
              onChange={(event) =>
                setAnswers((current) => ({
                  ...current,
                  remarks: event.target.value,
                }))
              }
             name="remarks" data-field="remarks" {...invalid("remarks")} required minLength={2} maxLength={4000} />{fieldError("remarks")}
          </label>
        </section>

        {sentReference ? (
          <div className="experience-confirmation" role="status">
            <CheckCircle2 size={32} />
            <h3>Your checklist is with NIRMAQ.</h3>
            <p>
              Reference: <strong>{sentReference}</strong>. Keep this
              for your records — the NIRMAQ team will review your
              checklist and be in touch.
            </p>
            <p>
              Remember to email the files you chose to info@nirmaq.in —
              the checklist alone does not carry the files.
            </p>
          </div>
        ) : (
          <form
            className="experience-tentative-card no-print"
            onSubmit={handleSend}
            noValidate
          >
            <h2>Send this checklist to NIRMAQ</h2>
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
              Sending the checklist does not send the files — attach the
              files you chose to an email to info@nirmaq.in. The
              checklist tells the team what is coming.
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
                {sendError} You can also email your checklist directly
                to info@nirmaq.in.
              </p>
            )}
            <button
              type="submit"
              className="experience-button"
              disabled={sending}
            >
              {sending
                ? "Sending…"
                : "Send this checklist to NIRMAQ"}
              <ArrowRight size={16} />
            </button>
          </form>
        )}

        <p className="no-print">
          <button
            type="button"
            className="experience-button"
            onClick={() => window.print()}
          >
            <Printer size={16} />
            Print this checklist for your committee
          </button>
        </p>
      </main>
      <ExperienceFooter />
    </div>
  );
}
