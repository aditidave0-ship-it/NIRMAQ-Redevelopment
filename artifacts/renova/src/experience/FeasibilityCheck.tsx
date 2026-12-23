import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactNode } from "react";
import { Link } from "wouter";
import { ArrowRight, CheckCircle2, Paperclip, X } from "lucide-react";
import { ExperienceFooter, ExperienceHeader } from "./Header";
import {
  EMPTY_SOCIETY_ENQUIRY,
  MAX_SOCIETY_DOCUMENTS,
  ROAD_WIDTH_PRESETS,
  SOCIETY_DOCUMENT_ACCEPT,
  createIdempotencyKey,
  findDistrict,
  societyDocumentKey,
  societyTotals,
  submitSocietyEnquiry,
  validateSocietyDocuments,
  validateSocietyEnquiryFields,
  type SocietyEnquiryForm,
  type SocietyEnquiryResult,
} from "./feasibility-check";
import { MAHARASHTRA_DISTRICTS } from "../data/maharashtra-locations";
import {
  PHONE_PATTERN,
  focusFirstFieldError,
  sanitizeFieldValue,
} from "../lib/validation";
import { useLiveValidation } from "../lib/use-live-validation";

/**
 * Society details form (/feasibility-check) — single page, six sections.
 *
 * Approved design (23 Dec 2026): open hairline sections on ivory, navy
 * #141D39, Playfair Display headings, DM Sans body, DM Mono section
 * numbers — no cards, no stock hero; the existing site Header/Login is
 * preserved as-is. Only fields marked * are required, with at least one
 * of address / Google location. Consent and optional marketing updates
 * start unticked and are worded separately. Submission posts to
 * /api/society-enquiries and uploads documents with progress; success
 * shows only after both complete. No area, entitlement, figure or
 * return is promised — the detailed feasibility study is prepared
 * privately by the NIRMAQ team.
 */

type TextField = Exclude<
  keyof SocietyEnquiryForm,
  "consent" | "marketingConsent"
>;

const INTEGER_FIELDS: ReadonlySet<string> = new Set([
  "buildingAgeYears",
  "residentialMembers",
  "commercialMembers",
]);
const DECIMAL_FIELDS: ReadonlySet<string> = new Set([
  "plotAreaSqm",
  "roadWidthOther",
  "residentialCarpetSqft",
  "commercialCarpetSqft",
]);

function formatNumber(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 102.4) / 10} KB`;
  return `${Math.round(bytes / (102.4 * 1024)) / 10} MB`;
}

export function FeasibilityCheckPage() {
  const [details, setDetails] =
    useState<SocietyEnquiryForm>(EMPTY_SOCIETY_ENQUIRY);
  const [files, setFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [uploaded, setUploaded] = useState<ReadonlySet<string>>(new Set());
  const [sending, setSending] = useState(false);
  const [phase, setPhase] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [result, setResult] = useState<SocietyEnquiryResult | null>(null);

  const submittingRef = useRef(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const cachedUploadRef = useRef<{ reference: string; uploadToken: string } | null>(null);
  const successHeadingRef = useRef<HTMLHeadingElement>(null);

  const validate = useCallback(
    (current: SocietyEnquiryForm) => {
      const errors = validateSocietyEnquiryFields(
        current,
        MAHARASHTRA_DISTRICTS,
      );
      const documentError = validateSocietyDocuments(files);
      if (documentError) errors.documents = documentError;
      return errors;
    },
    [files],
  );
  const live = useLiveValidation(details, validate, details.website);
  const fieldErrors = live.errors;

  const district = findDistrict(MAHARASHTRA_DISTRICTS, details.districtCode);
  const talukas = district?.talukas ?? [];
  const totals = societyTotals(details);
  const noCommercial =
    details.commercialMembers.trim() === "" ||
    details.commercialMembers.trim() === "0";

  useEffect(() => {
    if (result) successHeadingRef.current?.focus();
  }, [result]);

  function setText(field: TextField, value: string) {
    let next = value;
    if (INTEGER_FIELDS.has(field)) next = value.replace(/[^\d,]/g, "");
    else if (DECIMAL_FIELDS.has(field)) next = value.replace(/[^\d.,]/g, "");
    else next = sanitizeFieldValue(field, value);
    setDetails((current) => ({ ...current, [field]: next }));
  }

  function setDistrict(districtCode: string) {
    // Taluka depends on district — a taluka from the previous district
    // must never travel with the new one.
    setDetails((current) => ({ ...current, districtCode, talukaCode: "" }));
  }

  function handleFiles(event: ChangeEvent<HTMLInputElement>) {
    const chosen = Array.from(event.target.files ?? []);
    event.target.value = ""; // allow choosing the same file again later
    if (chosen.length === 0) return;
    const combined = [...files, ...chosen];
    const error = validateSocietyDocuments(combined);
    if (error) {
      setFileError(error);
      live.markTouched("documents");
      return;
    }
    setFileError(null);
    setFiles(combined);
  }

  function removeFile(file: File) {
    const key = societyDocumentKey(file);
    setFiles((current) =>
      current.filter((candidate) => societyDocumentKey(candidate) !== key),
    );
    setProgress((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
    setUploaded((current) => {
      const next = new Set(current);
      next.delete(key);
      return next;
    });
    setFileError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return; // prevent double submit
    const fields = validate(details);
    live.markAllTouched();
    setSendError(null);
    if (Object.keys(fields).length > 0) {
      focusFirstFieldError(event.currentTarget, fields);
      return;
    }
    submittingRef.current = true;
    setSending(true);
    setPhase("Sending your society details…");
    // One idempotency key for this form, reused on retry, so pressing
    // send again after a failed document upload cannot duplicate the
    // enquiry.
    idempotencyKeyRef.current ??= createIdempotencyKey();
    try {
      const submitted = await submitSocietyEnquiry(details, files, {
        idempotencyKey: idempotencyKeyRef.current,
        alreadyUploaded: uploaded,
        cachedUpload: cachedUploadRef.current,
        onCreated: (created) => { cachedUploadRef.current = created; },
        onUploadingFile: (file, index, total) =>
          setPhase(`Uploading document ${index + 1} of ${total}: ${file.name}`),
        onFileProgress: (file, percent) =>
          setProgress((current) => ({
            ...current,
            [societyDocumentKey(file)]: percent,
          })),
        onFileUploaded: (file) =>
          setUploaded((current) =>
            new Set(current).add(societyDocumentKey(file)),
          ),
      });
      setResult(submitted);
    } catch (error) {
      setSendError(
        error instanceof Error
          ? error.message
          : "Your enquiry could not be saved. Please try again later.",
      );
    } finally {
      submittingRef.current = false;
      setSending(false);
      setPhase(null);
    }
  }

  const fieldError = (field: string) =>
    fieldErrors[field] ? (
      <span
        className="experience-field-error"
        role="alert"
        aria-live="polite"
        id={`society-${field}-error`}
      >
        {fieldErrors[field]}
      </span>
    ) : null;
  const invalid = (field: string, hintId?: string) => ({
    "aria-invalid": Boolean(fieldErrors[field]) || undefined,
    "aria-describedby":
      [fieldErrors[field] ? `society-${field}-error` : null, hintId]
        .filter(Boolean)
        .join(" ") || undefined,
  });

  function fieldLabel(
    field: string,
    label: string,
    required = false,
  ): ReactNode {
    return (
      <label htmlFor={`society-${field}`}>
        {label}
        {required && (
          <>
            {" "}
            <span className="required-mark" aria-hidden="true">
              *
            </span>
            <span className="society-form-visually-hidden"> (required)</span>
          </>
        )}
      </label>
    );
  }

  function sectionHead(number: string, title: string, intro?: string) {
    return (
      <div className="society-form-section-head">
        <span className="society-form-number" aria-hidden="true">
          {number}
        </span>
        <div>
          <h2 id={`society-section-${number}`}>{title}</h2>
          {intro && <p>{intro}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container society-form-page"
      >
        <span className="experience-eyebrow">For housing societies</span>
        <h1 className="society-form-title">Society details</h1>
        <p className="society-form-intro">
          Share your society&rsquo;s details in one place and the NIRMAQ team
          will review them and be in touch. The detailed feasibility study,
          with real numbers, is prepared by the NIRMAQ team — nothing here
          promises an area, an entitlement or a return.
        </p>
        <p className="society-form-guidance">
          Fields marked{" "}
          <span className="required-mark" aria-hidden="true">
            *
          </span>{" "}
          are required.
        </p>
        <p className="society-form-links">
          <Link href="/societies">← Back to the societies page</Link>
          {" · "}
          <Link href="/knowledge-centre/dcpr-2034">
            Read the DCPR 2034 guide →
          </Link>
        </p>

        {result ? (
          <section
            className="society-form-confirmation"
            aria-labelledby="society-success-heading"
          >
            <CheckCircle2 size={36} aria-hidden="true" />
            <h2
              id="society-success-heading"
              ref={successHeadingRef}
              tabIndex={-1}
            >
              Thank you — your society details are with NIRMAQ.
            </h2>
            <p>
              Your reference is{" "}
              <strong className="society-form-reference">
                {result.reference}
              </strong>
              . Please keep it for your records. The NIRMAQ team will review
              your society&rsquo;s details
              {files.length > 0
                ? ` and the ${files.length} document${files.length === 1 ? "" : "s"} you uploaded`
                : ""}{" "}
              and be in touch
              {result.totalMembers > 0
                ? ` about your ${formatNumber(result.totalMembers)} members`
                : ""}
              .
            </p>
            <p>
              To help the team prepare, you can also{" "}
              <Link href="/societies/documents">
                prepare your feasibility documents
              </Link>
              .
            </p>
          </section>
        ) : (
          <form
            className="society-form"
            onSubmit={handleSubmit}
            onBlurCapture={live.onBlurCapture}
            onChangeCapture={live.onChangeCapture}
            noValidate
          >
            {/* 01 — Society information */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-01"
            >
              {sectionHead("01", "Society information")}
              <div className="society-form-grid">
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("societyName", "Society name", true)}
                  <input
                    id="society-societyName"
                    type="text"
                    autoComplete="organization"
                    placeholder="Society name"
                    value={details.societyName}
                    onChange={(event) =>
                      setText("societyName", event.target.value)
                    }
                    name="societyName"
                    data-field="societyName"
                    {...invalid("societyName")}
                    required
                    minLength={2}
                    maxLength={220}
                  />
                  {fieldError("societyName")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("ctsNumber", "CTS / FP number")}
                  <input
                    id="society-ctsNumber"
                    type="text"
                    placeholder="CTS / FP number"
                    value={details.ctsNumber}
                    onChange={(event) =>
                      setText("ctsNumber", event.target.value)
                    }
                    name="ctsNumber"
                    data-field="ctsNumber"
                    {...invalid("ctsNumber")}
                    maxLength={80}
                  />
                  {fieldError("ctsNumber")}
                </div>
              </div>
            </section>

            {/* 02 — Location */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-02"
            >
              {sectionHead(
                "02",
                "Location",
                "Give your society address, a Google location link, or both — at least one is needed.",
              )}
              <div className="society-form-grid">
                <div className="society-form-field">
                  {fieldLabel("districtCode", "District", true)}
                  <select
                    id="society-districtCode"
                    autoComplete="address-level1"
                    value={details.districtCode}
                    onChange={(event) => setDistrict(event.target.value)}
                    name="districtCode"
                    data-field="districtCode"
                    {...invalid("districtCode")}
                    required
                  >
                    <option value="">Select district</option>
                    {MAHARASHTRA_DISTRICTS.map((option) => (
                      <option key={option.code} value={option.code}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                  {fieldError("districtCode")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("talukaCode", "Taluka")}
                  <select
                    id="society-talukaCode"
                    autoComplete="address-level2"
                    value={details.talukaCode}
                    onChange={(event) =>
                      setText("talukaCode", event.target.value)
                    }
                    name="talukaCode"
                    data-field="talukaCode"
                    {...invalid("talukaCode", "society-taluka-note")}
                    disabled={!district || talukas.length === 0}
                  >
                    <option value="">
                      {!district
                        ? "Select district first"
                        : talukas.length === 0
                          ? "No taluka for this district"
                          : "Select taluka"}
                    </option>
                    {talukas.map((option) => (
                      <option key={option.code} value={option.code}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                  {district && talukas.length === 0 && (
                    <p className="society-form-hint" id="society-taluka-note">
                      {district.name} has no talukas, so there is no taluka
                      to select.
                    </p>
                  )}
                  {fieldError("talukaCode")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("villageLocality", "Village / Locality")}
                  <input
                    id="society-villageLocality"
                    type="text"
                    autoComplete="address-level3"
                    placeholder="Village or locality name"
                    value={details.villageLocality}
                    onChange={(event) =>
                      setText("villageLocality", event.target.value)
                    }
                    name="villageLocality"
                    data-field="villageLocality"
                    {...invalid("villageLocality")}
                    maxLength={180}
                  />
                  {fieldError("villageLocality")}
                </div>
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("address", "Society address")}
                  <textarea
                    id="society-address"
                    autoComplete="street-address"
                    placeholder="Building, road, area, city, PIN code"
                    value={details.address}
                    onChange={(event) =>
                      setText("address", event.target.value)
                    }
                    name="address"
                    data-field="address"
                    {...invalid("address")}
                    rows={3}
                    maxLength={2000}
                  />
                  {fieldError("address")}
                </div>
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("googleLocation", "Google location link")}
                  <input
                    id="society-googleLocation"
                    type="url"
                    inputMode="url"
                    placeholder="Paste Google Maps link"
                    value={details.googleLocation}
                    onChange={(event) =>
                      setText("googleLocation", event.target.value)
                    }
                    name="googleLocation"
                    data-field="googleLocation"
                    {...invalid("googleLocation")}
                    maxLength={2048}
                  />
                  {fieldError("googleLocation")}
                </div>
              </div>
            </section>

            {/* 03 — Building details */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-03"
            >
              {sectionHead("03", "Building details")}
              <div className="society-form-grid">
                <div className="society-form-field">
                  {fieldLabel("plotAreaSqm", "Plot area (sq. m)")}
                  <input
                    id="society-plotAreaSqm"
                    type="text"
                    inputMode="decimal"
                    placeholder="Plot area in sq. m"
                    value={details.plotAreaSqm}
                    onChange={(event) =>
                      setText("plotAreaSqm", event.target.value)
                    }
                    name="plotAreaSqm"
                    data-field="plotAreaSqm"
                    {...invalid("plotAreaSqm")}
                    pattern="[0-9,]+(\.[0-9]+)?"
                    maxLength={20}
                  />
                  {fieldError("plotAreaSqm")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("roadWidth", "Road width (metres)")}
                  <select
                    id="society-roadWidth"
                    value={details.roadWidth}
                    onChange={(event) =>
                      setText("roadWidth", event.target.value)
                    }
                    name="roadWidth"
                    data-field="roadWidth"
                    {...invalid("roadWidth")}
                  >
                    <option value="">Select road width</option>
                    {ROAD_WIDTH_PRESETS.map((metres) => (
                      <option key={metres} value={String(metres)}>
                        {metres} m
                      </option>
                    ))}
                    <option value="other">Other</option>
                    <option value="not_sure">Not sure</option>
                  </select>
                  {fieldError("roadWidth")}
                </div>
                {details.roadWidth === "other" && (
                  <div className="society-form-field">
                    {fieldLabel(
                      "roadWidthOther",
                      "Other road width (metres)",
                      true,
                    )}
                    <input
                      id="society-roadWidthOther"
                      type="text"
                      inputMode="decimal"
                      placeholder="Road width in metres"
                      value={details.roadWidthOther}
                      onChange={(event) =>
                        setText("roadWidthOther", event.target.value)
                      }
                      name="roadWidthOther"
                      data-field="roadWidthOther"
                      {...invalid("roadWidthOther")}
                      required
                      pattern="[0-9,]+(\.[0-9]+)?"
                      maxLength={12}
                    />
                    {fieldError("roadWidthOther")}
                  </div>
                )}
                <div className="society-form-field">
                  {fieldLabel("buildingAgeYears", "Age of building (years)")}
                  <input
                    id="society-buildingAgeYears"
                    type="text"
                    inputMode="numeric"
                    placeholder="Age in years"
                    value={details.buildingAgeYears}
                    onChange={(event) =>
                      setText("buildingAgeYears", event.target.value)
                    }
                    name="buildingAgeYears"
                    data-field="buildingAgeYears"
                    {...invalid("buildingAgeYears")}
                    pattern="[0-9,]+"
                    maxLength={12}
                  />
                  {fieldError("buildingAgeYears")}
                </div>
              </div>
            </section>

            {/* 04 — Members and carpet area */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-04"
            >
              {sectionHead("04", "Members and carpet area")}
              <div className="society-form-grid">
                <div className="society-form-field">
                  {fieldLabel(
                    "residentialMembers",
                    "Residential members",
                    true,
                  )}
                  <input
                    id="society-residentialMembers"
                    type="text"
                    inputMode="numeric"
                    placeholder="Number of residential members"
                    value={details.residentialMembers}
                    onChange={(event) =>
                      setText("residentialMembers", event.target.value)
                    }
                    name="residentialMembers"
                    data-field="residentialMembers"
                    {...invalid("residentialMembers")}
                    required
                    pattern="[0-9,]+"
                    maxLength={12}
                  />
                  {fieldError("residentialMembers")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("commercialMembers", "Commercial members")}
                  <input
                    id="society-commercialMembers"
                    type="text"
                    inputMode="numeric"
                    placeholder="Number of commercial members"
                    value={details.commercialMembers}
                    onChange={(event) =>
                      setText("commercialMembers", event.target.value)
                    }
                    name="commercialMembers"
                    data-field="commercialMembers"
                    {...invalid("commercialMembers")}
                    pattern="[0-9,]+"
                    maxLength={12}
                  />
                  {fieldError("commercialMembers")}
                </div>
                <div className="society-form-field">
                  {fieldLabel(
                    "residentialCarpetSqft",
                    "Residential carpet area (sq. ft.)",
                  )}
                  <input
                    id="society-residentialCarpetSqft"
                    type="text"
                    inputMode="decimal"
                    placeholder="Residential carpet area in sq. ft."
                    value={details.residentialCarpetSqft}
                    onChange={(event) =>
                      setText("residentialCarpetSqft", event.target.value)
                    }
                    name="residentialCarpetSqft"
                    data-field="residentialCarpetSqft"
                    {...invalid("residentialCarpetSqft")}
                    pattern="[0-9,]+(\.[0-9]+)?"
                    maxLength={20}
                  />
                  {fieldError("residentialCarpetSqft")}
                </div>
                <div className="society-form-field">
                  {fieldLabel(
                    "commercialCarpetSqft",
                    "Commercial carpet area (sq. ft.)",
                  )}
                  <input
                    id="society-commercialCarpetSqft"
                    type="text"
                    inputMode="decimal"
                    placeholder="Commercial carpet area in sq. ft."
                    value={details.commercialCarpetSqft}
                    onChange={(event) =>
                      setText("commercialCarpetSqft", event.target.value)
                    }
                    name="commercialCarpetSqft"
                    data-field="commercialCarpetSqft"
                    {...invalid("commercialCarpetSqft")}
                    pattern="[0-9,]+(\.[0-9]+)?"
                    maxLength={20}
                  />
                  {fieldError("commercialCarpetSqft")}
                </div>
              </div>
              {noCommercial && (
                <p className="society-form-hint">
                  No commercial members? Keep commercial members as 0 and
                  leave the commercial carpet area blank.
                </p>
              )}
              <div
                className="society-form-totals"
                aria-live="polite"
                aria-label="Your totals so far"
              >
                <div>
                  <span>Total members</span>
                  <strong>{formatNumber(totals.totalMembers)}</strong>
                </div>
                <div>
                  <span>Total carpet area</span>
                  <strong>
                    {totals.hasCarpetArea
                      ? `${formatNumber(totals.totalCarpetSqft)} sq. ft.`
                      : "—"}
                  </strong>
                </div>
              </div>
            </section>

            {/* 05 — Remarks and documents */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-05"
            >
              {sectionHead("05", "Remarks and documents")}
              <div className="society-form-grid">
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("remarks", "Remarks")}
                  <textarea
                    id="society-remarks"
                    placeholder="Anything the NIRMAQ team should know"
                    value={details.remarks}
                    onChange={(event) =>
                      setText("remarks", event.target.value)
                    }
                    name="remarks"
                    data-field="remarks"
                    {...invalid("remarks")}
                    rows={4}
                    maxLength={5000}
                  />
                  {fieldError("remarks")}
                </div>
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("documents", "Documents")}
                  <p className="society-form-hint" id="society-documents-hint">
                    PDF, JPG or PNG — up to {MAX_SOCIETY_DOCUMENTS} files,
                    10 MB per file.
                  </p>
                  <label
                    className="society-form-upload"
                    htmlFor="society-documents"
                  >
                    <Paperclip size={16} aria-hidden="true" />
                    Choose documents
                  </label>
                  <input
                    id="society-documents"
                    className="society-form-file-input"
                    type="file"
                    multiple
                    accept={SOCIETY_DOCUMENT_ACCEPT}
                    onChange={handleFiles}
                    name="documents"
                    data-field="documents"
                    aria-invalid={
                      Boolean(fieldErrors.documents || fileError) || undefined
                    }
                    aria-describedby={[
                      "society-documents-hint",
                      fieldErrors.documents
                        ? "society-documents-error"
                        : null,
                      fileError ? "society-documents-file-error" : null,
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    disabled={sending}
                  />
                  {fileError && (
                    <span
                      className="experience-field-error"
                      role="alert"
                      aria-live="polite"
                      id="society-documents-file-error"
                    >
                      {fileError}
                    </span>
                  )}
                  {fieldError("documents")}
                  {files.length > 0 && (
                    <ul className="society-form-files">
                      {files.map((file) => {
                        const key = societyDocumentKey(file);
                        const percent = progress[key];
                        const isUploaded = uploaded.has(key);
                        return (
                          <li key={key}>
                            <div className="society-form-file-row">
                              <span className="society-form-file-name">
                                {file.name}
                              </span>
                              <span className="society-form-file-size">
                                {formatFileSize(file.size)}
                              </span>
                              {isUploaded ? (
                                <span className="society-form-file-done">
                                  Uploaded
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  className="society-form-file-remove"
                                  onClick={() => removeFile(file)}
                                  disabled={sending}
                                  aria-label={`Remove ${file.name}`}
                                >
                                  <X size={16} aria-hidden="true" />
                                  Remove
                                </button>
                              )}
                            </div>
                            {typeof percent === "number" && (
                              <div
                                className="society-form-progress"
                                role="progressbar"
                                aria-label={`Uploading ${file.name}`}
                                aria-valuemin={0}
                                aria-valuemax={100}
                                aria-valuenow={percent}
                              >
                                <span style={{ width: `${percent}%` }} />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </section>

            {/* 06 — Contact and consent */}
            <section
              className="society-form-section"
              aria-labelledby="society-section-06"
            >
              {sectionHead("06", "Your contact")}
              <div className="society-form-grid">
                <div className="society-form-field">
                  {fieldLabel("contactName", "Your name", true)}
                  <input
                    id="society-contactName"
                    type="text"
                    autoComplete="name"
                    placeholder="Your name"
                    value={details.contactName}
                    onChange={(event) =>
                      setText("contactName", event.target.value)
                    }
                    name="contactName"
                    data-field="contactName"
                    {...invalid("contactName")}
                    required
                    minLength={2}
                    maxLength={160}
                  />
                  {fieldError("contactName")}
                </div>
                <div className="society-form-field">
                  {fieldLabel("phone", "Phone", true)}
                  <input
                    id="society-phone"
                    type="tel"
                    autoComplete="tel"
                    placeholder="Phone number"
                    value={details.phone}
                    onChange={(event) => setText("phone", event.target.value)}
                    name="phone"
                    data-field="phone"
                    {...invalid("phone")}
                    required
                    minLength={10}
                    maxLength={40}
                    pattern={PHONE_PATTERN}
                  />
                  {fieldError("phone")}
                </div>
                <div className="society-form-field society-form-field--wide">
                  {fieldLabel("email", "Email")}
                  <input
                    id="society-email"
                    type="email"
                    autoComplete="email"
                    placeholder="Email address"
                    value={details.email}
                    onChange={(event) => setText("email", event.target.value)}
                    name="email"
                    data-field="email"
                    {...invalid("email")}
                    maxLength={320}
                  />
                  {fieldError("email")}
                </div>
              </div>

              {/* Honeypot: hidden from people, filled only by bots.
                  The API rejects any submission where this has a value. */}
              <div aria-hidden="true" style={{ display: "none" }}>
                <label>
                  Website
                  <input
                    type="text"
                    name="website"
                    maxLength={500}
                    tabIndex={-1}
                    autoComplete="off"
                    value={details.website}
                    onChange={(event) =>
                      setText("website", event.target.value)
                    }
                  />
                </label>
              </div>

              <div className="society-form-consents">
                <div>
                  <label className="society-form-consent">
                    <input
                      type="checkbox"
                      checked={details.consent}
                      onChange={(event) =>
                        setDetails((current) => ({
                          ...current,
                          consent: event.target.checked,
                        }))
                      }
                      name="consent"
                      data-field="consent"
                      {...invalid("consent")}
                      required
                    />
                    <span>
                      I confirm I am authorised to share these details for
                      our society, I am 18 or older, and I agree to NIRMAQ
                      using these details to respond to this enquiry, as
                      described in the{" "}
                      <Link href="/privacy">Privacy Notice</Link>.{" "}
                      <span className="required-mark" aria-hidden="true">
                        *
                      </span>
                    </span>
                  </label>
                  {fieldError("consent")}
                </div>
                <label className="society-form-consent">
                  <input
                    type="checkbox"
                    checked={details.marketingConsent}
                    onChange={(event) =>
                      setDetails((current) => ({
                        ...current,
                        marketingConsent: event.target.checked,
                      }))
                    }
                    name="marketingConsent"
                    data-field="marketingConsent"
                  />
                  <span>
                    Optional: NIRMAQ may also send me occasional updates
                    about redevelopment guidance and services. This is
                    separate from the consent above — leaving it unticked
                    does not affect my enquiry.
                  </span>
                </label>
              </div>
            </section>

            {sendError && (
              <p className="experience-error" role="alert">
                {sendError} You can also email your details directly to
                info@nirmaq.in.
              </p>
            )}

            <div className="society-form-submit">
              <button
                type="submit"
                className="experience-button society-form-button"
                disabled={sending || !live.isValid}
                aria-describedby={
                  !live.isValid ? "society-submit-hint" : undefined
                }
              >
                {sending ? "Sending…" : "Send society details to NIRMAQ"}
                <ArrowRight size={16} aria-hidden="true" />
              </button>
              {phase && (
                <p className="society-form-phase" aria-live="polite">
                  {phase}
                </p>
              )}
              {!live.isValid && !sending && (
                <p className="submit-hint society-form-hint" id="society-submit-hint">
                  Complete the fields marked * — including your address or a
                  Google location link — and tick the consent box to send.
                </p>
              )}
            </div>
          </form>
        )}
      </main>
      <ExperienceFooter />
    </div>
  );
}
