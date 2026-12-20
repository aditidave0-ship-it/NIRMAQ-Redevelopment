# NIRMAQ monitoring & alerts runbook

Written 21 Dec 2026 against `main` `71554c1`. Purpose: know within
minutes — not from a customer — if nirmaq.in, the API/database, or
enquiry email stops working, and know the first safe checks.

## What exists today (verified in code)

| Signal | State |
|---|---|
| `GET /api/healthz` | Exists. Process-up probe, returns `{"status":"ok"}`. |
| `GET /api/readyz` | Exists. Checks DB connection + required schema columns; `200 {"status":"ready"}` or `503`. Mounted before rate limiting so probes always answer. |
| Structured logs | pino with credential redaction; visible in Vercel function logs. No log-retention policy documented yet. |
| Audit logs | Admin/security actions recorded in Postgres. |
| Enquiry email jobs | Outbox with statuses `QUEUED / ACCEPTED / NOT_CONFIGURED / RETRY / MANUAL_REVIEW`; admin view `GET /api/admin/enquiry-email-jobs` (ADMIN session) incl. status counts and names-only mail-config status; retry drain cron `0 4 * * *` in `artifacts/renova/vercel.json`. `ACCEPTED` = provider acceptance, not inbox delivery. |
| Rate limits | DB-backed (per-IP + global) on the API. |
| Alert webhook hook | Code in `artifacts/api-server/src/lib/alerts.ts`, **default OFF** (see below). Fires on readyz failure and on email-job runs leaving `MANUAL_REVIEW`/`NOT_CONFIGURED` jobs. |
| Uptime monitoring | **Not set up** — no external checker evidenced in repo/docs. Owner setup below. |
| Error tracking (e.g. Sentry) | **Not installed** — no Sentry dependency or DSN in the repo (only an esbuild external-list mention). `docs/system-design-architecture.md` already flags this: add before public registration opens. Needs an owner account + privacy review first (below). |
| Spend caps / billing alerts | **Not evidenced in repo** — owner console check below. A budget *alert* is not a hard *cap*. |

## What to check, and alert thresholds

### External uptime checks (owner sets up — steps below)

| Check | URL | Expect | Interval | Alert when |
|---|---|---|---|---|
| Homepage | `https://nirmaq.in/` | HTTP 200 | 5 min | 2 consecutive failures |
| API process | `https://nirmaq.in/api/healthz` | 200 + `ok` | 5 min | 2 consecutive failures |
| API + database | `https://nirmaq.in/api/readyz` | 200 + `ready` | 5 min | 2 consecutive failures (any single 503 is worth a look; two in a row pages) |
| TLS certificate | `nirmaq.in` | valid | daily | expiry within 14 days |

Alert destination: an inbox/phone the owner actually watches, plus a
second person if possible. Do **not** alert only to
`info@nirmaq.in` — if mail is the thing that broke, the alert breaks
with it.

Reading the three checks together:

- Homepage down, healthz up → frontend/Vercel `renova` project or DNS.
- Homepage up, healthz down → API deployment (`api-server` project)
  or the `/api/*` rewrite.
- healthz up, readyz 503 → database (Neon) unreachable or schema
  columns missing. This is the highest-severity combo: the site
  looks alive but enquiries/accounts cannot work.

### Enquiry email jobs (admin check)

In the admin email-jobs view (or via the alert webhook below):

- `MANUAL_REVIEW > 0` → a job exhausted retries / aged past the safe
  resend window. A human must look before anything is re-sent.
- `NOT_CONFIGURED > 0` → mail environment variables missing/invalid
  on `api-server`. The same view shows which variable *names* are
  missing/invalid (never values).
- `RETRY` growing, or oldest `QUEUED` older than ~1 day → provider
  or cron problem; the daily drain runs `0 4 * * *`, and enquiry
  creation also attempts inline, so a day-old queue is abnormal.
- Remember: `ACCEPTED` only proves Resend accepted the message.
  Delivery proof is a real email in the Zoho `info@nirmaq.in` inbox.

### Spend / abuse (owner console check, monthly and after any spike)

- Vercel (both projects): usage vs plan limits; set usage/spend
  alerts where the plan offers them, and confirm whether a hard cap
  exists or only notifications. Confirm the plan is appropriate for
  commercial use.
- Neon: compute/storage usage alerts; confirm point-in-time restore
  availability (see `docs/backup-recovery-runbook-2026-11-26.md` —
  backups are not verified until a branch restore is rehearsed).
- Resend: sending volume/quota alerts; a sudden spike can mean abuse
  of the enquiry endpoint, not growth.
- Rule from the cost-checklist review: budget alerts alone do not
  stop a bill. Where a hard limit exists, prefer it; where it does
  not, the alert threshold must be low enough to act on in time.

## Owner setup 1 — free uptime checks (no code, ~15 minutes)

Nothing here is done for you; creating accounts is an owner action.

1. Pick a free-tier uptime service (examples owners commonly use:
   UptimeRobot, Better Stack, HetrixTools). Confirm the current free
   limits (monitor count, interval) on the provider's page at signup
   — free tiers change; do not pay for anything without deciding to.
2. Create the four monitors in the table above (homepage, healthz,
   readyz, TLS expiry). For healthz/readyz use keyword checks
   (`ok` / `ready`) if the free tier offers them, so a wrong-content
   200 still alerts.
3. Set alert contacts to an email/phone you watch daily; add a second
   contact if the tier allows.
4. Send the provider's test alert and confirm it actually arrives.
5. Note the provider + monitor names somewhere durable (this file's
   next update) — never paste account passwords or API keys into the
   repo, chat, or PRs.

## Owner setup 2 — alert webhook (code already in repo, default OFF)

`artifacts/api-server/src/lib/alerts.ts` POSTs a small JSON payload
(counts/status only, no personal data, no secrets in the body) to a
receiver the owner controls:

```json
{
  "source": "nirmaq-api",
  "event": "readyz_failed",
  "at": "2026-12-21T00:00:00.000Z",
  "details": { "check": "readyz", "status": 503 }
}
```

Events: `readyz_failed`, and `enquiry_email_jobs_attention` (details
carry the run counts when a processing run leaves `MANUAL_REVIEW` or
`NOT_CONFIGURED` jobs). Sends are time-bounded (3s), never throw into
the triggering request, and are throttled to one per event per
15 minutes per running instance so a failing probe cannot spam the
receiver.

To enable (owner only, after the PR carrying this code is merged on
Aditi's explicit instruction):

1. Create a webhook receiver you control (e.g. a chat-channel incoming
   webhook, or the uptime provider's webhook/alert integration).
   Confirm what it does with the payload and who can see it.
2. In Vercel → `api-server` project → Environment Variables
   (Production), set `RENOVA_ALERT_WEBHOOK_URL` to the receiver's
   **https** URL. Optionally set `RENOVA_ALERT_WEBHOOK_SECRET` to a
   random value you generate; it is sent as the
   `x-nirmaq-alert-secret` header for receiver-side verification.
   Values go only into Vercel — never chat, repo, or PR.
3. Redeploy `api-server` (env changes need a fresh deployment).
4. Verify safely: first in a Preview deployment with a test receiver
   if possible. There is deliberately no "send test alert" endpoint
   and production must not be broken to test alerting; until a real
   event fires, treat production alerting as configured-but-unproven
   and keep the external uptime checks as the primary signal.
5. To disable instantly: remove `RENOVA_ALERT_WEBHOOK_URL` and
   redeploy `api-server`.

## Future decision — error tracking (Sentry or similar)

Not installed, deliberately. Before public registration opens, the
owner decides: provider/account (owner signup), DSN into Vercel env
only, and a privacy pass — scrub personal data, enquiry contents,
tokens and cookies from events; sample rates; retention; who gets
alerts. Alert rule of thumb once installed: any new error type, and
5xx rate above a small threshold over 10 minutes. Do not add the SDK
inside an unrelated PR.

## First response when an alert fires

1. Open `https://nirmaq.in/`, then `/api/healthz`, then
   `/api/readyz`; use the combination table above to localise
   frontend vs API vs database.
2. Check Vercel: latest deployments for `renova` and `api-server`
   (did something just deploy?), then function logs for the failing
   window (pino logs are redacted; note request ids/timestamps).
3. If readyz is 503: check Neon project status/usage. Do not run
   migrations, edit production data, or change env/DNS/mail settings
   as a first response — those need owner approval for the concrete
   change (`STACK.md` gates).
4. If email jobs alert: open the admin email-jobs view; read status
   counts + mail-config names; do not force re-sends of
   `MANUAL_REVIEW` jobs without understanding why they stopped.
5. Rollback path for a bad deploy: redeploy the previous known-good
   Vercel deployment / revert the merge commit. Database rollback is
   PITR/branch restore per the backup runbook, never in-place edits.
6. After recovery: confirm all three checks green, one test enquiry
   end-to-end if enquiries were affected (real email in the Zoho
   inbox is the proof), and write down cause + duration.
