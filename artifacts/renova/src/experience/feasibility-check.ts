/**
 * Housing Society Step 1 (/feasibility-check).
 *
 * Aditi's specification (10 Dec 2026): one step only — no Step 2,
 * no Step 3, no on-page outlook. The society gives six building
 * details, then contact details and consent, and submits directly
 * as an enquiry through the existing pipeline
 * (frontend -> API -> PostgreSQL -> Admin). The NIRMAQ team does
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
  const num = Number.parseFloat(value.replace(/,/g, "").trim());
  return Number.isFinite(num) ? num : null;
}

function parseCount(value: string): number | null {
  const num = parseNumber(value);
  return num !== null && Number.isInteger(num) && num >= 0 ? num : null;
}

/** Validation errors in plain language. Empty means it can be sent. */
export function validateSocietyStep1(details: SocietyStep1Details): string[] {
  const errors: string[] = [];

  const plot = parseNumber(details.plotAreaSqm);
  if (plot === null || plot <= 0)
    errors.push("Please enter the plot area in square metres.");

  const totalMembers = parseCount(details.totalMembers);
  const residentialMembers = parseCount(details.residentialMembers);
  const commercialMembers = parseCount(details.commercialMembers);
  if (totalMembers === null || totalMembers <= 0)
    errors.push("Please enter the number of existing members.");
  if (residentialMembers === null)
    errors.push("Please enter the number of residential members (0 if none).");
  if (commercialMembers === null)
    errors.push("Please enter the number of commercial members (0 if none).");
  if (
    totalMembers !== null &&
    residentialMembers !== null &&
    commercialMembers !== null &&
    residentialMembers + commercialMembers !== totalMembers
  )
    errors.push(
      `Residential (${residentialMembers}) + commercial (${commercialMembers}) members should add up to the total (${totalMembers}). Please check the member numbers.`,
    );

  const totalArea = parseNumber(details.totalAreaSqm);
  const residentialArea = parseNumber(details.residentialAreaSqm);
  const commercialArea = parseNumber(details.commercialAreaSqm);
  if (totalArea === null || totalArea <= 0)
    errors.push(
      "Please enter the total area consumed by existing members, in square metres.",
    );
  if (residentialArea === null || residentialArea < 0)
    errors.push(
      "Please enter the residential area consumed, in square metres (0 if none).",
    );
  if (commercialArea === null || commercialArea < 0)
    errors.push(
      "Please enter the commercial area consumed, in square metres (0 if none).",
    );
  if (
    totalArea !== null &&
    residentialArea !== null &&
    commercialArea !== null &&
    Math.abs(residentialArea + commercialArea - totalArea) > 0.01
  )
    errors.push(
      `Residential (${residentialArea} sq.m) + commercial (${commercialArea} sq.m) area should add up to the total area consumed (${totalArea} sq.m). Please check the area figures.`,
    );

  const age = parseNumber(details.buildingAgeYears);
  if (age === null || age < 0 || age > 150)
    errors.push("Please enter the age of the building, in years.");

  if (details.societyName.trim().length < 2)
    errors.push("Please enter the name of your housing society.");
  if (details.contactName.trim().length < 2)
    errors.push("Please enter your name, so the team knows who to speak to.");
  if (details.phone.replace(/\D/g, "").length < 10)
    errors.push("Please enter a contact phone number.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(details.email.trim()))
    errors.push("Please enter a valid contact email address.");
  if (!details.consent)
    errors.push(
      "Please tick the consent box so NIRMAQ may contact your society about this enquiry.",
    );

  return errors;
}

/**
 * The enquiry payload for POST /api/enquiries. The six Step-1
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
  const response = await fetcher("/api/enquiries", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(buildSocietyStep1EnquiryPayload(details)),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || typeof result?.reference !== "string")
    throw new Error(
      typeof result?.error === "string"
        ? result.error
        : "Your enquiry could not be saved. Please try again later.",
    );
  return result.reference;
}
