import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2 } from "lucide-react";
import { Link } from "wouter";
import { ExperienceFooter, ExperienceHeader } from "./Header";
import {
  PRIVACY_REQUEST_TYPES,
  PRIVACY_REQUEST_TYPE_LABELS,
  buildPrivacyRequestPayload,
  privacyRequestNextSteps,
  type PrivacyRequestType,
} from "./privacy-request";

// Prompt K Task 2a — public privacy-request form (request path only).
// Submits to the existing POST /privacy/requests and shows the returned
// reference. It files a verified request for the NIRMAQ team to review;
// it does not delete anything, and its copy promises nothing about
// backups, server logs or cache — the team confirms the scope after
// legal review (Aditi, 27 Nov 2026, Option A).
export function PrivacyRequestPage() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState<{
    // Null when the API returns its neutral duplicate response
    // (2xx, reference: null) so an existing request is not revealed.
    reference: string | null;
    status: string;
    type: PrivacyRequestType;
  } | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [verified, setVerified] = useState<{
    reference: string;
    status: string;
    // Prompt J Run 4 (N4) — the status token, held in React state only
    // for this page visit. It is never written to localStorage, a cookie
    // or the URL: every status read ROTATES it, so the stored value must
    // be replaced after each check (see checkStatus below), and a token
    // that survives a reload in storage would go stale without the
    // requester knowing why. If the token is lost — the page was reloaded
    // or the browser closed — the "Email me a fresh status link" button
    // re-issues it (POST .../status/reissue), so the requester is never
    // stranded. The previous comment said the token was deliberately not
    // stored at all; holding it in memory for the visit keeps status
    // checks usable while the token stays out of every persistent store.
    statusToken: string | null;
    history: Array<{ action: string; createdAt: string }>;
  } | null>(null);
  const [checking, setChecking] = useState(false);
  const [reissueNotice, setReissueNotice] = useState("");

  async function checkStatus() {
    if (!verified || !verified.statusToken || checking) return;
    setChecking(true);
    setError("");
    try {
      const response = await fetch(
        `/api/privacy/requests/${encodeURIComponent(verified.reference)}/status`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: {
            "x-privacy-status-token": verified.statusToken,
          },
        },
      );
      const result = await response.json().catch(() => null);
      if (!response.ok || typeof result?.request?.status !== "string")
        throw new Error(
          typeof result?.error === "string"
            ? result.error
            : "This status link is no longer valid. Ask for a fresh one below.",
        );
      setVerified({
        reference: verified.reference,
        status: String(result.request.status),
        statusToken:
          typeof result.statusToken === "string"
            ? result.statusToken
            : null,
        history: Array.isArray(result.history) ? result.history : [],
      });
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not check status. Ask for a fresh status link below.",
      );
    } finally {
      setChecking(false);
    }
  }

  async function reissueStatusLink() {
    if (!verified || checking) return;
    setChecking(true);
    setError("");
    setReissueNotice("");
    try {
      const response = await fetch(
        `/api/privacy/requests/${encodeURIComponent(verified.reference)}/status/reissue`,
        { method: "POST", credentials: "same-origin" },
      );
      const result = await response.json().catch(() => null);
      if (!response.ok)
        throw new Error(
          typeof result?.error === "string"
            ? result.error
            : "Could not send a fresh status link.",
        );
      setReissueNotice(
        "A fresh verification link is on its way to the email address on the request. Use it to get a new status link.",
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Could not send a fresh status link.",
      );
    } finally {
      setChecking(false);
    }
  }

  // Prompt J Run 3 — the verification email links here with the token in
  // the URL fragment (/privacy?reference=...#verify=...), never in the
  // query string. On landing, read the token from the fragment, POST it
  // in the request body, then strip the fragment from the address bar so
  // the token does not linger there. The status token the API returns is
  // held in memory only for this visit (see above) — never persisted.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const reference = params.get("reference");
    const match = window.location.hash.match(/^#verify=(.+)$/);
    if (!reference || !match) return;
    const token = decodeURIComponent(match[1]);
    // Strip the fragment immediately, before the verify request, so
    // the token does not linger in the address bar or history even
    // if verification fails.
    window.history.replaceState(
      null,
      "",
      window.location.pathname + window.location.search,
    );
    let cancelled = false;
    setVerifying(true);
    fetch(
      `/api/privacy/requests/${encodeURIComponent(reference)}/verify`,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      },
    )
      .then(async (response) => {
        const result = await response.json().catch(() => null);
        if (!response.ok || typeof result?.reference !== "string")
          throw new Error(
            typeof result?.error === "string"
              ? result.error
              : "This verification link is invalid or expired.",
          );
        return result;
      })
      .then((result) => {
        if (cancelled) return;
        window.history.replaceState(
          null,
          "",
          `/privacy?reference=${encodeURIComponent(reference)}`,
        );
        setVerified({
          reference: String(result.reference),
          status: String(result.status || "SUBMITTED"),
          statusToken:
            typeof result.statusToken === "string"
              ? result.statusToken
              : null,
          history: Array.isArray(result.history) ? result.history : [],
        });
      })
      .catch((cause) => {
        if (cancelled) return;
        window.history.replaceState(
          null,
          "",
          `/privacy?reference=${encodeURIComponent(reference)}`,
        );
        setError(
          cause instanceof Error
            ? cause.message
            : "This verification link is invalid or expired.",
        );
      })
      .finally(() => {
        if (!cancelled) setVerifying(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const submittingRef = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingRef.current) return; // prevent double submit
    submittingRef.current = true;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      const payload = buildPrivacyRequestPayload({
        email: String(data.get("email") || ""),
        type: String(data.get("type") || ""),
        details: String(data.get("details") || ""),
      });
      const response = await fetch("/api/privacy/requests", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json().catch(() => null);
      // Duplicate protection: a repeat request for the same email/type
      // returns 2xx with reference: null. That is a neutral success,
      // not an error — never reveal whether a request already exists.
      if (!response.ok || (result?.reference !== null && typeof result?.reference !== "string"))
        throw new Error(
          typeof result?.error === "string"
            ? result.error
            : "Your request could not be filed. Please try again.",
        );
      setSubmitted({
        reference: result.reference,
        status: String(result.status || "SUBMITTED"),
        type: payload.type,
      });
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to file request.",
      );
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  }

  if (verified) {
    return (
      <div className="renova-experience">
        <ExperienceHeader />
        <main
          id="main-content"
          className="experience-container experience-contact-page"
        >
          <div className="experience-confirmation" role="status">
            <CheckCircle2 size={32} />
            <h3>Your privacy request is verified</h3>
            <p>
              Reference: <strong>{verified.reference}</strong>. Status:{" "}
              <strong>{verified.status}</strong>. The NIRMAQ team will
              review the request and email you on every update.
            </p>
            {verified.history.length > 0 && (
              <p>
                History:{" "}
                {verified.history.map((event) => event.action).join(" → ")}.
              </p>
            )}
            <p>
              Erasure, where it applies, happens only after legal review —
              nothing is deleted by filing this request.
            </p>
            {verified.statusToken ? (
              <p>
                <button
                  className="experience-button"
                  type="button"
                  disabled={checking}
                  onClick={() => void checkStatus()}
                >
                  {checking ? "Checking…" : "Check status"}
                </button>
              </p>
            ) : null}
            <p>
              Lost your status link?{" "}
              <button
                className="experience-text-link"
                type="button"
                disabled={checking}
                onClick={() => void reissueStatusLink()}
              >
                Email me a fresh status link
              </button>
            </p>
            {reissueNotice && <p role="status">{reissueNotice}</p>}
            {error && (
              <p role="alert" className="live-error">
                {error}
              </p>
            )}
            <Link href="/privacy">Back to privacy information</Link>
          </div>
        </main>
        <ExperienceFooter />
      </div>
    );
  }

  if (verifying) {
    return (
      <div className="renova-experience">
        <ExperienceHeader />
        <main
          id="main-content"
          className="experience-container experience-contact-page"
        >
          <span className="experience-eyebrow">PRIVACY REQUEST</span>
          <h1>Verifying your request…</h1>
          <p>Please wait while the verification link is checked.</p>
        </main>
        <ExperienceFooter />
      </div>
    );
  }

  if (submitted) {
    const nextSteps = privacyRequestNextSteps(submitted.status);
    return (
      <div className="renova-experience">
        <ExperienceHeader />
        <main
          id="main-content"
          className="experience-container experience-contact-page"
        >
          <div className="experience-confirmation" role="status">
            <CheckCircle2 size={32} />
            <h3>{nextSteps.heading}</h3>
            {submitted.reference ? (
              <p>
                Reference: <strong>{submitted.reference}</strong>. Keep this
                for your records.
              </p>
            ) : (
              <p>
                If a request already exists for this email, check your inbox
                for the verification or status link we sent earlier. If this
                is a new request, a verification link is on its way to your
                email address.
              </p>
            )}
            <p>{nextSteps.body}</p>
            <p>
              Your account stays usable while the team reviews the request.
              Erasure, where it applies, happens only after legal review —
              nothing is deleted by filing this request.
            </p>
            <button
              className="experience-button"
              onClick={() => setSubmitted(null)}
            >
              File another request
            </button>{" "}
            <Link href="/privacy">Back to privacy information</Link>
          </div>
        </main>
        <ExperienceFooter />
      </div>
    );
  }

  return (
    <div className="renova-experience">
      <ExperienceHeader />
      <main
        id="main-content"
        className="experience-container experience-contact-page"
      >
        <span className="experience-eyebrow">PRIVACY REQUEST</span>
        <h1>File a privacy request</h1>
        <p>
          Ask NIRMAQ to show, correct or delete the personal data it holds about
          you. Your request goes to the NIRMAQ team for review — the team
          confirms what can be done after legal review.
        </p>
        <form className="experience-contact-form" onSubmit={submit} noValidate>
          <div className="experience-form-row">
            <label>
              Email address
              <input
                name="email"
                type="email"
                required
                maxLength={320}
                autoComplete="email"
              />
            </label>
          </div>
          <fieldset className="experience-form-row">
            <legend>Request type</legend>
            {PRIVACY_REQUEST_TYPES.map((type) => (
              <label key={type}>
                <input
                  type="radio"
                  name="type"
                  value={type}
                  required
                  defaultChecked={type === "ACCESS"}
                />{" "}
                {PRIVACY_REQUEST_TYPE_LABELS[type]}
              </label>
            ))}
          </fieldset>
          <div className="experience-form-row">
            <label>
              Details (optional)
              <textarea
                name="details"
                rows={4}
                minLength={2}
                maxLength={2000}
                placeholder="What should the team know about your request?"
              />
            </label>
          </div>
          {error && (
            <p role="alert" className="live-error">
              {error}
            </p>
          )}
          <p className="live-note">
            If you are not signed in, we email you a verification link before
            the request is reviewed. Filing a deletion request does not delete
            anything by itself: the team reviews it, legal, financial or
            security holds can pause it, and erasure happens out of band only
            after legal review.
          </p>
          <button className="experience-button" disabled={busy} type="submit">
            {busy ? "Filing…" : "File privacy request"}
          </button>
        </form>
        <p>
          <Link href="/privacy">Back to privacy information</Link>
        </p>
      </main>
      <ExperienceFooter />
    </div>
  );
}
