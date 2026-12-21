import { submitWeb3FormsEnquiry } from "../lib/web3forms.ts";
import {
  parseNumericInput,
  validateEnquiryFields,
  validateNumericField,
  type FieldErrors,
} from "../lib/validation.ts";

/**
 * Housing Society Step 1 (/feasibility-check).
 *
 * Aditi's specification (10 Dec 2026): one step only — no Step 2,
 * no Step 3, no on-page outlook. The society gives six building
 * details, then contact details and consent, and submits directly
 * as an enquiry through the existing pipeline
 * (delivered via Web3Forms to info@nirmaq.in, the system of record
 * for enquiries). The NIRMAQ team does
 * the detailed feasibility study privately; this page promises no
 * area, entitlement, figure or return.
 *
 * Her six fields, in her order:
 * 1. Plot area (square metres)
 * 2. Number of existing members
 * 3. Member bifurcation — residential / commercial
 * 4. Total area consumed by existing members (square metres)
 * 5. Area bifurcation — residential / commercial (square metres)
 * 6. Age of building (years)
 *
 * The bifurcations must reconcile with their totals — a split that
 * does not add up is an inline error, never silently corrected.
 */

export type SocietyStep1Details = {
  plotAreaSqm: string;
  totalMembers: string;
  residentialMembers: string;
  commercialMembers: string;
  totalAreaSqm: string;
  residentialAreaSqm: string;
  commercialAreaSqm: string;
  buildingAgeYears: string;
  societyName: string;
  contactName: string;
  phone: string;
  email: string;
  consent: boolean;
  /** Honeypot — hidden from people, filled only by bots. */
  website: string;
};

export const EMPTY_SOCIETY_STEP1: SocietyStep1Details = {
  plotAreaSqm: "",
  totalMembers: "",
  residentialMembers: "",
  commercialMembers: "",
  totalAreaSqm: "",
  residentialAreaSqm: "",
  commercialAreaSqm: "",
  buildingAgeYears: "",
  societyName: "",
  contactName: "",
  phone: "",
  email: "",
  consent: false,
  website: "",
};

function parseNumber(value: string): number | null {
  return parseNumericInput(value);
}

function parseCount(value: string): number | null {
  const num = parseNumber(value);
  return num !== null && Number.isInteger(num) && num >= 0 ? num : null;
}

/**
 * Per-field validation errors (inline display + focus-first-error).
 * Empty object means it can be sent. Contact fields use the shared
 * enquiry validation (name/organisation caps, email format, Indian/
 * international phone, consent) so this form is held to exactly the
 * same rules as Contact/registration before Web3Forms.
 */
export function validateSocietyStep1Fields(
  details: SocietyStep1Details,
): FieldErrors {
  const errors: FieldErrors = {};
  const check = (field: string, error: string | null) => {
    if (error) errors[field] = error;
  };
  check("plotAreaSqm", validateNumericField(details.plotAreaSqm, {
    label: "the plot area in square metres", min: 0.01, max: 10_000_000, required: true,
  }));
  check("totalMembers", validateNumericField(details.totalMembers, {
    label: "the number of existing members", min: 1, max: 100_000, integer: true, required: true,
  }));
  check("residentialMembers", validateNumericField(details.residentialMembers, {
    label: "the number of residential members (0 if none)", min: 0, max: 100_000, integer: true, required: true,
  }));
  check("commercialMembers", validateNumericField(details.commercialMembers, {
    label: "the number of commercial members (0 if none)", min: 0, max: 100_000, integer: true, required: true,
  }));
  const totalMembers = parseCount(details.totalMembers);
  const residentialMembers = parseCount(details.residentialMembers);
  const commercialMembers = parseCount(details.commercialMembers);
  if (
    totalMembers !== null && residentialMembers !== null && commercialMembers !== null &&
    residentialMembers + commercialMembers !== totalMembers
  )
    errors.totalMembers =
      `Residential (${residentialMembers}) + commercial (${commercialMembers}) members should add up to the total (${totalMembers}). Please check the member numbers.`;
  check("totalAreaSqm", validateNumericField(details.totalAreaSqm, {
    label: "the total area consumed by existing members, in square metres", min: 0.01, max: 10_000_000, required: true,
  }));
  check("residentialAreaSqm", validateNumericField(details.residentialAreaSqm, {
    label: "the residential area consumed, in square metres (0 if none)", min: 0, max: 10_000_000, required: true,
  }));
  check("commercialAreaSqm", validateNumericField(details.commercialAreaSqm, {
    label: "the commercial area consumed, in square metres (0 if none)", min: 0, max: 10_000_000, required: true,
  }));
  const totalArea = parseNumber(details.totalAreaSqm);
  const residentialArea = parseNumber(details.residentialAreaSqm);
  const commercialArea = parseNumber(details.commercialAreaSqm);
  if (
    totalArea !== null && residentialArea !== null && commercialArea !== null &&
    Math.abs(residentialArea + commercialArea - totalArea) > 0.01
  )
    errors.totalAreaSqm =
      `Residential (${residentialArea} sq.m) + commercial (${commercialArea} sq.m) area should add up to the total area consumed (${totalArea} sq.m). Please check the area figures.`;
  check("buildingAgeYears", validateNumericField(details.buildingAgeYears, {
    label: "the age of the building, in years", min: 0, max: 150, integer: true, required: true,
  }));
  const contact = validateEnquiryFields({
    name: details.contactName,
    organizationName: details.societyName,
    email: details.email,
    phone: details.phone,
    consent: details.consent,
  });
  if (contact.name) errors.contactName = contact.name.replace("your name", "your name, so the team knows who to speak to");
  if (contact.organizationName)
    errors.societyName = contact.organizationName.replace("your organization", "the name of your housing society");
  if (contact.email) errors.email = contact.email;
  if (contact.phone) errors.phone = contact.phone;
  if (contact.consent) errors.consent = contact.consent;
  return errors;
}

/** Validation errors in plain language. Empty means it can be sent. */
export function validateSocietyStep1(details: SocietyStep1Details): string[] {
  return Object.values(validateSocietyStep1Fields(details));
}

/**
 * The enquiry payload sent via Web3Forms to info@nirmaq.in. The six Step-1
 * details travel in the brief as structured plain text — no field
 * is dropped, and no figure is computed or promised.
 */
export function buildSocietyStep1EnquiryPayload(
  details: SocietyStep1Details,
) {
  if (!details.consent)
    throw new Error("Consent is required to submit an enquiry.");
  return {
    name: details.contactName.trim(),
    organizationName: details.societyName.trim(),
    email: details.email.trim(),
    phone: details.phone.trim(),
    city: "Mumbai",
    actorType: "Housing Society" as const,
    consent: true as const,
    source: "FEASIBILITY_PRELIMINARY" as const,
    website: details.website,
    message: [
      "Housing society Step 1 enquiry — submitted from the feasibility check",
      `Name of the Society: ${details.societyName.trim()}`,
      `Plot area: ${details.plotAreaSqm.trim()} sq.m`,
      `Number of existing members: ${details.totalMembers.trim()} (${details.residentialMembers.trim()} residential, ${details.commercialMembers.trim()} commercial)`,
      `Total area consumed by existing members: ${details.totalAreaSqm.trim()} sq.m (${details.residentialAreaSqm.trim()} sq.m residential, ${details.commercialAreaSqm.trim()} sq.m commercial)`,
      `Age of building: ${details.buildingAgeYears.trim()} years`,
      "The society has given Step 1 details only. The detailed feasibility study is for the NIRMAQ team to prepare — no figures have been promised to the society.",
    ].join("\n"),
  };
}

export async function sendSocietyStep1Enquiry(
  details: SocietyStep1Details,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const payload = buildSocietyStep1EnquiryPayload(details);
  return submitWeb3FormsEnquiry(
    {
      name: payload.name,
      organizationName: payload.organizationName,
      email: payload.email,
      phone: payload.phone,
      city: payload.city,
      actorType: payload.actorType,
      subject: "Housing society Step 1 enquiry",
      message: payload.message,
      source: payload.source,
      website: payload.website,
    },
    fetcher,
  );
}
