/**
 * Expiring localStorage drafts.
 *
 * Feasibility drafts hold society/contact details on a possibly shared
 * device, so they must not live forever: saves are wrapped with a
 * timestamp and anything older than 30 days is treated as absent (and
 * removed by the caller). Legacy unwrapped drafts (saved before the
 * wrapper existed) are still accepted once, for backward
 * compatibility; the next save rewrites them in wrapped form.
 */

export const DRAFT_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type WrappedDraft<T> = { savedAt: number; data: T };

export function wrapDraft<T>(data: T, now: number = Date.now()): string {
  return JSON.stringify({ savedAt: now, data } satisfies WrappedDraft<T>);
}

/**
 * Parse a stored draft. Returns the payload, or null when there is
 * nothing usable (missing, malformed, or expired). Callers remove the
 * key when this returns null for a present-but-unusable value.
 */
export function unwrapDraft(
  raw: string | null,
  now: number = Date.now(),
): unknown {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if ("savedAt" in parsed || "data" in parsed) {
    const savedAt = parsed.savedAt;
    if (
      typeof savedAt !== "number" ||
      !Number.isFinite(savedAt) ||
      savedAt > now + 5 * 60 * 1000 ||
      now - savedAt > DRAFT_TTL_MS ||
      !isRecord(parsed.data)
    )
      return null;
    return parsed.data;
  }
  // Legacy format: the payload itself, with no timestamp.
  return parsed;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A stored string field, capped; anything else becomes "". */
export function draftString(value: unknown, maxLength = 2000): string {
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

/** A stored string-array field, item- and count-capped. */
export function draftStringArray(
  value: unknown,
  maxItems = 20,
  maxLength = 255,
): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .slice(0, maxItems)
    .map((item) => item.slice(0, maxLength));
}
