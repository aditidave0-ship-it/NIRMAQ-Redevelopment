# Architecture — NIRMAQ (main `45f62ab`, Prompt J Run 2)

## Product, principals, protected resources

NIRMAQ is a Mumbai housing-society redevelopment platform: societies post
redevelopment opportunities, developers/PMCs/professionals express interest,
the NIRMAQ team assesses feasibility, and enquiries flow to an admin. The
public site is a React + Vite SPA (`artifacts/renova`, served from Vercel at
nirmaq.in, `/api/*` rewritten to a separate Vercel app hosting the Express
API). The API (`artifacts/api-server`, Express 5 + Drizzle + PostgreSQL on
Neon) holds the trust-sensitive state: user accounts, sessions, enquiries,
feasibility requests and documents (Vercel Blob, private), opportunities and
interests, privacy requests, and sandbox-only payment orders. Principals, by
rising trust: anonymous visitor (public pages, unauthenticated enquiry
submit, public privacy-request filing); authenticated SOCIETY / DEVELOPER /
PMC / PROFESSIONAL (own organisation only); ADMIN (all enquiries, privacy
queue, feasibility, retention). Registration is closed by a reviewed release
gate (`registration-release.ts`, all checks false) and by a frontend flag; the
only other admission is a test-token header for controlled staging.

## What changed since Run 1 (main `aeb7aa8` → `45f62ab`)

Three merges landed between the runs (50 files, +5,030/−2,364):

- **Prompt K (DPDP, PR #68, merged 29 Nov 2026):** public
  `/privacy/request` page (`PrivacyRequestPage.tsx`, `privacy-request.ts`),
  `PolicyConsentLine` on the sign-up flow, the admin privacy-request queue
  (`privacy-queue.ts`, `?view=privacy-requests`, ADMIN only), the
  "Delete my account" deletion-request flow (files a verified DELETION
  request to the admin queue; deletes nothing), breach-notification email
  templates (`email.ts`), and the breach runbook. No privacy-API, rate-limit
  or token-flow change.
- **Prompt H (safety fixes, PR #69, merged 29 Nov 2026):** the legacy demo
  API deleted (`routes/renova.ts` removed; `renovaRouter` unmounted),
  security headers on every `/api` response and in `vercel.json` (HSTS,
  `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, CSP),
  CORS allow-list only (per-request evaluation of `CORS_ORIGINS`, no `*`
  with credentials, no reflected Origin, fail-closed), a global enquiry
  rate limit (`ENQUIRY_SUBMIT` 20/hour per IP + `ENQUIRY_SUBMIT_GLOBAL`
  100/hour, enforced before the enquiry transaction), the `ilike`
  `%`/`_` escaping in the opportunities search, a first-admin provisioning
  CLI (`lib/db/scripts/provision-first-admin.mjs`, operator-only, refuses
  to run twice), a backup/recovery runbook, a secret sweep (clean), and
  `.env` added to `.gitignore`. The `chart.tsx` component and the
  `verify-live-workspace.mjs` script were deleted as unused.
- **Prompt L (pre-deploy checks, PR #71, merged 29 Nov 2026):** a
  standard rate-limit tier on all non-health routes
  (`STANDARD_REQUEST` 100/min per IP + `STANDARD_REQUEST_GLOBAL` 1000/min,
  mounted after the health probes), feasibility quotas
  (`FEASIBILITY_CREATE` 5/day per society, `FEASIBILITY_DOCUMENT` 20/day
  per request plus a hard count cap of 20 AVAILABLE documents per request),
  a reset-password rate limit (`RESET_PASSWORD` 5/hour per token,
  per-IP 50/hour), and a dependency refresh (qs 6.16.1, proxy-addr 2.0.8,
  undici 6.29.1). body-parser was deliberately left at 2.3.0 (gated on the
  F1/F4/F7 addendum decision); recharts was not removed.

## Stack and deployment paths

TypeScript throughout; pnpm workspace (`artifacts/*`, `lib/*`); Zod schemas
in `lib/api-zod`; Drizzle schema in `lib/db` with migrations `0000`–`0008`
on main (`0009` lives in unmerged PR #35; `0010` Phase B is provisional).
Build: `pnpm run build` (typecheck + per-package builds); API bundled with
esbuild (`build.mjs`, side-effect-free by design). Tests run on Node with
`tsx --test` plus PGlite integration suites. No `engines` pin and no Node
version in any Vercel config: the production runtime version is not
source-visible. The API has no `vercel.json` of its own in the repo; its
Vercel project settings live outside the repo. Offline build/test limits:
no sandbox exists in this environment, so no target code was executed in
this run.

## Production state at Run 2 (from the operator, not from this audit)

The production database is migrated and verified (28 Nov 2026: 9 journal
rows, 31 tables, 61 columns across the 6 key tables), but `/api/readyz`
still returns 503 — the live API is not reaching that database (a
connection problem, not a schema problem; the deciding check is the
`DATABASE_URL` value in the api-server Vercel project, which is currently
blocked by a Vercel 2FA prompt). The demo API is confirmed gone live: `GET
/api/dashboard` without a login now returns 404. Registration is closed.
Mail (Zoho + Resend sender verification) is not finished, so enquiry
emails are not yet delivered.

## Entry surfaces and source-to-sink paths

HTTP JSON API under `/api` (auth, enquiries, opportunities, profiles,
feasibility incl. raw document upload, privacy, workspace metrics, sandbox
billing + Razorpay webhook, admin email jobs, health); browser SPA routes
(public marketing/feasibility pages, `/platform/live` workspace, the public
`/privacy/request` page); email outbound via Resend (OTP, reset, enquiry
ack/admin, privacy verification, breach templates — templates only, no
sending path for breach mail); Vercel Blob for feasibility documents;
Razorpay sandbox API for orders. Input flows: unauthenticated `POST
/enquiries` → Zod → global + per-IP rate limit → fingerprint dedup
(advisory lock, 5/hour) → enquiry + consent event + two email jobs in one
transaction; authenticated opportunity/interest/feasibility flows → Zod →
org-scoped Drizzle queries → audit log; privacy request → email-token
verification (1 hour, 5 attempts) → admin queue with state-machine
transitions and legal/financial/security holds; fulfilment is a recorded
admin decision, never automated deletion. Auth flows: register →
HMAC-bound 6-digit OTP (10 min, 5 attempts, single-use) → scrypt password,
server-side httpOnly session (14 days, `credentialVersion` invalidation),
password reset via SHA-256-hashed single-use token (1 hour) with a
per-token rate limit. New in this run: the standard rate limit sits in
front of every non-health route; the first-admin CLI is the only admin
bootstrap path and is operator-only.

## Trust boundaries and strongest source-visible controls

- **Anonymous → authenticated:** `requireAuth()` + `readSession()` (token
  hash, expiry, `isActive`, `emailVerifiedAt`, `credentialVersion`).
- **Role → resource:** `requireRole()` on every `/admin/*` route
  (including the privacy queue); registration cannot yield ADMIN
  (`role-policy.ts`); ownership is always re-derived from the session org
  id in SQL joins (404 on mismatch, no existence oracle).
- **Anonymous → email/money:** per-account + per-IP rate limits on auth
  and privacy endpoints; a global enquiry limit (100/hour) plus the
  per-IP enquiry limit (20/hour) and the fingerprint dedup; a standard
  tier (100/min per IP, 1000/min global) on all non-health routes;
  feasibility create/document quotas with a hard document count cap;
  webhook HMAC + provider re-fetch + amount match; sandbox-only payments
  (`sandboxPaymentConfig` refuses production and non-test keys).
- **Browser → server:** SameSite=Lax session cookie is the only CSRF
  control (no token, no Origin check); CORS allowlist comes from
  `CORS_ORIGINS` env, credentials allowed, fail-closed when unset.
- **Stored data:** passwords scrypt + 16-byte salt; OTP/reset/privacy
  tokens SHA-256-hashed; consent events append-only in the enquiry
  transaction; documents magic-byte-checked, 10 MB cap, private blob,
  `attachment` download; a per-request document count cap (20).

## Starting paths

`artifacts/api-server/src/renova-app.ts`, `src/routes/`,
`src/lib/session.ts`, `src/lib/auth-tokens.ts`, `src/lib/auth-rate-limit.ts`,
`src/lib/standard-rate-limit.ts`, `src/lib/privacy-policy.ts`,
`src/lib/consent-policy.ts`, `artifacts/renova/src/App.tsx`,
`src/experience/`, `src/platform/`, `lib/db/src/schema/index.ts`,
`lib/db/drizzle/`, `lib/db/scripts/provision-first-admin.mjs`,
`pnpm-lock.yaml`, `artifacts/renova/vercel.json`, `.gitignore`.

## Prior coverage and revalidation targets

Run 1's ledger (`docs/security-audit-cloudflare-2026-11-26/`,
35 units) is the prior run. Its 8 confirmed findings are revalidated here:
F1 body-parser (source unchanged — still 2.3.0), F2 demo API (source
changed — deleted by H), F3 headers (source changed — added by H), F4
billing `approvalReference` (source unchanged), F5 enquiry rate limit
(source changed — global limit added by H), F6 feasibility quota (source
changed — quotas added by L), F7 consent withdrawal (source unchanged),
F8 `.gitignore` (source changed — `.env` added by H). Its 7
needs-validation records are re-checked (N2's database-baseline half is
now resolved by the operator's verified migration; N3's provisioning-path
half is now resolved by H's CLI; the rest are unchanged). Its 20 rejected
records are treated as stale claims: an unchanged rejection suppresses
only that exact claim, not review of the coverage unit — the units are
re-hunted. New since Run 1: the K privacy surfaces, the H first-admin CLI
and header/CORS changes, and the L rate-limit/quota surfaces, all inside
this run's coverage as new ledger units.

## Companion selection

Selected because recon found the boundary each describes: WEB-PROTOCOL-AND-
AUTH (sessions, OTP, reset, webhook, CORS/headers, the new standard tier);
CLIENT-SIDE (SPA rendering, localStorage drafts, `_blank` links, routing,
the new privacy-request page); DATA-ISOLATION-AND-LIFECYCLE (org
isolation, consent ledger, retention, backup/migration, the privacy queue);
CLOUD-AND-DEPLOYMENT (Vercel rewrites, trust proxy, secrets, Node runtime,
the first-admin CLI); SUPPLY-CHAIN-AND-RELEASE (pinned deps, lockfile,
`minimumReleaseAge`, the L refresh); RESOURCE-EXHAUSTION-AND-AVAILABILITY
(rate limits, quotas, uploads, enquiry spam, the standard tier).
Excluded with reasons (also per ledger unit): MEMORY-SAFETY-AND-BINARY
(JavaScript target, no native code/FFI/binary parsers); AI-AND-LLM (no AI
features or model calls); DESKTOP-MOBILE-AND-LOCAL-IPC (no native app or
local IPC); PROTOCOLS-RPC-AND-MESSAGING (no gRPC/brokers/queues; the one
webhook is plain HTTPS, covered by WEB-PROTOCOL-AND-AUTH).
