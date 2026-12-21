/**
 * Shared client-side form validation (2026-12-21 security audit).
 *
 * One place for the caps and formats every frontend form must enforce
 * before anything is submitted — enquiry forms in particular must not
 * rely on HTML5 attributes alone (they are bypassed by any non-browser
 * client and give no inline, per-field feedback). Limits mirror the
 * API schemas (artifacts/api-server/src/routes/enquiries.ts,
 * profiles.ts, feasibility.ts, privacy.ts) and the Web3Forms helper,
 * so the browser rejects the same input the server would. The server
 * (and sanitizeWeb3FormsEnquiry) stays the authority; this is the
 * first, user-facing line of defence.
 */

export const FIELD_LIMITS = {
  name: 160,
  organizationName: 220,
  email: 320,
  phone: 40,
  city: 160,
  location: 180,
  address: 1000,
  actorType: 80,
  subject: 200,
  message: 5000,
  messageMin: 10,
  search: 160,
  url: 500,
  logoUrl: 1000,
  fileName: 255,
} as const;

/** HTML `pattern` attribute for phone inputs (JS validation is stricter). */
export const PHONE_PATTERN = "[+0-9][0-9 ()\\-]{6,39}";
export const PIN_CODE_PATTERN = "[0-9]{6}";
export const INTEGER_PATTERN = "[0-9,]+";
export const DECIMAL_PATTERN = "[0-9,]+(\\.[0-9]+)?";

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const EMAIL_PATTERN =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function hasControlChars(value: string): boolean {
  return CONTROL_CHARS.test(value);
}

export type TextFieldOptions = {
  label: string;
  min?: number;
  max: number;
  required?: boolean;
  /** Allow \n/\t (message bodies); other controls are still rejected. */
  multiline?: boolean;
};

/** Validate one text field. Returns an error message, or null if valid. */
export function validateTextField(
  value: unknown,
  { label, min = 0, max, required = false, multiline = false }: TextFieldOptions,
): string | null {
  if (typeof value !== "string") return `Please enter your ${label}.`;
  const controls = multiline
    ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/
    : CONTROL_CHARS;
  if (controls.test(value))
    return `Your ${label} contains characters that are not allowed.`;
  const trimmed = value.trim();
  if (!trimmed)
    return required ? `Please enter your ${label}.` : null;
  if (trimmed.length < min)
    return `Your ${label} needs at least ${min} characters.`;
  if (trimmed.length > max)
    return `Your ${label} is too long (maximum ${max} characters).`;
  return null;
}

export function isValidEmail(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const email = value.trim().toLowerCase();
  return (
    email.length >= 3 &&
    email.length <= FIELD_LIMITS.email &&
    !hasControlChars(email) &&
    EMAIL_PATTERN.test(email) &&
    !email.includes("..")
  );
}

export function validateEmailField(
  value: unknown,
  label = "email address",
): string | null {
  if (typeof value !== "string" || !value.trim())
    return `Please enter your ${label}.`;
  if (value.trim().length > FIELD_LIMITS.email)
    return `Your ${label} is too long (maximum ${FIELD_LIMITS.email} characters).`;
  return isValidEmail(value)
    ? null
    : `Please enter a valid ${label}.`;
}

/**
 * Indian or international phone numbers.
 * Accepts: 98200 12345, +91 98200 12345, 09820012345, 919820012345,
 * landlines with STD code (022 1234 5678), and international numbers
 * in +<country code> form with 7–15 digits total (E.164 bounds).
 * Rejects letters, too few/many digits, and Indian mobiles that do
 * not start 6–9 when an Indian prefix is given.
 */
export function isValidPhone(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const phone = value.trim();
  if (!phone || phone.length > FIELD_LIMITS.phone) return false;
  if (hasControlChars(phone)) return false;
  if (!/^\+?[0-9\s().-]+$/.test(phone)) return false;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return false;
  // Indian mobile, with or without +91 / 91 / 0 prefix.
  if (/^(?:\+91|91|0)?[6-9]\d{9}$/.test(phone.replace(/[\s().-]/g, "")))
    return true;
  // Explicit Indian prefix but not a valid Indian mobile/landline.
  const compact = phone.replace(/[\s().-]/g, "");
  if (compact.startsWith("+91"))
    // Landline with a metro STD code; other landlines use 0<STD> form.
    return /^\+91(?:11|22|33|44|79|80)\d{8}$/.test(compact);
  // International: must carry a country code.
  if (compact.startsWith("+")) return digits.length >= 7;
  // Bare national number: 10 digits (mobile/landline) or 11 with 0/STD.
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("0"));
}

export function validatePhoneField(
  value: unknown,
  label = "phone number",
): string | null {
  if (typeof value !== "string" || !value.trim())
    return `Please enter your ${label}.`;
  if (value.trim().length > FIELD_LIMITS.phone)
    return `Your ${label} is too long (maximum ${FIELD_LIMITS.phone} characters).`;
  return isValidPhone(value)
    ? null
    : `Please enter a valid ${label} (for example 98200 12345 or +91 98200 12345).`;
}

/** https-only URL (profile website/logo fields are rendered as hrefs). */
export function isValidHttpsUrl(value: unknown, max: number = FIELD_LIMITS.url): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || hasControlChars(trimmed))
    return false;
  try {
    const url = new URL(trimmed);
    return (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.hostname.includes(".")
    );
  } catch {
    return false;
  }
}

export function validateHttpsUrlField(
  value: unknown,
  {
    label = "website",
    max = FIELD_LIMITS.url,
    required = false,
  }: { label?: string; max?: number; required?: boolean } = {},
): string | null {
  if (typeof value !== "string" || !value.trim())
    return required ? `Please enter your ${label}.` : null;
  return isValidHttpsUrl(value, max)
    ? null
    : `Your ${label} must be a valid https:// address (maximum ${max} characters).`;
}

export type NumericFieldOptions = {
  label: string;
  min?: number;
  max: number;
  integer?: boolean;
  required?: boolean;
};

/** Parse a user-typed number (commas allowed); null when not a clean number. */
export function parseNumericInput(value: unknown): number | null {
  if (typeof value === "number")
    return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/,/g, "").trim();
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function validateNumericField(
  value: unknown,
  { label, min = 0, max, integer = false, required = false }: NumericFieldOptions,
): string | null {
  const empty =
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "");
  if (empty) return required ? `Please enter ${label}.` : null;
  const num = parseNumericInput(value);
  if (num === null || num < min || num > max || (integer && !Number.isInteger(num)))
    return `Please enter ${label} (${integer ? "a whole number " : ""}between ${min.toLocaleString("en-IN")} and ${max.toLocaleString("en-IN")}).`;
  return null;
}

export type FileSelectionOptions = {
  label?: string;
  /** Lowercase extensions including the dot, e.g. [".pdf", ".png"]. */
  extensions: readonly string[];
  /** Accepted MIME types; checked when the browser reports one. */
  mimeTypes?: readonly string[];
  maxBytes: number;
  maxCount?: number;
};

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // matches api-server feasibility cap
export const DOCUMENT_EXTENSIONS = [".pdf", ".jpg", ".jpeg", ".png"] as const;
export const DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
] as const;
export const CHECKLIST_EXTENSIONS = [
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".doc",
  ".docx",
  ".xls",
  ".xlsx",
  ".csv",
] as const;

type FileLike = { name: string; size: number; type?: string };

/** Client-side file type/size/count validation. Error message or null. */
export function validateFileSelection(
  files: readonly FileLike[],
  {
    label = "file",
    extensions,
    mimeTypes,
    maxBytes,
    maxCount = 1,
  }: FileSelectionOptions,
): string | null {
  if (files.length === 0) return `Please choose a ${label}.`;
  if (files.length > maxCount)
    return `Please choose at most ${maxCount} ${label}${maxCount === 1 ? "" : "s"}.`;
  const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
  for (const file of files) {
    const name = typeof file?.name === "string" ? file.name : "";
    if (
      !name ||
      name.length > FIELD_LIMITS.fileName ||
      hasControlChars(name) ||
      /[/\\]/.test(name)
    )
      return `One ${label} has a name that is not allowed.`;
    const dot = name.lastIndexOf(".");
    const extension = dot >= 0 ? name.slice(dot).toLowerCase() : "";
    if (!extensions.includes(extension))
      return `"${name}" is not an accepted ${label} type. Please choose ${extensions.join(", ")} files.`;
    if (
      mimeTypes &&
      file.type &&
      !mimeTypes.includes(file.type.toLowerCase())
    )
      return `"${name}" is not an accepted ${label} type. Please choose ${extensions.join(", ")} files.`;
    if (!Number.isFinite(file.size) || file.size <= 0)
      return `"${name}" appears to be empty. Please choose another ${label}.`;
    if (file.size > maxBytes)
      return `"${name}" is too large (maximum ${maxMb} MB per ${label}).`;
  }
  return null;
}

export type EnquiryFieldInput = {
  name?: unknown;
  email?: unknown;
  phone?: unknown;
  organizationName?: unknown;
  city?: unknown;
  actorType?: unknown;
  subject?: unknown;
  message?: unknown;
  experienceYears?: unknown;
  consent?: unknown;
};

export type FieldErrors = Record<string, string>;

/**
 * Validate the fields every enquiry form shares, before Web3Forms.
 * Only fields present in the input are checked, so structured forms
 * (feasibility/intake) validate their contact block with the same
 * rules while keeping their own field checks. `consent`, when the
 * key is present, must be exactly true.
 */
export function validateEnquiryFields(
  input: EnquiryFieldInput,
  options: { messageMin?: number; messageMax?: number } = {},
): FieldErrors {
  const errors: FieldErrors = {};
  const check = (field: string, error: string | null) => {
    if (error) errors[field] = error;
  };
  if ("name" in input)
    check(
      "name",
      validateTextField(input.name, {
        label: "name",
        min: 2,
        max: FIELD_LIMITS.name,
        required: true,
      }),
    );
  if ("name" in input && !errors.name && !isValidPersonName(input.name))
    errors.name =
      "Please enter your name using letters, spaces, dots, apostrophes or hyphens only.";
  if ("email" in input) check("email", validateEmailField(input.email));
  if ("phone" in input) check("phone", validatePhoneField(input.phone));
  if ("organizationName" in input)
    check(
      "organizationName",
      validateTextField(input.organizationName, {
        label: "organization",
        min: 2,
        max: FIELD_LIMITS.organizationName,
        required: true,
      }),
    );
  if (
    "organizationName" in input &&
    !errors.organizationName &&
    !isValidOrganizationName(input.organizationName)
  )
    errors.organizationName =
      "Please enter the organization name using letters, numbers and common punctuation only.";
  if ("city" in input)
    check(
      "city",
      validateTextField(input.city, {
        label: "city",
        min: 2,
        max: FIELD_LIMITS.city,
        required: true,
      }),
    );
  if ("city" in input && !errors.city && !isValidCityName(input.city))
    errors.city =
      "Please enter your city using letters, spaces, dots, apostrophes or hyphens only.";
  if ("actorType" in input)
    check(
      "actorType",
      validateTextField(input.actorType, {
        label: "role",
        min: 2,
        max: FIELD_LIMITS.actorType,
        required: true,
      }),
    );
  if ("subject" in input)
    check(
      "subject",
      validateTextField(input.subject, {
        label: "subject",
        min: 3,
        max: FIELD_LIMITS.subject,
        required: true,
      }),
    );
  if ("message" in input)
    check(
      "message",
      validateTextField(input.message, {
        label: "message",
        min: options.messageMin ?? FIELD_LIMITS.messageMin,
        max: options.messageMax ?? FIELD_LIMITS.message,
        required: true,
        multiline: true,
      }),
    );
  if (
    "experienceYears" in input &&
    input.experienceYears !== null &&
    input.experienceYears !== undefined
  )
    check(
      "experienceYears",
      validateNumericField(input.experienceYears, {
        label: "your years of experience",
        min: 0,
        max: 80,
        integer: true,
        required: true,
      }),
    );
  if ("consent" in input && input.consent !== true)
    errors.consent =
      "Consent is required — please tick the consent box so NIRMAQ may contact you about this enquiry.";
  return errors;
}

export function firstFieldError(errors: FieldErrors): string | null {
  const values = Object.values(errors);
  return values.length > 0 ? values[0] : null;
}

/**
 * Move focus to the first invalid field (by name or data-field) so
 * keyboard/screen-reader users land on the problem. No-op outside
 * the browser or when the field is not rendered.
 */
export function focusFirstFieldError(
  root: ParentNode | null | undefined,
  errors: FieldErrors,
): void {
  if (!root || typeof document === "undefined") return;
  for (const field of Object.keys(errors)) {
    const element = root.querySelector<HTMLElement>(
      `[name="${CSS.escape(field)}"], [data-field="${CSS.escape(field)}"]`,
    );
    if (element) {
      element.focus();
      element.scrollIntoView?.({ block: "center", behavior: "smooth" });
      return;
    }
  }
}

/* ---- Live validation (21 Dec 2026): regexes, sanitisers, form state ---- */

/** Person names: letters (any script), spaces, dots, apostrophes, hyphens. */
export const PERSON_NAME_PATTERN = /^[\p{L}][\p{L}\s.'-]*$/u;
/** City names: same alphabet as person names. */
export const CITY_PATTERN = /^[\p{L}][\p{L}\s.,'-]*$/u;
/** Organisation/society names also allow digits and common punctuation. */
export const ORGANIZATION_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}\s.,'&()/-]*$/u;

export function isValidPersonName(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim().length >= 2 &&
    value.trim().length <= FIELD_LIMITS.name &&
    PERSON_NAME_PATTERN.test(value.trim())
  );
}

export function isValidCityName(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim().length >= 2 &&
    value.trim().length <= FIELD_LIMITS.city &&
    CITY_PATTERN.test(value.trim())
  );
}

export function isValidOrganizationName(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim().length >= 2 &&
    value.trim().length <= FIELD_LIMITS.organizationName &&
    ORGANIZATION_PATTERN.test(value.trim())
  );
}

const SANITIZERS: Record<string, (value: string) => string> = {
  // Phone: digits, leading +, spaces and ()-. only.
  phone: (v) => v.replace(/[^\d+ ()-]/g, "").replace(/(?!^)\+/g, ""),
  contactPhone: (v) => v.replace(/[^\d+ ()-]/g, "").replace(/(?!^)\+/g, ""),
  // Names/city: letters, spaces, dots, apostrophes, hyphens.
  name: (v) => v.replace(/[^\p{L}\s.'-]/gu, ""),
  contactName: (v) => v.replace(/[^\p{L}\s.'-]/gu, ""),
  city: (v) => v.replace(/[^\p{L}\s.,'-]/gu, ""),
  // Email: no spaces or control characters.
  email: (v) => v.replace(/[\s\u0000-\u001f\u007f]/g, ""),
  contactEmail: (v) => v.replace(/[\s\u0000-\u001f\u007f]/g, ""),
  // Experience / counts: digits only.
  experience: (v) => v.replace(/\D/g, "").slice(0, 2),
  experienceYears: (v) => v.replace(/\D/g, "").slice(0, 2),
};

/**
 * Live input filtering as the user types: strips characters that can
 * never be valid for the field and removes control characters from
 * every field. Unknown fields pass through minus control chars
 * (message keeps newlines/tabs).
 */
export function sanitizeFieldValue(field: string, value: string): string {
  const sanitizer = SANITIZERS[field];
  if (sanitizer) return sanitizer(value);
  if (field === "message")
    return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
  return value.replace(/[\u0000-\u001f\u007f]/g, "");
}

/** A form may be submitted only with zero errors and an empty honeypot. */
export function isFormValid(
  errors: FieldErrors,
  honeypot?: unknown,
): boolean {
  if (typeof honeypot === "string" && honeypot.trim() !== "") return false;
  return Object.keys(errors).length === 0;
}

export type LiveValidationResult = {
  errors: FieldErrors;
  isValid: boolean;
};

/**
 * Live-state validation for enquiry forms: run on every change/blur,
 * use `isValid` to enable/disable submit, show `errors[field]` once
 * the field is touched. Submit re-runs the same check as backstop.
 */
export function validateLiveEnquiry(
  input: EnquiryFieldInput & { website?: unknown },
  options: { messageMin?: number; messageMax?: number } = {},
): LiveValidationResult {
  const errors = validateEnquiryFields(input, options);
  return { errors, isValid: isFormValid(errors, input.website) };
}

/** Character counter state for length-limited fields. */
export function characterCounter(
  value: string,
  max: number,
): { count: number; max: number; remaining: number; nearLimit: boolean } {
  const count = value.length;
  return {
    count,
    max,
    remaining: Math.max(0, max - count),
    nearLimit: count >= max * 0.9,
  };
}
