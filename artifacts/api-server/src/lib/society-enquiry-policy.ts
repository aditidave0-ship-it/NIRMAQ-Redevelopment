import { createHash } from "node:crypto";
import { z } from "@workspace/api-zod";
import { phoneSchema } from "./validation";

// Society feasibility single-page form (owner direction 23 Dec 2026).
// This form is API -> PostgreSQL; it supersedes the Web3Forms route for
// THIS form only (see AGENTS.md). Every other public enquiry keeps the
// frontend -> Web3Forms -> mailbox flow.
//
// This module is the pure policy half: the request schema, the
// district/taluka relationship check against the shared Maharashtra
// locations data, the idempotency payload hash and the server-computed
// totals. The route (routes/society-enquiries.ts) owns persistence.

export const SOCIETY_ROAD_WIDTH_PRESETS = [
  6, 7.5, 9, 12, 13, 15, 18, 24, 30, 45, 60,
] as const;

export const SOCIETY_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const SOCIETY_DOCUMENT_MAX_COUNT = 5;
// The upload token is returned exactly once, in the creation response.
// It only authorises uploading documents to that one enquiry (never
// reading anything), so a week gives the society time to gather papers
// without leaving a long-lived credential outstanding.
export const SOCIETY_UPLOAD_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Optional free-text fields: an absent value, null and a blank string all
// mean "not given" and normalise to null, so the stored row and the
// idempotency payload hash do not depend on which spelling the client
// used.
function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max)
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional()
    .transform((value) => value ?? null);
}

function optionalCode(max = 80) {
  return z
    .string()
    .trim()
    .max(max)
    .regex(/^[A-Za-z0-9_-]*$/, "Invalid code")
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional()
    .transform((value) => value ?? null);
}

function optionalNonNegativeNumber(max: number) {
  return z
    .number()
    .finite()
    .min(0)
    .max(max)
    .nullable()
    .optional()
    .transform((value) => value ?? null);
}

// A Google location is a link the team can open, not arbitrary text and
// not an arbitrary URL: https only, and the host must be a Google Maps
// host (short links included). Coordinates pasted as text belong in the
// address field.
export function isGoogleLocationUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.username || url.password) return false;
  const host = url.hostname.toLowerCase();
  if (host === "maps.app.goo.gl" || host === "goo.gl") return true;
  // google.com, www.google.com, maps.google.com, google.co.in,
  // www.google.co.in, maps.google.co.in and other Google ccTLDs.
  return /^(?:[a-z0-9-]+\.)*google\.(?:com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/.test(
    host,
  );
}

const roadWidthSchema = z
  .discriminatedUnion("kind", [
    z
      .object({
        kind: z.literal("preset"),
        metres: z
          .number()
          .finite()
          .refine(
            (value) =>
              (SOCIETY_ROAD_WIDTH_PRESETS as readonly number[]).includes(value),
            { message: "Choose a road width from the list" },
          ),
      })
      .strict(),
    z
      .object({
        kind: z.literal("other"),
        metres: z.number().finite().positive().max(500),
      })
      .strict(),
    z.object({ kind: z.literal("not_sure") }).strict(),
  ])
  .nullable()
  .optional()
  .transform((value) => value ?? null);

export const societyEnquirySchema = z
  .object({
    societyName: z.string().trim().min(2).max(220),
    ctsNumber: optionalText(80),
    districtCode: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[A-Za-z0-9_-]+$/, "Invalid district code"),
    talukaCode: optionalCode(),
    villageLocality: optionalText(180),
    address: optionalText(2000),
    googleLocation: optionalText(2048).refine(
      (value) => value === null || isGoogleLocationUrl(value),
      { message: "Enter a valid Google Maps location link" },
    ),
    plotAreaSqm: optionalNonNegativeNumber(10_000_000),
    roadWidth: roadWidthSchema,
    buildingAgeYears: z
      .number()
      .int()
      .min(0)
      .max(300)
      .nullable()
      .optional()
      .transform((value) => value ?? null),
    residentialMembers: z.number().int().min(0).max(100_000),
    commercialMembers: z.number().int().min(0).max(100_000),
    residentialCarpetSqft: optionalNonNegativeNumber(100_000_000),
    commercialCarpetSqft: optionalNonNegativeNumber(100_000_000),
    remarks: optionalText(5000),
    contactName: z.string().trim().min(2).max(160),
    phone: phoneSchema,
    email: z
      .string()
      .trim()
      .max(320)
      .transform((value) => (value === "" ? null : value.toLowerCase()))
      .nullable()
      .optional()
      .transform((value) => value ?? null)
      .refine(
        (value) =>
          value === null || z.string().email().safeParse(value).success,
        { message: "Enter a valid email address" },
      ),
    consent: z.literal(true),
    marketingConsent: z.boolean(),
    // Honeypot, same contract as the public enquiry schema: real
    // visitors never fill it; any value rejects the submission before
    // rate limiting, storage or email jobs.
    website: z
      .string()
      .max(0)
      .transform(() => null)
      .nullable()
      .optional()
      .transform((value) => value ?? null),
  })
  .strict()
  .refine((value) => value.address !== null || value.googleLocation !== null, {
    message: "Give the society address or a Google location link",
    path: ["address"],
  });

export type SocietyEnquiryInput = z.infer<typeof societyEnquirySchema>;

// Idempotency-Key header: required, bounded, printable token characters
// only (a UUID or similar client-generated value).
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, "Invalid Idempotency-Key");

// ---------------------------------------------------------------------------
// District / taluka relationship
// ---------------------------------------------------------------------------
// The shared data lives in lib/maharashtra-locations.ts as
// MAHARASHTRA_DISTRICTS. The normaliser below deliberately accepts the
// shapes such a dataset is written in — an array of
// { code, name, talukas: [{ code, name }] }, the id/label spelling of the
// same, plain string talukas, or a record keyed by code — so the route
// validates against the data as published instead of dictating its
// spelling. Codes are compared exactly (after trimming): the code the
// form submits must be a code in the dataset, and a taluka code must
// belong to the submitted district.

export type NormalisedTaluka = { code: string; name: string };
export type NormalisedDistrict = {
  code: string;
  name: string;
  talukas: NormalisedTaluka[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pickString(
  record: Record<string, unknown>,
  keys: string[],
): string | null {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value))
      return String(value);
  }
  return null;
}

function normaliseTalukas(value: unknown): NormalisedTaluka[] {
  const talukas: NormalisedTaluka[] = [];
  const push = (code: string | null, name: string | null) => {
    if (code) talukas.push({ code, name: name ?? code });
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === "string") push(entry.trim() || null, entry.trim());
      else {
        const record = asRecord(entry);
        if (!record) continue;
        const code = pickString(record, [
          "code",
          "talukaCode",
          "id",
          "value",
          "slug",
          "name",
          "label",
        ]);
        const name = pickString(record, ["name", "label", "talukaName"]);
        push(code, name);
      }
    }
  } else {
    const record = asRecord(value);
    if (record)
      for (const [code, entry] of Object.entries(record)) {
        if (typeof entry === "string") push(code, entry);
        else {
          const inner = asRecord(entry);
          push(
            code,
            inner ? pickString(inner, ["name", "label", "talukaName"]) : code,
          );
        }
      }
  }
  return talukas;
}

export function normaliseMaharashtraDistricts(
  value: unknown,
): NormalisedDistrict[] {
  const districts: NormalisedDistrict[] = [];
  const push = (code: string | null, name: string | null, talukas: unknown) => {
    if (code)
      districts.push({
        code,
        name: name ?? code,
        talukas: normaliseTalukas(talukas),
      });
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      const record = asRecord(entry);
      if (!record) continue;
      push(
        pickString(record, [
          "code",
          "districtCode",
          "id",
          "value",
          "slug",
          "name",
          "label",
        ]),
        pickString(record, ["name", "label", "districtName"]),
        record.talukas ?? record.taluka ?? record.subdivisions,
      );
    }
  } else {
    const record = asRecord(value);
    if (record)
      for (const [code, entry] of Object.entries(record)) {
        const inner = asRecord(entry);
        if (!inner) {
          if (typeof entry === "string") push(code, entry, undefined);
          continue;
        }
        push(
          code,
          pickString(inner, ["name", "label", "districtName"]),
          inner.talukas ?? inner.taluka ?? inner.subdivisions,
        );
      }
  }
  return districts;
}

export type SocietyLocationCheck =
  | { ok: true; districtName: string; talukaName: string | null }
  | { ok: false; field: "districtCode" | "talukaCode"; message: string };

export function checkSocietyLocation(
  districts: unknown,
  districtCode: string,
  talukaCode: string | null,
): SocietyLocationCheck {
  const normalised = normaliseMaharashtraDistricts(districts);
  const district = normalised.find((entry) => entry.code === districtCode);
  if (!district)
    return {
      ok: false,
      field: "districtCode",
      message: "Choose a district from the list",
    };
  if (talukaCode === null)
    return { ok: true, districtName: district.name, talukaName: null };
  const taluka = district.talukas.find((entry) => entry.code === talukaCode);
  if (!taluka)
    return {
      ok: false,
      field: "talukaCode",
      message: "Choose a taluka in the selected district",
    };
  return { ok: true, districtName: district.name, talukaName: taluka.name };
}

// ---------------------------------------------------------------------------
// Idempotency payload hash + server totals
// ---------------------------------------------------------------------------

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value))
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",")}}`;
}

// Hash of the normalised submission (honeypot excluded — it is abuse
// signalling, not payload). Same Idempotency-Key + same hash is a replay
// of the original submission; same key + different hash is a conflict.
export function societyEnquiryPayloadHash(input: SocietyEnquiryInput): string {
  const { website: _website, ...payload } = input;
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}

export function societyEnquiryTotals(input: {
  residentialMembers: number;
  commercialMembers: number;
  residentialCarpetSqft: number | null;
  commercialCarpetSqft: number | null;
}): { totalMembers: number; totalCarpetSqft: number | null } {
  const carpetGiven =
    input.residentialCarpetSqft !== null || input.commercialCarpetSqft !== null;
  return {
    totalMembers: input.residentialMembers + input.commercialMembers,
    totalCarpetSqft: carpetGiven
      ? (input.residentialCarpetSqft ?? 0) + (input.commercialCarpetSqft ?? 0)
      : null,
  };
}

// Document file name + content type must agree with each other (the magic
// bytes are checked separately against the content type, reusing
// documentContentMatchesType from lib/feasibility-policy.ts).
export const SOCIETY_DOCUMENT_TYPES: Record<string, string[]> = {
  "application/pdf": [".pdf"],
  "image/jpeg": [".jpg", ".jpeg"],
  "image/png": [".png"],
};

export function societyDocumentNameMatchesType(
  fileName: string,
  contentType: string,
): boolean {
  const extensions = SOCIETY_DOCUMENT_TYPES[contentType];
  if (!extensions) return false;
  const lower = fileName.toLowerCase();
  return extensions.some((extension) => lower.endsWith(extension));
}

export const societyDocumentFileNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .regex(/^[^\u0000-\u001f\u007f]+$/, "Invalid file name");
