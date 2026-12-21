import { useCallback, useRef, useState, type FormEvent } from "react";
import { ArrowRight, CheckCircle2 } from "lucide-react";
import { Link } from "wouter";
import { CONTACT_EMAIL } from "../brand";
import { submitWeb3FormsEnquiry } from "../lib/web3forms";
import {
  PHONE_PATTERN,
  characterCounter,
  focusFirstFieldError,
  sanitizeFieldValue,
  validateEnquiryFields,
} from "../lib/validation";
import { useLiveValidation } from "../lib/use-live-validation";
import { ExperienceHeader, ExperienceFooter } from "./Header";
export function ContactForm() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [reference, setReference] = useState(""),
    [values, setValues] = useState({
      name: "", organizationName: "", email: "", phone: "",
      city: "Mumbai", actorType: "Housing Society",
      subject: typeof window === "undefined" ? "" :
        (new URLSearchParams(window.location.search).get("subject") ?? ""),
      message: "", consent: false, website: "",
    });
  const submittingRef = useRef(false);
  const validate = useCallback(
    (v: typeof values) => validateEnquiryFields(v, { messageMax: 4800 }),
    [],
  );
  const live = useLiveValidation(values, validate, values.website);
  const fieldErrors = live.errors;
  const messageCounter = characterCounter(values.message, 4800);
  function handleChange(event: FormEvent<HTMLFormElement>) {
    const target = event.target as HTMLInputElement;
    if (!target.name) return;
    if (target.type === "checkbox") {
      setValues((v) => ({ ...v, [target.name]: target.checked }));
      live.markTouched(target.name);
      return;
    }
    const clean = sanitizeFieldValue(target.name, target.value);
    if (clean !== target.value) target.value = clean;
    setValues((v) => ({ ...v, [target.name]: clean }));
  }
  const fieldError = (field: string) =>
    fieldErrors[field] ? (
      <span className="experience-field-error" role="alert" aria-live="polite" id={`contact-${field}-error`}>
        {fieldErrors[field]}
      </span>
    ) : null;
  const invalid = (field: string) => ({
    "aria-invalid": Boolean(fieldErrors[field]) || undefined,
    "aria-describedby": fieldErrors[field]
      ? `contact-${field}-error`
      : undefined,
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return; // prevent double submit
    const form = event.currentTarget;
    const data = new FormData(form);
    const enquiry = {
      name: String(data.get("name") ?? ""),
      organizationName: String(data.get("organizationName") ?? ""),
      email: String(data.get("email") ?? ""),
      phone: String(data.get("phone") ?? ""),
      city: String(data.get("city") ?? ""),
      actorType: String(data.get("actorType") ?? "Contact"),
      subject: String(data.get("subject") ?? "Website enquiry"),
      message: String(data.get("message") ?? ""),
      consent: data.get("consent") === "on",
    };
    // Proper client validation before Web3Forms — not HTML5 alone.
    const errors = validateEnquiryFields(enquiry, { messageMax: 4800 });
    live.markAllTouched();
    setError("");
    if (Object.keys(errors).length > 0) {
      focusFirstFieldError(form, errors);
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const { consent: _consent, ...enquiryFields } = enquiry;
      const reference = await submitWeb3FormsEnquiry({
        ...enquiryFields,
        source: "WEBSITE_CONTACT_FORM",
        website: String(data.get("website") ?? ""),
      });
      setReference(reference);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to send enquiry.",
      );
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }
  if (reference)
    return (
      <div className="experience-confirmation" role="status">
        <CheckCircle2 size={32} />
        <h3>Your enquiry is with NIRMAQ.</h3>
        <p>
          Reference: <strong>{reference}</strong>. Keep this for your records.
        </p>
        <p>Your enquiry has been emailed to the NIRMAQ team at info@nirmaq.in.</p>
        <button className="experience-button" onClick={() => setReference("")}>
          Send another enquiry
        </button>
      </div>
    );
  return (
    <form className="experience-contact-form" onSubmit={submit} onChange={handleChange} onBlurCapture={live.onBlurCapture} noValidate>
      <p className="field-hint">Fields marked <span className="required-mark" aria-hidden="true">*</span> are required.</p>
      <div className="experience-form-row">
        <label>
          <span>Name <span className="required-mark" aria-hidden="true">*</span></span>
          <input
            name="name"
            {...invalid("name")}
            required
            minLength={2}
            maxLength={160}
            autoComplete="name"
          />
        {fieldError("name")}</label>
        <label>
          <span>Email <span className="required-mark" aria-hidden="true">*</span></span>
          <input
            name="email"
            {...invalid("email")}
            type="email"
            required
            maxLength={320}
            autoComplete="email"
          />
        {fieldError("email")}</label>
      </div>
      <div className="experience-form-row">
        <label>
          <span>Phone <span className="required-mark" aria-hidden="true">*</span></span>
          <input
            name="phone"
            {...invalid("phone")}
            type="tel"
            inputMode="tel"
            pattern={PHONE_PATTERN}
            required
            minLength={10}
            maxLength={40}
            autoComplete="tel"
          />
        {fieldError("phone")}</label>
        <label>
          <span>Society / organization / practice <span className="required-mark" aria-hidden="true">*</span></span>
          <input
            name="organizationName"
            {...invalid("organizationName")}
            required
            minLength={2}
            maxLength={220}
            autoComplete="organization"
          />
        {fieldError("organizationName")}</label>
      </div>
      <div className="experience-form-row">
        <label>
          <span>I am a <span className="required-mark" aria-hidden="true">*</span></span>
          <select name="actorType" defaultValue="Housing Society" required {...invalid("actorType")}>
            <option>Housing Society</option>
            <option>Developer</option>
            <option>PMC</option>
            <option>Architect</option>
            <option>Legal / Other Professional</option>
            <option value="Contact">Other</option>
          </select>
        </label>
        <label>
          <span>City <span className="required-mark" aria-hidden="true">*</span></span>
          <input
            name="city"
            {...invalid("city")}
            required
            minLength={2}
            maxLength={160}
            defaultValue="Mumbai"
            autoComplete="address-level2"
          />
        {fieldError("city")}</label>
      </div>
      <label>
        <span>Subject / Requirement <span className="required-mark" aria-hidden="true">*</span></span>
        <input
          name="subject"
            {...invalid("subject")}
          required
          minLength={3}
          maxLength={160}
          defaultValue={
            // Guarded for build-time prerendering, where there is no window;
            // in the browser the ?subject= prefill behaves exactly as before.
            typeof window === "undefined"
              ? ""
              : (new URLSearchParams(window.location.search).get("subject") ??
                "")
          }
        />
      {fieldError("subject")}</label>
      <label>
        <span>Message <span className="required-mark" aria-hidden="true">*</span></span>
        <textarea
          name="message"
            {...invalid("message")}
          required
          minLength={10}
          maxLength={4800}
          rows={4}
          placeholder="Tell us about your society, requirement or question."
        />
      {fieldError("message")}
        <span className={`field-counter${messageCounter.nearLimit ? " field-counter--near" : ""}`} aria-live="off">{messageCounter.count} / {messageCounter.max} characters (minimum 10)</span></label>
      {/* Honeypot: hidden from people, filled only by bots. The API
          rejects any submission where this has a value. */}
      <div aria-hidden="true" style={{ display: "none" }}>
        <label>
          Website
          <input name="website" maxLength={500} tabIndex={-1} autoComplete="off" />
        </label>
      </div>
      <label className="experience-consent">
        <input name="consent" type="checkbox" required {...invalid("consent")} />
        <span>
          I agree that NIRMAQ may use these details to respond to this enquiry.
          NIRMAQ staff handling enquiries can access them. Delivery is via Web3Forms, our enquiry delivery processor, to NIRMAQ's email inbox, which is the system of record for enquiries. 
          <Link href="/privacy">
            Read the Privacy Notice
          </Link>.
        </span>
      {fieldError("consent")}</label>
      {error && (
        <p role="alert" className="experience-error">
          {error}
        </p>
      )}
      <button className="experience-button" disabled={busy || !live.isValid} type="submit" aria-describedby={!live.isValid ? "contact-submit-hint" : undefined}>
        {busy ? "Sending enquiry…" : "Send enquiry"}
        <ArrowRight size={17} />
      </button>
      {!live.isValid && !busy && (
        <p className="submit-hint" id="contact-submit-hint">Complete the required fields correctly and tick consent to send.</p>
      )}
      <p>
        Prefer email? Write to us at{" "}
        <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
      </p>
    </form>
  );
}
export function ContactPage() {
  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-contact-page"
      >
        <span className="experience-eyebrow">LET’S TALK</span>
        <h1>Start with a conversation.</h1>
        <p>Ask about feasibility, your organization, or the NIRMAQ platform.</p>
        <ContactForm />
      </main>
      <ExperienceFooter />
    </div>
  );
}
