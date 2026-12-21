import { logger } from "./logger";

// Optional operational alert webhook (monitoring gap, 21 Dec 2026).
//
// Default OFF: with RENOVA_ALERT_WEBHOOK_URL unset this module does
// nothing — no network call, no behaviour change. The owner enables it
// by setting that variable (https URL of a webhook receiver they
// control) in the api-server environment; see
// docs/monitoring-alerts-runbook.md. RENOVA_ALERT_WEBHOOK_SECRET is an
// optional shared secret sent as a header so the receiver can verify
// the caller. Neither value is ever logged or put in the payload.
//
// Payloads carry counts/status only — never enquiry contents, email
// addresses, tokens, or any other personal data. Alerting must never
// break the request that triggered it: every failure path returns a
// result instead of throwing, and each send is time-bounded.

export type OperationalAlertEvent =
  | "readyz_failed"
  | "enquiry_email_jobs_attention";

export type OperationalAlertDetails = {
  check?: string;
  status?: number;
  processed?: number;
  accepted?: number;
  retry?: number;
  notConfigured?: number;
  manualReview?: number;
};

export type OperationalAlertResult = {
  sent: boolean;
  reason: "disabled" | "invalid_url" | "throttled" | "sent" | "failed";
};

export type OperationalAlertEnv = Record<string, string | undefined>;

export type OperationalAlertOptions = {
  env?: OperationalAlertEnv;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  throttleMs?: number;
};

// One alert per event per window per running instance. Serverless
// instances do not share this map, so it is a spam brake (e.g. an
// uptime checker or a prober hitting a failing /readyz), not a
// guarantee of exactly-one delivery.
export const OPERATIONAL_ALERT_THROTTLE_MS = 15 * 60_000;
const DEFAULT_TIMEOUT_MS = 3_000;
const lastSentAt = new Map<OperationalAlertEvent, number>();

export function resetOperationalAlertThrottleForTests(): void {
  lastSentAt.clear();
}

function isAllowedWebhookUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (url.protocol === "https:") return url;
  // Plain http only for a local receiver during development/testing.
  if (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1")
  )
    return url;
  return null;
}

export async function sendOperationalAlert(
  event: OperationalAlertEvent,
  details: OperationalAlertDetails = {},
  options: OperationalAlertOptions = {},
): Promise<OperationalAlertResult> {
  const env = options.env ?? process.env;
  const rawUrl = env.RENOVA_ALERT_WEBHOOK_URL?.trim();
  if (!rawUrl) return { sent: false, reason: "disabled" };

  const url = isAllowedWebhookUrl(rawUrl);
  if (!url) {
    // Name only — the URL itself may embed a receiver token.
    logger.warn(
      { event },
      "Operational alert webhook URL is invalid; alert not sent",
    );
    return { sent: false, reason: "invalid_url" };
  }

  const now = (options.now ?? Date.now)();
  const throttleMs = options.throttleMs ?? OPERATIONAL_ALERT_THROTTLE_MS;
  const last = lastSentAt.get(event);
  if (last !== undefined && now - last < throttleMs)
    return { sent: false, reason: "throttled" };
  // Claim the window before sending so concurrent failures on this
  // instance collapse into one alert even if the send then fails.
  lastSentAt.set(event, now);

  const secret = env.RENOVA_ALERT_WEBHOOK_SECRET?.trim();
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  try {
    const response = await (options.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret ? { "x-nirmaq-alert-secret": secret } : {}),
      },
      body: JSON.stringify({
        source: "nirmaq-api",
        event,
        at: new Date(now).toISOString(),
        details,
      }),
      signal: controller.signal,
      // A redirect must never carry the secret header to another origin.
      redirect: "error",
    });
    if (!response.ok) {
      logger.warn(
        { event, status: response.status },
        "Operational alert webhook rejected the alert",
      );
      return { sent: false, reason: "failed" };
    }
    return { sent: true, reason: "sent" };
  } catch (error) {
    logger.warn(
      { event, errName: (error as Error)?.name },
      "Operational alert webhook send failed",
    );
    return { sent: false, reason: "failed" };
  } finally {
    clearTimeout(timer);
  }
}
