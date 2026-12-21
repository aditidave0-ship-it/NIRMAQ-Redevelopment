import { z } from "@workspace/api-zod";

// Security audit 2026-12-21 (input validation sweep) — shared field
// schemas so every route validates the same way instead of each route
// inventing its own length/pattern rules.

// Phone numbers arrive in Indian and international formats
// ("+91 98765 43210", "022-4890-1234", "(022) 4890 1234"). Allow the
// punctuation people actually type, require 8-15 digits (ITU E.164
// bounds), and reject anything else — letters, control characters and
// markup never belong in a stored phone number.
export const phoneSchema = z
  .string()
  .trim()
  .min(8)
  .max(40)
  .regex(/^[+()\-.\s\d]+$/, "Enter a valid phone number")
  .refine(
    (value) => {
      const digits = value.replace(/\D/g, "").length;
      return digits >= 8 && digits <= 15;
    },
    { message: "Enter a valid phone number" },
  );

export const optionalPhoneSchema = phoneSchema.nullable().optional();

// Action endpoints that take no input (publish, close, process, prune…)
// must not silently accept a body: an unexpected field usually means a
// caller is trying to smuggle a parameter the handler never reads, or a
// stale client is posting to the wrong route. An absent body and an
// empty JSON object both pass; anything else is a 400.
export const emptyBodySchema = z.object({}).strict();

export function parseEmptyBody(body: unknown): void {
  emptyBodySchema.parse(body ?? {});
}
