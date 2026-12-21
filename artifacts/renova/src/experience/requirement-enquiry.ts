import { submitWeb3FormsEnquiry } from "../lib/web3forms.ts";
import {
  firstFieldError,
  validateEnquiryFields,
  validateTextField,
} from "../lib/validation.ts";

export type RequirementEnquiryDetails = {
  societyName: string;
  location: string;
  societyType: string;
  memberCount: number;
  buildingAge: number;
  landType?: string;
  plotArea?: number;
  conveyanceStatus?: string;
  structuralAudit?: string;
  services: string[];
  timeline: string;
  brief?: string;
  contactName: string;
  contactRole: string;
  phone: string;
  email: string;
  consent: boolean;
  /** Honeypot — hidden from people, filled only by bots. */
  website?: string;
};

export function buildRequirementEnquiryPayload(
  details: RequirementEnquiryDetails,
) {
  // Same shared enquiry validation as every other enquiry form,
  // before Web3Forms: name/organisation caps, email format,
  // Indian/international phone, city cap, consent required.
  const contactError = firstFieldError(
    validateEnquiryFields({
      name: details.contactName,
      organizationName: details.societyName,
      email: details.email,
      phone: details.phone,
      city: details.location?.trim() || "Mumbai",
      consent: details.consent,
    }),
  );
  if (contactError) throw new Error(contactError);
  for (const [label, value, max] of [
    ["society type", details.societyType, 160],
    ["contact role", details.contactRole, 160],
    ["timeline", details.timeline, 160],
    ["land type", details.landType ?? "", 160],
    ["conveyance status", details.conveyanceStatus ?? "", 500],
    ["structural audit", details.structuralAudit ?? "", 500],
  ] as const) {
    const error = validateTextField(value, { label, max });
    if (error) throw new Error(error);
  }
  const briefError = validateTextField(details.brief ?? "", {
    label: "additional information",
    max: 15000,
    multiline: true,
  });
  if (briefError) throw new Error(briefError);
  for (const [label, value, max] of [
    ["Member households", details.memberCount, 100000],
    ["Building age", details.buildingAge, 300],
  ] as const) {
    if (!Number.isFinite(value) || value < 0 || value > max)
      throw new Error(`${label} is out of range.`);
  }
  if (
    details.plotArea !== undefined &&
    (!Number.isFinite(details.plotArea) ||
      details.plotArea < 0 ||
      details.plotArea > 100000000)
  )
    throw new Error("Plot area is out of range.");
  const services = (Array.isArray(details.services) ? details.services : [])
    .filter((service): service is string => typeof service === "string")
    .slice(0, 20)
    .map((service) => service.replace(/[\r\n]+/g, " ").slice(0, 120));
  return {
    name: details.contactName,
    organizationName: details.societyName,
    email: details.email,
    phone: details.phone,
    city: details.location?.trim() || "Mumbai",
    actorType: "Housing Society" as const,
    experienceYears: null,
    consent: true as const,
    message: [
      "Society redevelopment requirement enquiry",
      `Society type: ${details.societyType}`,
      `Member households: ${details.memberCount}`,
      `Building age: ${details.buildingAge} years`,
      `Land tenure: ${details.landType ?? "Not provided"}`,
      `Approximate plot area: ${details.plotArea ?? "Not provided"}`,
      `Conveyance status: ${details.conveyanceStatus ?? "Not provided"}`,
      `Structural audit: ${details.structuralAudit ?? "Not provided"}`,
      `Services requested: ${services.join(", ")}`,
      `Preferred timeline: ${details.timeline}`,
      `Committee contact role: ${details.contactRole}`,
      `Additional information: ${details.brief ?? "Not provided"}`,
    ].join("\n"),
  };
}

export async function sendRequirementEnquiry(
  details: RequirementEnquiryDetails,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const payload = buildRequirementEnquiryPayload(details);
  return submitWeb3FormsEnquiry(
    {
      name: payload.name,
      organizationName: payload.organizationName,
      email: payload.email,
      phone: payload.phone,
      city: payload.city,
      actorType: payload.actorType,
      experienceYears: payload.experienceYears,
      subject: "Society redevelopment requirement enquiry",
      message: payload.message,
      source: "FEASIBILITY_REQUIREMENT",
      website: details.website,
    },
    fetcher,
  );
}
