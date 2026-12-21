import { timingSafeEqual } from "node:crypto";

// The cron secret: RENOVA_CRON_SECRET (set in the api-server Vercel
// project by the owner) or CRON_SECRET (the value Vercel auto-provisions
// for projects with crons and sends as the Bearer token on cron
// invocations). Either value is accepted, so the owner sets one value in
// one place and the cron sends it. If neither is configured the caller
// is refused outright — fail closed, never an open cron endpoint.
//
// Security audit 2026-12-21 (Low): the configured secret must be at
// least 32 characters; a shorter configured value fails closed exactly
// like an unconfigured one, so a weak secret cannot guard the endpoint.
export const CRON_SECRET_MIN_LENGTH = 32;

export function isValidCronSecret(
  request: {
    get(name: string): string | undefined;
  },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const expected =
    env.RENOVA_CRON_SECRET?.trim() || env.CRON_SECRET?.trim() || "";
  if (expected.length < CRON_SECRET_MIN_LENGTH) return false;
  const headerSecret = request.get("x-renova-cron-secret")?.trim();
  const authorization = request.get("authorization")?.trim();
  const bearer = authorization?.toLowerCase().startsWith("bearer ")
    ? authorization.slice("bearer ".length).trim()
    : undefined;
  const provided = headerSecret || bearer;
  if (!provided || provided.length > 1024) return false;
  const left = Buffer.from(expected);
  const right = Buffer.from(provided);
  return left.length === right.length && timingSafeEqual(left, right);
}
