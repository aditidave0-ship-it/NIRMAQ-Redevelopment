import {
  DOCUMENT_EXTENSIONS,
  DOCUMENT_MIME_TYPES,
  FIELD_LIMITS,
  MAX_UPLOAD_BYTES,
  isValidOrganizationName,
  isValidPersonName,
  parseNumericInput,
  validateEmailField,
  validateFileSelection,
  validateNumericField,
  validatePhoneField,
  validateTextField,
  type FieldErrors,
} from "../lib/validation.ts";

/**
 * Society details form (/feasibility-check) — single page, six sections.
 *
 * Approved design (23 Dec 2026): one open form on ivory — society info,
 * location, building, members & carpet area, remarks & documents, then
 * contact and consent. Only fields marked * are required; the address /
 * Google location pair needs at least one of the two. Consent and the
 * optional marketing-updates tick start unticked and are kept separate:
 * consent covers responding to this enquiry (Privacy Notice), marketing
 * is an optional extra that never affects the enquiry.
 *
 * Submission goes to the NIRMAQ API (not Web3Forms):
 *   POST /api/society-enquiries            (Idempotency-Key: <uuid>)
 *     -> 201 { reference, uploadToken, totalMembers, totalCarpetSqft }
 *   PUT  /api/society-enquiries/{reference}/documents?filename=<name>
 *        raw file body, headers x-upload-token + Content-Type, with
 *        upload progress via XMLHttpRequest.
 * Success is shown only after the POST and every document upload have
 * completed — never a fake success. This page promises no area,
 * entitlement, figure or return; the detailed feasibility study is
 * prepared privately by the NIRMAQ team.
 */

export type TalukaOption = { code: string; name: string };
export type DistrictOption = {
  code: string;
  name: string;
  talukas: TalukaOption[];
};

/** Road-width presets in metres, in the approved order. */
export const ROAD_WIDTH_PRESETS = [
  6, 7.5, 9, 12, 13, 15, 18, 24, 30, 45, 60,
] as const;

export const MAX_SOCIETY_DOCUMENTS = 5;
export const MAX_SOCIETY_DOCUMENT_BYTES = MAX_UPLOAD_BYTES; // 10 MB per file
export const SOCIETY_DOCUMENT_EXTENSIONS = DOCUMENT_EXTENSIONS; // pdf/jpg/jpeg/png
export const SOCIETY_DOCUMENT_MIME_TYPES = DOCUMENT_MIME_TYPES;
export const SOCIETY_DOCUMENT_ACCEPT = ".pdf,.jpg,.jpeg,.png";

export type RoadWidthSelection = "" | "other" | "not_sure" | (string & {});

export type SocietyEnquiryForm = {
  societyName: string;
  ctsNumber: string;
  districtCode: string;
  talukaCode: string;
  villageLocality: string;
  address: string;
  googleLocation: string;
  plotAreaSqm: string;
  /** "" (not given), a preset value as text, "other" or "not_sure". */
  roadWidth: RoadWidthSelection;
  roadWidthOther: string;
  buildingAgeYears: string;
  residentialMembers: string;
  /** Optional; defaults to "0" (no commercial members). */
  commercialMembers: string;
  residentialCarpetSqft: string;
  commercialCarpetSqft: string;
  remarks: string;
  contactName: string;
  phone: string;
  email: string;
  /** Authorised + 18+ + privacy consent for this enquiry. Starts unticked. */
  consent: boolean;
  /** Optional marketing updates, separate from consent. Starts unticked. */
  marketingConsent: boolean;
  /** Honeypot — hidden from people, filled only by bots. */
  website: string;
};

export const EMPTY_SOCIETY_ENQUIRY: SocietyEnquiryForm = {
  societyName: "",
  ctsNumber: "",
  districtCode: "",
  talukaCode: "",
  villageLocality: "",
  address: "",
  googleLocation: "",
  plotAreaSqm: "",
  roadWidth: "",
  roadWidthOther: "",
  buildingAgeYears: "",
  residentialMembers: "",
  commercialMembers: "0",
  residentialCarpetSqft: "",
  commercialCarpetSqft: "",
  remarks: "",
  contactName: "",
  phone: "",
  email: "",
  consent: false,
  marketingConsent: false,
  website: "",
};

export type RoadWidthPayload =
  | { kind: "preset"; metres: number }
  | { kind: "other"; metres: number }
  | { kind: "not_sure" }
  | null;

export type SocietyEnquiryPayload = {
  societyName: string;
  ctsNumber?: string;
  districtCode: string;
  talukaCode?: string;
  villageLocality?: string;
  address?: string;
  googleLocation?: string;
  plotAreaSqm?: number;
  roadWidth: RoadWidthPayload;
  buildingAgeYears?: number;
  residentialMembers: number;
  commercialMembers: number;
  residentialCarpetSqft?: number;
  commercialCarpetSqft?: number;
  remarks?: string;
  contactName: string;
  phone: string;
  email?: string;
  consent: true;
  marketingConsent: boolean;
  website: string;
};

export type SocietyEnquiryResult = {
  reference: string;
  uploadToken: string;
  totalMembers: number;
  totalCarpetSqft: number;
};

/**
 * Google location link check: https only, no embedded credentials, and
 * only genuine Google Maps hosts — short share links, maps.google.*
 * hosts, or a google.* host actually pointing at /maps. A lookalike
 * such as google.com.evil.example never counts.
 */
export function isGoogleLocationLink(value: string): boolean {
  const trimmedValue = value.trim();
  if (!trimmedValue || trimmedValue.length > 2048) return false;
  let url: URL;
  try {
    url = new URL(trimmedValue);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password)
    return false;
  const host = url.hostname.toLowerCase();
  if (host === "maps.app.goo.gl") return url.pathname.length > 1;
  if (host === "goo.gl")
    return url.pathname === "/maps" || url.pathname.startsWith("/maps/");
  const googleHost =
    /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(
      host,
    );
  if (!googleHost) return false;
  if (host.startsWith("maps.google.")) return true;
  return url.pathname === "/maps" || url.pathname.startsWith("/maps/");
}

function trimmed(value: string): string {
  return value.trim();
}

function optionalText(value: string): string | undefined {
  const text = trimmed(value);
  return text ? text : undefined;
}

function optionalNumber(value: string): number | undefined {
  if (!trimmed(value)) return undefined;
  const num = parseNumericInput(value);
  return num === null ? undefined : num;
}

export function findDistrict(
  districts: readonly DistrictOption[],
  districtCode: string,
): DistrictOption | undefined {
  return districts.find((district) => district.code === districtCode);
}

/** Live totals for the navy band; unparseable entries count as 0. */
export function societyTotals(form: SocietyEnquiryForm): {
  totalMembers: number;
  totalCarpetSqft: number;
  hasCarpetArea: boolean;
} {
  const count = (value: string) => {
    const num = parseNumericInput(value);
    return num !== null && Number.isInteger(num) && num > 0 ? num : 0;
  };
  const area = (value: string) => {
    const num = parseNumericInput(value);
    return num !== null && num > 0 ? num : 0;
  };
  return {
    totalMembers:
      count(form.residentialMembers) + count(form.commercialMembers),
    totalCarpetSqft:
      area(form.residentialCarpetSqft) + area(form.commercialCarpetSqft),
    hasCarpetArea: Boolean(
      trimmed(form.residentialCarpetSqft) ||
        trimmed(form.commercialCarpetSqft),
    ),
  };
}

/**
 * Per-field validation errors (inline display + focus-first-error).
 * Empty object means it can be sent. Only *-marked fields are required,
 * plus at least one of address / Google location. District and taluka
 * codes are checked against the supplied Maharashtra location data, so
 * a taluka can never travel with the wrong district; a district with
 * zero talukas (Mumbai City) needs no taluka.
 */
export function validateSocietyEnquiryFields(
  form: SocietyEnquiryForm,
  districts: readonly DistrictOption[] = [],
): FieldErrors {
  const errors: FieldErrors = {};
  const check = (field: string, error: string | null) => {
    if (error) errors[field] = error;
  };

  // 01 — Society information
  check(
    "societyName",
    validateTextField(form.societyName, {
      label: "society name",
      min: 2,
      max: FIELD_LIMITS.organizationName,
      required: true,
    }),
  );
  if (!errors.societyName && !isValidOrganizationName(form.societyName))
    errors.societyName =
      "Please enter the society name using letters, numbers and common punctuation only.";
  check(
    "ctsNumber",
    validateTextField(form.ctsNumber, { label: "CTS / FP number", max: 80 }),
  );

  // 02 — Location
  const district = findDistrict(districts, form.districtCode);
  if (!trimmed(form.districtCode))
    errors.districtCode = "Please select your district.";
  else if (districts.length > 0 && !district)
    errors.districtCode = "Please select your district from the list.";
  if (trimmed(form.talukaCode)) {
    if (!district || district.talukas.length === 0)
      errors.talukaCode =
        "This district has no talukas, so no taluka is needed.";
    else if (!district.talukas.some((taluka) => taluka.code === form.talukaCode))
      errors.talukaCode = "Please select a taluka in the selected district.";
  }
  check(
    "villageLocality",
    validateTextField(form.villageLocality, {
      label: "village / locality",
      max: 180,
    }),
  );
  check(
    "address",
    validateTextField(form.address, {
      label: "society address",
      max: 2000,
      multiline: true,
    }),
  );
  if (trimmed(form.googleLocation) && !isGoogleLocationLink(form.googleLocation))
    errors.googleLocation =
      "Please paste a Google Maps location link, or leave this blank and give the address instead.";
  if (!errors.address && !trimmed(form.address) && !trimmed(form.googleLocation))
    errors.address =
      "Please add your society address or a Google location link — at least one is needed so the team can find your society.";

  // 03 — Building details (all optional)
  check(
    "plotAreaSqm",
    validateNumericField(form.plotAreaSqm, {
      label: "the plot area in square metres",
      min: 0.01,
      max: 10_000_000,
    }),
  );
  if (form.roadWidth === "other") {
    check(
      "roadWidthOther",
      validateNumericField(form.roadWidthOther, {
        label: "the road width in metres",
        min: 0.1,
        max: 500,
        required: true,
      }),
    );
  } else if (
    form.roadWidth !== "" &&
    form.roadWidth !== "not_sure" &&
    !ROAD_WIDTH_PRESETS.some((preset) => String(preset) === form.roadWidth)
  ) {
    errors.roadWidth = "Please select the road width from the list.";
  }
  check(
    "buildingAgeYears",
    validateNumericField(form.buildingAgeYears, {
      label: "the age of the building, in years",
      min: 0,
      max: 300,
      integer: true,
    }),
  );

  // 04 — Members and carpet area
  check(
    "residentialMembers",
    validateNumericField(form.residentialMembers, {
      label: "the number of residential members",
      min: 0,
      max: 100_000,
      integer: true,
      required: true,
    }),
  );
  check(
    "commercialMembers",
    validateNumericField(form.commercialMembers, {
      label: "the number of commercial members (0 if none)",
      min: 0,
      max: 100_000,
      integer: true,
    }),
  );
  check(
    "residentialCarpetSqft",
    validateNumericField(form.residentialCarpetSqft, {
      label: "the residential carpet area in square feet",
      min: 0,
      max: 100_000_000,
    }),
  );
  check(
    "commercialCarpetSqft",
    validateNumericField(form.commercialCarpetSqft, {
      label: "the commercial carpet area in square feet",
      min: 0,
      max: 100_000_000,
    }),
  );

  // 05 — Remarks (documents are validated with validateSocietyDocuments)
  check(
    "remarks",
    validateTextField(form.remarks, {
      label: "remarks",
      max: FIELD_LIMITS.message,
      multiline: true,
    }),
  );

  // 06 — Contact and consent
  check(
    "contactName",
    validateTextField(form.contactName, {
      label: "name, so the team knows who to speak to",
      min: 2,
      max: FIELD_LIMITS.name,
      required: true,
    }),
  );
  if (!errors.contactName && !isValidPersonName(form.contactName))
    errors.contactName =
      "Please enter your name using letters, spaces, dots, apostrophes or hyphens only.";
  check("phone", validatePhoneField(form.phone));
  if (trimmed(form.email)) check("email", validateEmailField(form.email));
  if (form.consent !== true)
    errors.consent =
      "Please tick the consent box to confirm you are authorised to share these details and agree to NIRMAQ responding to this enquiry.";

  return errors;
}

/** Validation errors in plain language. Empty means it can be sent. */
export function validateSocietyEnquiry(
  form: SocietyEnquiryForm,
  districts: readonly DistrictOption[] = [],
): string[] {
  return Object.values(validateSocietyEnquiryFields(form, districts));
}

type FileLike = { name: string; size: number; type?: string };

/**
 * Document selection check: PDF/JPG/PNG, at most 10 MB per file and at
 * most 5 files. No files is fine — documents are optional.
 */
export function validateSocietyDocuments(
  files: readonly FileLike[],
): string | null {
  if (files.length === 0) return null;
  return validateFileSelection(files, {
    label: "document",
    extensions: SOCIETY_DOCUMENT_EXTENSIONS,
    mimeTypes: SOCIETY_DOCUMENT_MIME_TYPES,
    maxBytes: MAX_SOCIETY_DOCUMENT_BYTES,
    maxCount: MAX_SOCIETY_DOCUMENTS,
  });
}

function roadWidthPayload(form: SocietyEnquiryForm): RoadWidthPayload {
  if (form.roadWidth === "") return null;
  if (form.roadWidth === "not_sure") return { kind: "not_sure" };
  if (form.roadWidth === "other") {
    const metres = parseNumericInput(form.roadWidthOther);
    if (metres === null)
      throw new Error("Please enter the road width in metres.");
    return { kind: "other", metres };
  }
  const metres = parseNumericInput(form.roadWidth);
  if (
    metres === null ||
    !ROAD_WIDTH_PRESETS.some((preset) => preset === metres)
  )
    throw new Error("Please select the road width from the list.");
  return { kind: "preset", metres };
}

/**
 * The exact JSON body for POST /api/society-enquiries. Optional fields
 * are omitted when blank rather than sent empty; roadWidth is null when
 * not given. Assumes validateSocietyEnquiryFields has passed.
 */
export function buildSocietyEnquiryPayload(
  form: SocietyEnquiryForm,
): SocietyEnquiryPayload {
  if (form.consent !== true)
    throw new Error("Consent is required to submit an enquiry.");
  const residentialMembers = parseNumericInput(form.residentialMembers);
  if (residentialMembers === null)
    throw new Error("Please enter the number of residential members.");
  const payload: SocietyEnquiryPayload = {
    societyName: trimmed(form.societyName),
    districtCode: trimmed(form.districtCode),
    roadWidth: roadWidthPayload(form),
    residentialMembers,
    commercialMembers: optionalNumber(form.commercialMembers) ?? 0,
    contactName: trimmed(form.contactName),
    phone: trimmed(form.phone),
    consent: true,
    marketingConsent: form.marketingConsent === true,
    website: form.website,
  };
  const ctsNumber = optionalText(form.ctsNumber);
  if (ctsNumber) payload.ctsNumber = ctsNumber;
  const talukaCode = optionalText(form.talukaCode);
  if (talukaCode) payload.talukaCode = talukaCode;
  const villageLocality = optionalText(form.villageLocality);
  if (villageLocality) payload.villageLocality = villageLocality;
  const address = optionalText(form.address);
  if (address) payload.address = address;
  const googleLocation = optionalText(form.googleLocation);
  if (googleLocation) payload.googleLocation = googleLocation;
  const plotAreaSqm = optionalNumber(form.plotAreaSqm);
  if (plotAreaSqm !== undefined) payload.plotAreaSqm = plotAreaSqm;
  const buildingAgeYears = optionalNumber(form.buildingAgeYears);
  if (buildingAgeYears !== undefined)
    payload.buildingAgeYears = buildingAgeYears;
  const residentialCarpetSqft = optionalNumber(form.residentialCarpetSqft);
  if (residentialCarpetSqft !== undefined)
    payload.residentialCarpetSqft = residentialCarpetSqft;
  const commercialCarpetSqft = optionalNumber(form.commercialCarpetSqft);
  if (commercialCarpetSqft !== undefined)
    payload.commercialCarpetSqft = commercialCarpetSqft;
  const remarks = optionalText(form.remarks);
  if (remarks) payload.remarks = remarks;
  const email = optionalText(form.email);
  if (email) payload.email = email;
  return payload;
}

export function createIdempotencyKey(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function")
    return cryptoObject.randomUUID();
  // Fallback for older browsers: RFC 4122 v4 shape from Math.random.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

async function readJsonSafely(response: {
  json?: () => Promise<unknown>;
}): Promise<Record<string, unknown>> {
  try {
    const data = response.json ? await response.json() : null;
    return data && typeof data === "object"
      ? (data as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function serverMessage(data: Record<string, unknown>): string | null {
  for (const key of ["message", "error"]) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return null;
}

export type SocietyDocumentFile = FileLike & { lastModified?: number };

/** Stable identity for a chosen file, so a retry skips finished uploads. */
export function societyDocumentKey(file: SocietyDocumentFile): string {
  return `${file.name}:${file.size}:${file.lastModified ?? 0}`;
}

export type UploadSocietyDocument = (
  reference: string,
  uploadToken: string,
  file: SocietyDocumentFile,
  onProgress?: (percent: number) => void,
) => Promise<void>;

function documentContentType(file: SocietyDocumentFile): string {
  if (file.type) return file.type;
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".png")) return "image/png";
  return "image/jpeg";
}

/**
 * PUT one document as the raw request body, reporting upload progress.
 * XMLHttpRequest is used because fetch cannot report upload progress.
 */
export const uploadSocietyDocument: UploadSocietyDocument = (
  reference,
  uploadToken,
  file,
  onProgress,
) =>
  new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const url = `/api/society-enquiries/${encodeURIComponent(reference)}/documents?filename=${encodeURIComponent(file.name)}`;
    xhr.open("PUT", url);
    xhr.setRequestHeader("x-upload-token", uploadToken);
    xhr.setRequestHeader("Content-Type", documentContentType(file));
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0)
        onProgress?.(Math.min(100, Math.round((event.loaded / event.total) * 100)));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
        return;
      }
      let message: string | null = null;
      try {
        message = serverMessage(
          JSON.parse(xhr.responseText) as Record<string, unknown>,
        );
      } catch {
        message = null;
      }
      reject(
        new Error(
          message ??
            `"${file.name}" could not be uploaded (error ${xhr.status}). Please try again.`,
        ),
      );
    };
    xhr.onerror = () =>
      reject(
        new Error(
          `"${file.name}" could not be uploaded — the connection was interrupted. Please try again.`,
        ),
      );
    xhr.send(file as unknown as Blob);
  });

export type SubmitSocietyEnquiryOptions = {
  fetcher?: typeof fetch;
  uploadDocument?: UploadSocietyDocument;
  /** Reused across retries so a resubmit cannot create a duplicate. */
  idempotencyKey?: string;
  /** Keys (societyDocumentKey) already uploaded in an earlier attempt. */
  alreadyUploaded?: ReadonlySet<string>;
  onFileProgress?: (file: SocietyDocumentFile, percent: number) => void;
  onFileUploaded?: (file: SocietyDocumentFile) => void;
  onUploadingFile?: (
    file: SocietyDocumentFile,
    index: number,
    total: number,
  ) => void;
  /** Token cached from the first 201; replay responses return null. */
  cachedUpload?: { reference: string; uploadToken: string } | null;
  onCreated?: (created: { reference: string; uploadToken: string }) => void;
};

/**
 * POST the enquiry, then upload each document in turn. Resolves only
 * after the POST and every upload succeed. If an upload fails, the
 * error names the saved reference so the society knows the enquiry
 * itself reached NIRMAQ and only the document needs another try.
 */
export async function submitSocietyEnquiry(
  form: SocietyEnquiryForm,
  files: readonly SocietyDocumentFile[] = [],
  options: SubmitSocietyEnquiryOptions = {},
): Promise<SocietyEnquiryResult> {
  const documentError = validateSocietyDocuments(files);
  if (documentError) throw new Error(documentError);
  const payload = buildSocietyEnquiryPayload(form);
  const fetcher = options.fetcher ?? fetch;
  const uploadDocument = options.uploadDocument ?? uploadSocietyDocument;

  let response: Response;
  try {
    response = await fetcher("/api/society-enquiries", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": options.idempotencyKey ?? createIdempotencyKey(),
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(
      "Your enquiry could not be sent — the connection was interrupted. Please check your connection and try again.",
    );
  }
  const data = await readJsonSafely(response);
  if (!response.ok)
    throw new Error(
      serverMessage(data) ??
        `Your enquiry could not be saved (error ${response.status}). Please try again later.`,
    );
  const reference = data.reference;
  const uploadToken =
    typeof data.uploadToken === "string" && data.uploadToken
      ? data.uploadToken
      : options.cachedUpload && options.cachedUpload.reference === reference
        ? options.cachedUpload.uploadToken
        : null;
  const remainingFiles = files.filter(
    (file) => !options.alreadyUploaded?.has(societyDocumentKey(file)),
  );
  if (
    typeof reference !== "string" ||
    !reference ||
    (!uploadToken && remainingFiles.length > 0)
  )
    throw new Error(
      "Your enquiry could not be confirmed. Please try again later, or email your details to info@nirmaq.in.",
    );
  if (uploadToken) options.onCreated?.({ reference, uploadToken });
  const result: SocietyEnquiryResult = {
    reference,
    uploadToken: uploadToken ?? "",
    totalMembers:
      typeof data.totalMembers === "number" ? data.totalMembers : 0,
    totalCarpetSqft:
      typeof data.totalCarpetSqft === "number" ? data.totalCarpetSqft : 0,
  };

  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    if (options.alreadyUploaded?.has(societyDocumentKey(file))) continue;
    options.onUploadingFile?.(file, index, files.length);
    try {
      await uploadDocument(reference, uploadToken as string, file, (percent) =>
        options.onFileProgress?.(file, percent),
      );
    } catch (error) {
      const detail =
        error instanceof Error ? error.message : "The upload failed.";
      throw new Error(
        `Your enquiry is saved with reference ${reference}, but ${detail} Press send again to retry the remaining document${files.length - index === 1 ? "" : "s"} — your enquiry will not be duplicated.`,
      );
    }
    options.onFileUploaded?.(file);
  }
  return result;
}
