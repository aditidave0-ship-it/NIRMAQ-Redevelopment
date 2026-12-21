// Web3Forms enquiry delivery.
//
// The access key is created at https://web3forms.com for info@nirmaq.in
// and is safe to expose in the browser bundle: it only routes submissions
// to that inbox. It is wired in below as the default, so no Vercel env
// var is required to go live; the env var only overrides it on rotation.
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
  // Honeypot value from the hidden form field; real visitors leave it empty.
  website?: string;
};

// Access key created for info@nirmaq.in (provided by the owner
// 2026-12-21). Public by design; VITE_WEB3FORMS_ACCESS_KEY in the renova
// Vercel project overrides it if the key is ever rotated.
const DEFAULT_WEB3FORMS_ACCESS_KEY = "a9e1c0e7-f199-498b-8dd2-6f5ab5455b75";

export function web3FormsAccessKey(): string {
  return (
    (import.meta.env.VITE_WEB3FORMS_ACCESS_KEY as string | undefined)?.trim() ||
    DEFAULT_WEB3FORMS_ACCESS_KEY
  );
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
  if (enquiry.website) throw new Error("Unable to send enquiry.");
  const reference = `REQ-${new Date().getUTCFullYear()}-${Math.random()
    .toString(36)
    .slice(2, 8)
    .toUpperCase()}`;
  const response = await fetcher(WEB3FORMS_ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify({
      access_key: accessKey,
      subject: `[NIRMAQ enquiry ${reference}] ${enquiry.subject}`,
      from_name: "NIRMAQ website",
      replyto: enquiry.email,
      name: enquiry.name,
      email: enquiry.email,
      phone: enquiry.phone,
      organization: enquiry.organizationName,
      city: enquiry.city,
      actor_type: enquiry.actorType,
      experience_years: enquiry.experienceYears ?? "",
      source: enquiry.source,
      reference,
      message: enquiry.message,
      botcheck: false,
    }),
  });
  const result = (await response.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
  } | null;
  if (!response.ok || result?.success !== true)
    throw new Error(
      typeof result?.message === "string" && result.message
        ? result.message
        : "Your enquiry could not be sent. Please try again or write to info@nirmaq.in.",
    );
  return reference;
}
