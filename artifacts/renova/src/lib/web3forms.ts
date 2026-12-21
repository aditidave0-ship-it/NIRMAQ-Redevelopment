// Web3Forms enquiry delivery.
//
// The access key is created at https://web3forms.com for info@nirmaq.in
// and is safe to expose in the browser bundle: it only routes submissions
// to that inbox. It is wired in below as the default, so no Vercel env
// var is required to go live; the env var only overrides it on rotation.
//
// Web3Forms is the enquiry delivery processor and the NIRMAQ email
// inbox is the system of record for website enquiries (disclosed in
// the Privacy Notice and at each consent checkbox). Because the
// submission becomes an email, every field is validated and capped
// here — the single choke point all enquiry forms pass through — and
// CR/LF is stripped from header-adjacent fields (subject, name,
// email) so a crafted value cannot inject extra email headers.
import { isValidEmail, isValidPhone } from "./validation.ts";

const WEB3FORMS_ENDPOINT = "https://api.web3forms.com/submit";

export type Web3FormsEnquiry = {
  name: string;
  email: string;
  phone: string;
  organizationName: string;
  city: string;
  actorType: string;
  experienceYears?: number | null;
  subject: string;
  message: string;
  source: string;
  // Honeypot value from the hidden form field; real visitors leave it
  // empty. It is passed through as Web3Forms' `botcheck` so their
  // spam filter — not a hard-coded `false` — decides.
  website?: string;
};

export const WEB3FORMS_FIELD_LIMITS = {
  name: 160,
  email: 320,
  phone: 40,
  organizationName: 220,
  city: 160,
  actorType: 80,
  subject: 200,
  source: 64,
  message: 20000,
} as const;

// Access key created for info@nirmaq.in (provided by the owner
// 2026-12-21). Public by design; VITE_WEB3FORMS_ACCESS_KEY in the renova
// Vercel project overrides it if the key is ever rotated.
const DEFAULT_WEB3FORMS_ACCESS_KEY = "a9e1c0e7-f199-498b-8dd2-6f5ab5455b75";

export function web3FormsAccessKey(): string {
  // Guarded for node --test, where import.meta.env does not exist.
  // Direct member access so Vite inlines the value (or undefined) at
  // build time and the variable name never reaches the bundle.
  const configured =
    typeof import.meta.env === "object"
      ? (import.meta.env.VITE_WEB3FORMS_ACCESS_KEY as string | undefined)
      : undefined;
  return configured?.trim() || DEFAULT_WEB3FORMS_ACCESS_KEY;
}

/** Single-line field: strip CR/LF and other controls, collapse space. */
function singleLine(value: unknown, field: string, max: number): string {
  if (typeof value !== "string")
    throw new Error(`Please enter your ${field}.`);
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) throw new Error(`Please enter your ${field}.`);
  if (cleaned.length > max)
    throw new Error(`Your ${field} is too long (maximum ${max} characters).`);
  return cleaned;
}

export type SanitizedWeb3FormsEnquiry = Required<
  Omit<Web3FormsEnquiry, "experienceYears" | "website">
> & { experienceYears: number | null; botcheck: boolean };

/** Validate and cap every field; throws with a visitor-facing message. */
export function sanitizeWeb3FormsEnquiry(
  enquiry: Web3FormsEnquiry,
): SanitizedWeb3FormsEnquiry {
  const limits = WEB3FORMS_FIELD_LIMITS;
  const name = singleLine(enquiry.name, "name", limits.name);
  const email = singleLine(enquiry.email, "email address", limits.email)
    .replace(/\s+/g, "")
    .toLowerCase();
  if (!isValidEmail(email))
    throw new Error("Please enter a valid email address.");
  const phone = singleLine(enquiry.phone, "phone number", limits.phone);
  if (!isValidPhone(phone))
    throw new Error("Please enter a valid phone number.");
  if (typeof enquiry.message !== "string" || !enquiry.message.trim())
    throw new Error("Please enter your message.");
  const message = enquiry.message
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim();
  if (message.length > limits.message)
    throw new Error(
      `Your message is too long (maximum ${limits.message} characters).`,
    );
  let experienceYears: number | null = null;
  if (enquiry.experienceYears !== undefined && enquiry.experienceYears !== null) {
    if (
      !Number.isFinite(enquiry.experienceYears) ||
      enquiry.experienceYears < 0 ||
      enquiry.experienceYears > 80
    )
      throw new Error("Please enter your years of experience (0–80).");
    experienceYears = Math.round(enquiry.experienceYears);
  }
  return {
    name,
    email,
    phone,
    organizationName: singleLine(
      enquiry.organizationName,
      "organization",
      limits.organizationName,
    ),
    city: singleLine(enquiry.city, "city", limits.city),
    actorType: singleLine(enquiry.actorType, "role", limits.actorType),
    subject: singleLine(enquiry.subject, "subject", limits.subject),
    source: singleLine(enquiry.source, "source", limits.source),
    message,
    experienceYears,
    // Real honeypot passthrough: a filled hidden field reaches
    // Web3Forms as botcheck=true instead of being masked as false.
    botcheck:
      typeof enquiry.website === "string" && enquiry.website.trim() !== "",
  };
}

function enquiryReference(): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let suffix = "";
  const cryptoObject = globalThis.crypto;
  if (cryptoObject?.getRandomValues) {
    const bytes = cryptoObject.getRandomValues(new Uint8Array(6));
    suffix = Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
  } else {
    suffix = Math.random().toString(36).slice(2, 8).toUpperCase();
  }
  return `REQ-${new Date().getUTCFullYear()}-${suffix}`;
}

export async function submitWeb3FormsEnquiry(
  enquiry: Web3FormsEnquiry,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const accessKey = web3FormsAccessKey();
  if (!accessKey)
    throw new Error(
      "Enquiry email is not configured yet. Please write to info@nirmaq.in.",
    );
  const clean = sanitizeWeb3FormsEnquiry(enquiry);
  const reference = enquiryReference();
  const response = await fetcher(WEB3FORMS_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      access_key: accessKey,
      subject: `[NIRMAQ enquiry ${reference}] ${clean.subject}`,
      from_name: "NIRMAQ website",
      replyto: clean.email,
      name: clean.name,
      email: clean.email,
      phone: clean.phone,
      organization: clean.organizationName,
      city: clean.city,
      actor_type: clean.actorType,
      experience_years: clean.experienceYears ?? "",
      source: clean.source,
      reference,
      message: clean.message,
      botcheck: clean.botcheck,
    }),
  });
  const result = (await response.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
  } | null;
  if (!response.ok || result?.success !== true) {
    // Never echo an unbounded provider message back into the page.
    const providerMessage =
      typeof result?.message === "string"
        ? result.message.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 200)
        : "";
    throw new Error(
      providerMessage ||
        "Your enquiry could not be sent. Please try again or write to info@nirmaq.in.",
    );
  }
  return reference;
}
