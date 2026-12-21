/**
 * Feasibility Dashboard (/feasibility-dashboard).
 *
 * The society contact-person dashboard Aditi sent as a standalone file
 * (27 Nov 2026), now as a page on the site — same format, in the
 * approved no-box "Society File" look. Fields follow Aditi's order
 * (10 Dec 2026): society name; CTS No. with District-Taluka-Village
 * dropdowns; Google location; society address; plot area (sq.m);
 * road width; residential/commercial members; carpet area utilized
 * residential/commercial (sq.m); conveyance; PRC (Property Card);
 * DP remarks — then additional information and the contact/send
 * section the team needs to reply.
 *
 * The society fills it in here. The NIRMAQ team sees the record
 * through the enquiry, at info@nirmaq.in — there is no team view on
 * this page (Aditi, 27 Nov 2026).
 *
 * Honesty rules for this page (same as the documents dashboard):
 * - The working record is saved on the visitor's own device only
 *   (localStorage) while they prepare it. Nothing here claims the
 *   record has reached NIRMAQ.
 * - The handover goes through the existing requirement enquiry
 *   pipeline (./requirement-enquiry — no parallel backend): the
 *   record travels in the enquiry as structured text. The files
 *   themselves are emailed to info@nirmaq.in by the society — only
 *   the file names chosen travel in the enquiry, and the page and
 *   the brief say so plainly. A failed send shows an honest error
 *   with the email fallback, never fake success.
 * - Nothing here promises an area, an FSI, or a return. The maximum
 *   viable extra area is worked out in the detailed study, never
 *   computed by this page. The totals shown are the society's own
 *   figures added up — members and carpet area, nothing more.
 */

import type { RequirementEnquiryDetails } from "./requirement-enquiry.ts";
import { isMapsLink } from "../lib/maps-link.ts";
import {
  DOCUMENT_EXTENSIONS,
  parseNumericInput,
  validateEnquiryFields,
  validateNumericField,
  validateTextField,
  type FieldErrors,
} from "../lib/validation.ts";

export { isMapsLink };

export const DISTRICT_OPTIONS = ["Mumbai City", "Mumbai Sub"] as const;
export const TALUKA_OPTIONS = [
  "Mumbai City",
  "Andheri",
  "Borivali",
  "Kurla",
] as const;
export const PROPERTY_CARD_OPTIONS = [
  "Available",
  "Not Available",
  "Pending",
] as const;
export const ROAD_WIDTH_OPTIONS = [
  "6.10 M",
  "9.15 M",
  "12.20 M",
  "13.40 M",
  "18.3 M",
  "27.45 M",
  "36.6 M",
  "Other / To be confirmed",
] as const;

/**
 * Revenue villages per taluka — the Village dropdown follows the Taluka
 * picked above it (Aditi, 27 Nov 2026: "put the drop-down in the
 * village").
 *
 * The lists are the Mumbai Suburban district's own (mumbaisuburban.gov.in
 * — village panchayats): 87 revenue villages across Andheri (25),
 * Borivali (33) and Kurla (29). Mumbai City district publishes no
 * revenue-village list of its own, so its taluka offers "Mumbai City"
 * itself. "Other / To be confirmed" follows the Road Width pattern in
 * this same form, for a society whose village is not on the list.
 */
export const VILLAGE_OPTIONS: Record<string, readonly string[]> = {
  Andheri: [
    "Ambivali",
    "Andheri",
    "Bandivali",
    "Bandra",
    "Bapnale",
    "Bramhanvada",
    "Chakala",
    "Danda",
    "Gundavali",
    "Ismaliya",
    "Juhu",
    "Kolekalyan",
    "Kondivita",
    "Madh",
    "Majas",
    "Marol",
    "Mogara",
    "Mulgaon",
    "Oshivara",
    "Parighkhar",
    "Parjapur",
    "Sahar",
    "Varsova",
    "Vileparle",
    "Vyaravali",
  ],
  Borivali: [
    "Aare",
    "Akshe",
    "Akurli",
    "Borivali",
    "Charkop",
    "Chinchvali",
    "Dahisar",
    "Darvali",
    "Dindoshi",
    "Eksar",
    "Eksar Pahadi",
    "Erangal",
    "Gorai",
    "Goregaon",
    "Gundgaon",
    "Kalerabad",
    "Kandivali",
    "Kanheri",
    "Kurar",
    "Magathane",
    "Malad",
    "Malvani",
    "Mandpeshwar",
    "Manori",
    "Maroshi",
    "Marve",
    "Pahadi Goregaon",
    "Poisar",
    "Sai",
    "Shimpavali",
    "Tulsi",
    "Vadhvan",
    "Valnai",
  ],
  Kurla: [
    "Anik",
    "Asalphe",
    "Bhandup",
    "Borla",
    "Chandivali",
    "Chembur",
    "Devnar",
    "Ghatkopar",
    "Hariyali",
    "Kanjur",
    "Kirol",
    "Kopari",
    "Kurla",
    "Mahul",
    "Manbudruk",
    "Mandale",
    "Mankhurd",
    "Maravali",
    "Mohili",
    "Mulund",
    "Nahur",
    "Paspoli",
    "Pavai",
    "Saki",
    "Tirandaj",
    "Tungva",
    "Turbhe",
    "Vadhavali",
    "Vikroli",
  ],
  "Mumbai City": ["Mumbai City"],
};

export const VILLAGE_OTHER_OPTION = "Other / To be confirmed";

/** The Village dropdown's options for the taluka picked — empty until one is picked. */
export function villagesForTaluka(taluka: string): string[] {
  const villages = VILLAGE_OPTIONS[taluka];
  if (!villages) return [];
  return [...villages, VILLAGE_OTHER_OPTION];
}

export type DashboardAnswers = {
  /** Contact person — kept with the contact/send section. */
  contactPerson: string;
  societyName: string;
  ctsNumber: string;
  district: string;
  taluka: string;
  village: string;
  address: string;
  googleLocation: string;
  /** Documents: conveyance, PRC (Property Card), DP remarks. */
  propertyCard: string;
  conveyanceFiles: string[];
  dpRemarkFiles: string[];
  plotAreaSqm: string;
  roadWidth: string;
  /** 3. Number of Members & Carpet Area Utilized. */
  resMembers: string;
  resArea: string;
  comMembers: string;
  comArea: string;
  /** 4. Additional Information. */
  additionalInfo: string;
};

export const EMPTY_DASHBOARD_ANSWERS: DashboardAnswers = {
  contactPerson: "",
  societyName: "",
  ctsNumber: "",
  district: "",
  taluka: "",
  village: "",
  address: "",
  googleLocation: "",
  propertyCard: "",
  conveyanceFiles: [],
  dpRemarkFiles: [],
  plotAreaSqm: "",
  roadWidth: "",
  resMembers: "",
  resArea: "",
  comMembers: "",
  comArea: "",
  additionalInfo: "",
};

export type DashboardSectionId =
  | "basic"
  | "documents"
  | "members"
  | "additional";

export type DashboardSection = {
  id: DashboardSectionId;
  number: string;
  title: string;
};

export const DASHBOARD_SECTIONS: DashboardSection[] = [
  { id: "basic", number: "01", title: "Society & Property" },
  {
    id: "members",
    number: "02",
    title: "Number of Members & Carpet Area Utilized",
  },
  { id: "documents", number: "03", title: "Documents" },
  { id: "additional", number: "04", title: "Additional Information" },
];

function parseNonNegative(value: string): number | null {
  const num = parseNumericInput(value);
  return num !== null && num >= 0 ? num : null;
}

/** Total members: residential + commercial. Null while either side is not a number. */
export function membersTotal(answers: DashboardAnswers): number | null {
  const residential = parseNonNegative(answers.resMembers);
  const commercial = parseNonNegative(answers.comMembers);
  if (residential === null || commercial === null) return null;
  return residential + commercial;
}

/** Total carpet area in sq.m: residential + commercial. Null while either side is not a number. */
export function carpetTotalSqm(answers: DashboardAnswers): number | null {
  const residential = parseNonNegative(answers.resArea);
  const commercial = parseNonNegative(answers.comArea);
  if (residential === null || commercial === null) return null;
  return residential + commercial;
}

/** Plot area in sq.ft — the file asks for sq.m; the enquiry carries sq.ft (× 10.764, rounded), as the intake form does. */
export function plotAreaSqft(answers: DashboardAnswers): number | null {
  const sqm = parseNonNegative(answers.plotAreaSqm);
  if (sqm === null) return null;
  return Math.round(sqm * 10.764);
}


/** Whether the society has given this section, in the form the section asks for. */
export function isSectionGiven(
  section: DashboardSectionId,
  answers: DashboardAnswers,
): boolean {
  switch (section) {
    case "basic":
      return (
        answers.societyName.trim() !== "" &&
        answers.ctsNumber.trim() !== "" &&
        answers.district.trim() !== ""
      );
    case "documents":
      return (
        answers.propertyCard.trim() !== "" ||
        answers.conveyanceFiles.length > 0 ||
        answers.dpRemarkFiles.length > 0
      );
    case "members": {
      const total = membersTotal(answers);
      return total !== null && total > 0;
    }
    case "additional":
      return answers.additionalInfo.trim() !== "";
  }
}

export type DashboardReadiness = {
  sectionsGiven: number;
  sectionsTotal: number;
  ready: boolean;
  missing: DashboardSection[];
};

/**
 * Readiness to send: the Basic Details section (society, CTS,
 * district) and the Members section are given. The Documents section
 * and Additional Information are not blocking — the team can ask for
 * what is missing after the record arrives.
 */
export function dashboardReadiness(
  answers: DashboardAnswers,
): DashboardReadiness {
  const given = DASHBOARD_SECTIONS.filter((section) =>
    isSectionGiven(section.id, answers),
  );
  const ready =
    isSectionGiven("basic", answers) && isSectionGiven("members", answers);
  return {
    sectionsGiven: given.length,
    sectionsTotal: DASHBOARD_SECTIONS.length,
    ready,
    missing: DASHBOARD_SECTIONS.filter(
      (section) => !isSectionGiven(section.id, answers),
    ),
  };
}

export type DashboardContact = {
  role: string;
  phone: string;
  email: string;
  consent: boolean;
};

export const EMPTY_DASHBOARD_CONTACT: DashboardContact = {
  role: "",
  phone: "",
  email: "",
  consent: false,
};

/**
 * Per-field validation for sending the record (inline + focus-first).
 * Contact fields use the shared enquiry validation; every other
 * field is capped/range-checked before Web3Forms.
 */
export function validateDashboardSendFields(
  answers: DashboardAnswers,
  contact: DashboardContact,
): FieldErrors {
  const errors: FieldErrors = {};
  const check = (field: string, error: string | null) => {
    if (error) errors[field] = error;
  };
  const enquiry = validateEnquiryFields({
    name: answers.contactPerson,
    organizationName: answers.societyName,
    email: contact.email,
    phone: contact.phone,
    consent: contact.consent,
  });
  if (enquiry.name) errors.contactPerson = enquiry.name.replace("your name", "the contact person for your society");
  if (enquiry.organizationName)
    errors.societyName = enquiry.organizationName.replace("your organization", "the name of your housing society");
  if (enquiry.email) errors.email = enquiry.email;
  if (enquiry.phone) errors.phone = enquiry.phone;
  if (enquiry.consent) errors.consent = enquiry.consent;
  check("ctsNumber", validateTextField(answers.ctsNumber, { label: "CTS No. / F.P. No.", min: 1, max: 120, required: true }));
  if (!answers.district.trim())
    errors.district = "Please choose the district your society is in.";
  else if (!DISTRICT_OPTIONS.includes(answers.district as (typeof DISTRICT_OPTIONS)[number]))
    errors.district = "Please choose a district from the list.";
  if (answers.taluka && !TALUKA_OPTIONS.includes(answers.taluka as (typeof TALUKA_OPTIONS)[number]))
    errors.taluka = "Please choose a taluka from the list.";
  check("village", validateTextField(answers.village, { label: "village", max: 120 }));
  check("address", validateTextField(answers.address, { label: "society address", max: 1000, multiline: true }));
  if (answers.googleLocation.trim() !== "" && !isMapsLink(answers.googleLocation))
    errors.googleLocation =
      "The Google Location does not look like a Google Maps link — please paste the link from Google Maps Share, or leave it blank.";
  check("plotAreaSqm", validateNumericField(answers.plotAreaSqm, { label: "the plot area in square metres", min: 0.01, max: 10_000_000 }));
  if (answers.roadWidth && !ROAD_WIDTH_OPTIONS.includes(answers.roadWidth as (typeof ROAD_WIDTH_OPTIONS)[number]))
    errors.roadWidth = "Please choose a road width from the list.";
  if (answers.propertyCard && !PROPERTY_CARD_OPTIONS.includes(answers.propertyCard as (typeof PROPERTY_CARD_OPTIONS)[number]))
    errors.propertyCard = "Please choose a property card status from the list.";
  check("resMembers", validateNumericField(answers.resMembers, { label: "the number of residential members", min: 0, max: 100_000, integer: true }));
  check("comMembers", validateNumericField(answers.comMembers, { label: "the number of commercial members", min: 0, max: 100_000, integer: true }));
  check("resArea", validateNumericField(answers.resArea, { label: "the residential carpet area", min: 0, max: 10_000_000 }));
  check("comArea", validateNumericField(answers.comArea, { label: "the commercial carpet area", min: 0, max: 10_000_000 }));
  check("additionalInfo", validateTextField(answers.additionalInfo, { label: "additional information", max: 4000, multiline: true }));
  check("role", validateTextField(contact.role, { label: "role", max: 120 }));
  for (const [field, files] of [["conveyanceFiles", answers.conveyanceFiles], ["dpRemarkFiles", answers.dpRemarkFiles]] as const) {
    if (!Array.isArray(files) || files.length > 20)
      errors[field] = "Please choose at most 20 files.";
    else if (files.some((name) => typeof name !== "string" || name.length > 255 || !DOCUMENT_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(ext))))
      errors[field] = `Please choose only ${DOCUMENT_EXTENSIONS.join(", ")} files.`;
  }
  return errors;
}

/** Validation errors for sending the record, in plain language. Empty means it can be sent. */
export function validateDashboardSend(
  answers: DashboardAnswers,
  contact: DashboardContact,
): string[] {
  return Object.values(validateDashboardSendFields(answers, contact));
}

function orNotGiven(value: string): string {
  const trimmed = value.trim();
  return trimmed === "" ? "Not given yet" : trimmed;
}

function filesLine(label: string, files: string[]): string {
  if (files.length === 0) return `${label}: not given yet`;
  const names = files.map((name) => name.trim()).filter((name) => name !== "");
  if (names.length === 0) return `${label}: not given yet`;
  return `${label}: file${names.length === 1 ? "" : "s"} chosen — ${names.join("; ")} (send the file itself by email to info@nirmaq.in)`;
}

/**
 * Maps the dashboard record onto the existing requirement enquiry
 * payload. Everything the pipeline does not have a field for travels
 * in the brief as structured plain text — no field is dropped
 * silently. The file names chosen are listed; the files themselves
 * are emailed by the society, and the brief says so.
 */
export function buildDashboardEnquiryDetails(
  answers: DashboardAnswers,
  contact: DashboardContact,
): RequirementEnquiryDetails {
  const readiness = dashboardReadiness(answers);
  const memberCount = membersTotal(answers);
  const carpetTotal = carpetTotalSqm(answers);
  const plotSqft = plotAreaSqft(answers);

  const briefLines: string[] = [
    "Feasibility dashboard record — sent from the society feasibility dashboard",
    `Contact person: ${orNotGiven(answers.contactPerson)}`,
    `Name of the Society: ${orNotGiven(answers.societyName)}`,
    `CTS No. / F.P. No.: ${orNotGiven(answers.ctsNumber)}`,
    `District: ${orNotGiven(answers.district)}`,
    `Taluka: ${orNotGiven(answers.taluka)}`,
    `Village: ${orNotGiven(answers.village)}`,
    `Google Location: ${
      answers.googleLocation.trim() === ""
        ? "Not given yet"
        : isMapsLink(answers.googleLocation)
          ? answers.googleLocation.trim()
          : "Omitted — not a recognised Google Maps link"
    }`,
    `Society Address: ${orNotGiven(answers.address)}`,
    answers.plotAreaSqm.trim() === ""
      ? "Plot Area: not given yet"
      : `Plot Area: ${answers.plotAreaSqm.trim()} sq.m (${plotSqft === null ? "—" : plotSqft.toLocaleString("en-IN")} sq.ft)`,
    `Road Width: ${orNotGiven(answers.roadWidth)}`,
  ];
  if (memberCount !== null) {
    briefLines.push(
      `Members: ${answers.resMembers.trim() || "0"} residential, ${answers.comMembers.trim() || "0"} commercial (${memberCount} in total)`,
    );
  } else {
    briefLines.push("Members: not given yet");
  }
  if (carpetTotal !== null) {
    briefLines.push(
      `Carpet area utilized: ${answers.resArea.trim() || "0"} sq.m residential, ${answers.comArea.trim() || "0"} sq.m commercial (${carpetTotal.toLocaleString("en-IN")} sq.m in total)`,
    );
  } else {
    briefLines.push("Carpet area utilized: not given yet");
  }
  briefLines.push(filesLine("Conveyance", answers.conveyanceFiles));
  briefLines.push(`PRC (Property Card): ${orNotGiven(answers.propertyCard)}`);
  briefLines.push(filesLine("DP Remarks", answers.dpRemarkFiles));
  briefLines.push(
    `Additional Information: ${orNotGiven(answers.additionalInfo)}`,
  );
  briefLines.push(
    readiness.ready
      ? "Society details and members are given — ready for the team to review."
      : `Still needed before the team can review: ${readiness.missing.map((section) => section.title).join("; ")}`,
  );
  briefLines.push(
    "Documents to send by email: the files listed above are to be attached to an email to info@nirmaq.in — the record alone does not carry the files.",
  );

  return {
    societyName: answers.societyName.trim(),
    location: answers.district.trim() || "Not provided on this dashboard",
    societyType: "Co-operative Housing Society",
    memberCount: memberCount ?? 0,
    buildingAge: 0,
    landType: undefined,
    plotArea: plotSqft ?? undefined,
    conveyanceStatus:
      answers.conveyanceFiles.length === 0
        ? "Conveyance document not given yet"
        : "Conveyance document chosen — file to follow by email",
    structuralAudit: undefined,
    services: ["Feasibility review"],
    timeline: "Not specified",
    brief: briefLines.join("\n"),
    contactName: answers.contactPerson.trim(),
    contactRole: contact.role.trim() || "Committee member",
    phone: contact.phone.trim(),
    email: contact.email.trim(),
    consent: contact.consent,
  };
}
