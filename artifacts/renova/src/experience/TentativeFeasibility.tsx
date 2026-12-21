import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "wouter";
import { ArrowRight, ClipboardCheck } from "lucide-react";
import {
  assessTentativeFeasibility,
  TENTATIVE_FEASIBILITY_DISCLAIMER,
} from "./tentative-feasibility";
import type { TentativeFeasibilityResult } from "./tentative-feasibility";
import {
  focusFirstFieldError,
  parseNumericInput,
  validateNumericField,
  type FieldErrors,
} from "../lib/validation";

/**
 * Public tentative feasibility check for /societies.
 *
 * Qualitative screening only: the visitor enters facts about their own
 * building and sees an indication band with plain-language reasons.
 * Nothing is submitted, stored or sent anywhere — all state is local —
 * and the result carries no figures, entitlements or promises. The
 * full assessment is a NIRMAQ team workflow (internal simulator).
 */
export function TentativeFeasibility() {
  const [plotArea, setPlotArea] = useState("");
  const [homeCount, setHomeCount] = useState("");
  const [avgHomeSize, setAvgHomeSize] = useState("");
  const [buildingAge, setBuildingAge] = useState("");
  const [localityRate, setLocalityRate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const fieldError = (field: string) =>
    fieldErrors[field] ? (
      <span className="experience-field-error" id={`tentative-${field}-error`}>
        {fieldErrors[field]}
      </span>
    ) : null;
  const invalid = (field: string) => ({
    "aria-invalid": Boolean(fieldErrors[field]) || undefined,
    "aria-describedby": fieldErrors[field] ? `tentative-${field}-error` : undefined,
  });
  const [result, setResult] = useState<TentativeFeasibilityResult | null>(null);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields: FieldErrors = {};
    const check = (field: string, error: string | null) => {
      if (error) fields[field] = error;
    };
    check("plotArea", validateNumericField(plotArea, { label: "your plot area in sq.ft", min: 0.01, max: 100_000_000, required: true }));
    check("homeCount", validateNumericField(homeCount, { label: "the number of existing homes", min: 1, max: 100_000, integer: true, required: true }));
    check("avgHomeSize", validateNumericField(avgHomeSize, { label: "the average home size in carpet sq.ft", min: 0.01, max: 1_000_000, required: true }));
    check("buildingAge", validateNumericField(buildingAge, { label: "the building age in years", min: 0, max: 300, integer: true, required: true }));
    check("localityRate", validateNumericField(localityRate, { label: "the approximate sale rate per sq.ft", min: 0.01, max: 10_000_000 }));
    setFieldErrors(fields);
    if (Object.keys(fields).length > 0) {
      setError("Please enter your plot area, number of homes, average home size and building age.");
      setResult(null);
      focusFirstFieldError(event.currentTarget, fields);
      return;
    }
    setError(null);
    const rate = parseNumericInput(localityRate);
    setResult(
      assessTentativeFeasibility({
        plotAreaSqft: parseNumericInput(plotArea) ?? 0,
        homeCount: parseNumericInput(homeCount) ?? 0,
        avgHomeCarpetSqft: parseNumericInput(avgHomeSize) ?? 0,
        buildingAgeYears: parseNumericInput(buildingAge) ?? 0,
        localityRatePerSqft: rate !== null && rate > 0 ? rate : null,
      }),
    );
  }

  return (
    <section className="experience-tentative" aria-label="Tentative feasibility check">
      <span className="experience-eyebrow">Tentative feasibility check</span>
      <h2>A tentative first look at your building&rsquo;s potential</h2>
      <p className="experience-tentative-intro">
        Answer five short questions about your building and see a tentative
        indication of whether a detailed redevelopment feasibility study is
        worth your committee&rsquo;s time. This is a first look only — the
        detailed study is done by the NIRMAQ team. Ready to send your
        society&rsquo;s details to the team?{" "}
        <Link href="/feasibility-check">
          Start with society Step 1 →
        </Link>{" "}
        Already sure you want to proceed?{" "}
        <Link href="/societies/intake-form">
          Fill in the society intake form →
        </Link>{" "}
        Preparing your documents?{" "}
        <Link href="/societies/documents">
          See the feasibility documents checklist →
        </Link>
      </p>
      <form className="experience-tentative-card" onSubmit={handleSubmit} noValidate>
        <div className="experience-form-row">
          <label>
            Plot area (sq.ft)
            <input
              type="text"
              inputMode="numeric"
              placeholder="e.g. 18000"
              value={plotArea}
              onChange={(event) => setPlotArea(event.target.value)}
             name="plotArea" data-field="plotArea" {...invalid("plotArea")} required pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("plotArea")}
          </label>
          <label>
            Number of existing homes
            <input
              type="text"
              inputMode="numeric"
              placeholder="e.g. 40"
              value={homeCount}
              onChange={(event) => setHomeCount(event.target.value)}
             name="homeCount" data-field="homeCount" {...invalid("homeCount")} required pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("homeCount")}
          </label>
        </div>
        <div className="experience-form-row">
          <label>
            Average home size (carpet sq.ft)
            <input
              type="text"
              inputMode="numeric"
              placeholder="e.g. 500"
              value={avgHomeSize}
              onChange={(event) => setAvgHomeSize(event.target.value)}
             name="avgHomeSize" data-field="avgHomeSize" {...invalid("avgHomeSize")} required pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("avgHomeSize")}
          </label>
          <label>
            Building age (years)
            <input
              type="text"
              inputMode="numeric"
              placeholder="e.g. 32"
              value={buildingAge}
              onChange={(event) => setBuildingAge(event.target.value)}
             name="buildingAge" data-field="buildingAge" {...invalid("buildingAge")} required pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("buildingAge")}
          </label>
        </div>
        <label>
          Approx. sale rate in your locality (₹ / sq.ft) — optional
          <input
            type="text"
            inputMode="numeric"
            placeholder="e.g. 22000"
            value={localityRate}
            onChange={(event) => setLocalityRate(event.target.value)}
           name="localityRate" data-field="localityRate" {...invalid("localityRate")} pattern="[0-9,]+(\.[0-9]+)?" maxLength={20} />{fieldError("localityRate")}
        </label>
        {error && (
          <p className="experience-error" role="alert">
            {error}
          </p>
        )}
        <button type="submit" className="experience-button">
          See tentative indication
          <ArrowRight size={16} />
        </button>
      </form>
      {result && (
        <div
          className={`experience-tentative-result experience-tentative-result--${result.band}`}
        >
          <ClipboardCheck size={26} />
          <span className="experience-eyebrow">Tentative indication</span>
          <h3>{result.bandLabel}</h3>
          <ul>
            {result.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          <p className="experience-tentative-disclaimer">
            {TENTATIVE_FEASIBILITY_DISCLAIMER}
          </p>
          <Link
            className="experience-button"
            href="/contact?subject=Society%20feasibility"
          >
            Request a full feasibility assessment
            <ArrowRight size={16} />
          </Link>
        </div>
      )}
    </section>
  );
}
