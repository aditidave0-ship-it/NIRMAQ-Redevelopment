# Findings detail — Prompt J, Run 2 (main `45f62ab`)

Complete trace and reproduction for every confirmed medium (and high/critical — there are none above medium). The eight lows are given in condensed form; every record is fully specified in `findings.json` (validator: PASS, 44 findings).

**Honesty note for all reproductions below:** no target code was executed in this run — this environment has no OS-enforced sandbox. Reproductions are written for a local instance built from this exact commit in an isolated environment, never against production. Where a result could not be observed locally, that is stated in the record.

---

## body-parser 2.3.0 (CVE-2026-111181): one unauthenticated request crashes the API process

- **Severity:** medium · **Confidence:** medium · **Fingerprint:** `body-parser-cve-2026-111181-dos`
- **Vendor:** CVE-2026-111181, CVSS 7.5 HIGH, GHSA-27r3-jxmh-p828, disclosed 22 Oct 2026, fixed in body-parser 2.4.0 / 1.20.9. Official Express advisory fetched 28 Nov 2026 (expressjs.com/en/blog/2026-10-28-cve-2026-111181/).

### Root cause

Pinned dependency body-parser 2.3.0 contains the decompression-stream lifetime bug: after the first gzip member ends, raw-body detaches its error listener and body-parser calls next() while the request is still piped into the decoder; trailing bytes then raise an error with no listener, which Node turns into an uncaught exception and the process exits. The app enables the vulnerable path by mounting the parsers globally with default inflate.

### Intended behaviour

Compressed request bodies are decompressed safely or rejected; a malformed body produces a 400 response, never an uncaught exception or a process exit.

### Trace

| Step | Location | What happens |
|---|---|---|
| entrypoint (POST /enquiries handler) | `artifacts/api-server/src/routes/enquiries.ts:122` | POST /enquiries is reachable without any authentication and passes through the global parsers first. |
| propagation (createApp) | `artifacts/api-server/src/renova-app.ts:63` | express.json() mounted globally with default inflate: true (no inflate: false). |
| sink (pnpm-lock.yaml) | `pnpm-lock.yaml:4858` | Express 5.2.1 depends on body-parser 2.3.0, inside the vulnerable range 2.0.0-2.3.0 (fixed in 2.4.0). |

### Evidence

- `pnpm-lock.yaml:1804` — body-parser@2.3.0 is the pinned version. (body-parser@2.3.0:)
- `pnpm-lock.yaml:4858` — Express 5.2.1 resolves that vulnerable version. (body-parser: 2.3.0)
- `artifacts/api-server/src/renova-app.ts:62` — express.raw() for the webhook, also default inflate. (app.use("/api/billing/webhook", express.raw({ type: "application/json", limit: "256kb" })));)
- `artifacts/api-server/src/renova-app.ts:63` — express.json() mounted globally, default inflate (256 kb limit does not mitigate this CVE). (app.use(express.json({ limit: "256kb", strict: true })));)
- `artifacts/api-server/src/renova-app.ts:64` — express.urlencoded() mounted globally, default inflate. (app.use(express.urlencoded({ extended: true, limit: "256kb" })));)
- `artifacts/api-server/src/routes/enquiries.ts:122` — Unauthenticated POST /enquiries passes through the parsers. (router.post("/enquiries", async (request, response, next) => {)

### Conditions

- Request decompression is enabled (default inflate: true).
- body-parser 2.3.0 is the resolved version (vulnerable range 2.0.0-2.3.0; fixed in 2.4.0).
- No authentication is required: the parser runs before every route, including unauthenticated ones.

### Severity reasoning

- **Likelihood (high):** Trivially exploitable by any unauthenticated remote client; the payload shape is published in the vendor advisory.
- **Impact (medium):** A process crash is an availability failure. Blast radius is bounded by the deployment model: on a long-lived host it kills all in-flight requests; on a Vercel serverless function it kills only that invocation (and consumes an invocation). The production process model is not in the repo, so impact is scored conservatively at 3, not higher.

### Reproduction (against a local instance only, never production)

No account, no session and no valid route are needed. A single HTTP POST to any /api path with Content-Type: application/json and Content-Encoding: gzip, whose body is a valid gzip member for '{}' followed by a zero byte and trailing filler, crashes the API process.

Payload: gzip-compressed '{}' + 0x00 + 100 KiB of filler bytes, sent as the request body with Content-Encoding: gzip (the payload shape from the official Express advisory for CVE-2026-111181).

Steps:

1. Build a local instance from this exact commit in an isolated environment (never against production).
2. Send one POST to /api/enquiries (or any /api path) with Content-Type: application/json, Content-Encoding: gzip, and the payload above.
3. Observe the process: the request is answered normally, then the process exits with an uncaught exception once the trailing bytes reach the decoder.
4. Repeat against a second instance after upgrading body-parser to >=2.4.0 (or setting inflate: false): the process stays alive and the request is rejected or parsed normally.

Observed result: **NOT reproduced by local execution in this run: no OS-enforced sandbox was available, so no target code was executed. The result is established by the official Express advisory (fetched 28 Nov 2026, expressjs.com CVE-2026-111181 page), which documents the single-request crash for a standard Express 5 application with body-parser 2.3.0, combined with the exact version match (2.3.0) and the global default-inflate mounting verified in source. Confidence is medium for this reason.**

### Remediation

Upgrade the vulnerable dependency; do not rely on request-shape checks.

In `package.json`:

```
"pnpm": {
  "overrides": {
    "body-parser": "^2.4.0"
  }
}
// then re-run pnpm install --frozen-lockfile to re-pin the lockfile
```

In `artifacts/api-server/src/renova-app.ts`:

```
app.use(express.json({ limit: "256kb", strict: true, inflate: false }));
app.use(express.urlencoded({ extended: true, limit: "256kb", inflate: false }));
// Only use inflate: false if compressed request bodies are not needed; otherwise upgrade body-parser to >=2.4.0.
```

---

## Feasibility document hard cap is raceable (TOCTOU): concurrent uploads exceed the 20-document cap

- **Severity:** medium · **Confidence:** high · **Fingerprint:** `feasibility-document-cap-race-toctou`

### Root cause

Count-check and insert are not in the same transaction and are separated by a slow network call (the Blob upload); no row lock or advisory lock serializes uploads per request.

### Intended behaviour

The 20-document cap is enforced atomically: no more than 20 AVAILABLE documents can exist on a feasibility request, regardless of concurrent uploads.

### Trace

| Step | Location | What happens |
|---|---|---|
| entrypoint (POST /feasibility/:id/documents handler) | `artifacts/api-server/src/routes/feasibility.ts:578` | Handler calls rateLimitFeasibilityDocument() before the Blob upload. |
| propagation (rateLimitFeasibilityDocument) | `artifacts/api-server/src/routes/feasibility.ts:171` | Plain SELECT count() on a non-transactional getDb() handle; no db.transaction, no FOR UPDATE, no advisory lock. |
| propagation (POST /feasibility/:id/documents handler) | `artifacts/api-server/src/routes/feasibility.ts:581` | Vercel Blob put() happens after the count check, widening the race window to the whole upload. |
| sink (POST /feasibility/:id/documents handler) | `artifacts/api-server/src/routes/feasibility.ts:587` | INSERT into feasibilityDocuments happens after the put(), outside any transaction. |

### Evidence

- `artifacts/api-server/src/routes/feasibility.ts:161` — rateLimitFeasibilityDocument() defined; the count check is a plain select on a non-transactional handle. (async function rateLimitFeasibilityDocument()
- `artifacts/api-server/src/routes/feasibility.ts:171` — Plain count query with no transaction or lock. (const existing = await database.select({ value: count() }).from(feasibilityDocuments))
- `artifacts/api-server/src/routes/feasibility.ts:578` — Handler calls the limiter before the upload. (await rateLimitFeasibilityDocument(getDb(), record.id);)
- `artifacts/api-server/src/routes/feasibility.ts:581` — Blob put() runs after the count check. (await put(storageKey, request.body, ...))
- `artifacts/api-server/src/routes/feasibility.ts:587` — Document-row INSERT runs after the put(), outside any transaction. (await getDb().insert(feasibilityDocuments))
- `artifacts/api-server/src/lib/auth-rate-limit.ts:76` — FEASIBILITY_DOCUMENT bucket is 20/day per request - it bounds admissions, not the final count. (FEASIBILITY_DOCUMENT: { limit: 20, windowMs: 24h })

### Conditions

- Requires an authenticated SOCIETY user (registration is closed, so the principal is a society account).
- The request's AVAILABLE document count is below 20 when the burst starts.
- Uploads must overlap the race window, which spans the whole Blob put() (a multi-MB network upload), so 20 parallel uploads trivially overlap.
- Vercel Blob upload latency widens the window; the overshoot is bounded to about one burst per request.

### Severity reasoning

- **Likelihood (medium):** Any authenticated SOCIETY user can do this deliberately with plain parallel requests (no special tooling); registration is closed, so the principal is a society account, legitimate or compromised.
- **Impact (medium):** Defeats L's explicit hard cap and buys about 190 MB of private Blob storage per request, but it is bounded to about one burst per request and requires a society account.

### Reproduction (against a local instance only, never production)

Sign in as a society user with a feasibility request at count below 20; send 20 parallel POST /feasibility/:id/documents uploads.

Payload: 20 parallel document uploads (up to 10 MB each) to POST /feasibility/:id/documents

Steps:

1. Against a local instance with a seeded society user and a feasibility request, send 20 concurrent document uploads.
2. Observe the final document count: it exceeds 20 (up to the starting count + 20).
3. After the fix, repeat: the count never exceeds 20.

Observed result: **NOT executed against a running instance in this run (no OS-enforced sandbox). Established from source: the count check is a plain SELECT on a non-transactional connection before the Blob put(), and the INSERT runs after the put() with no lock or transaction - so concurrent uploads all pass the check. Confidence is high on the mechanism; the live overshoot was not observed.**

### Remediation

Enforce the cap atomically: serialize uploads per request so the count check and the insert cannot interleave. Do not rely on the rate bucket - it bounds admissions, not the final count.

In `artifacts/api-server/src/routes/feasibility.ts`:

```
// Lock the feasibility-request row FOR UPDATE inside a transaction that then re-counts and inserts (serialises uploads per request). The Blob put() must stay outside the transaction, so: lock row -> count -> reserve a slot row / insert a placeholder row -> put() -> finalise, or delete the placeholder on failure.
// Equivalent smaller change: pg_advisory_xact_lock(requestId) around check + insert.
// Or add a DB-level guard: a trigger or a pre-allocated slot table with a 20-row-per-request limit enforced by a unique slot number 0-19.
```

---

## Registration test bypass has no production guard: if RENOVA_REGISTRATION_TEST_TOKEN is set in production, closed registration is fully bypassed

- **Severity:** medium · **Confidence:** high · **Fingerprint:** `registration-test-bypass-no-production-guard`

### Root cause

The bypass is gated only on secret equality, with no environment check, although the staging runner (tests/run-staging.mjs) already refuses production - the production code path does not.

### Intended behaviour

The registration test bypass refuses outright in production (NODE_ENV/VERCEL_ENV === "production"); it is staging-only, expiring, and never persisted in production env.

### Trace

| Step | Location | What happens |
|---|---|---|
| entrypoint (POST /auth/register handler) | `artifacts/api-server/src/routes/auth.ts:302` | Register gate opens registration if hasRegistrationTestAccess returns true, even when public registration is closed. |
| propagation (hasRegistrationTestAccess) | `artifacts/api-server/src/routes/auth.ts:113` | Compares header x-renova-registration-test to RENOVA_REGISTRATION_TEST_TOKEN (timing-safe); no NODE_ENV/VERCEL_ENV refusal, no expiry, no per-use/IP limit. |
| sink (hasRegistrationTestAccess) | `artifacts/api-server/src/routes/auth.ts:116` | The env var is the only control; grep finds it only here in the auth/registration path, and NODE_ENV checks elsewhere are only for cookie-secure/email-branding. |

### Evidence

- `artifacts/api-server/src/routes/auth.ts:113` — hasRegistrationTestAccess: timing-safe compare of the header to RENOVA_REGISTRATION_TEST_TOKEN, with no environment check. (function hasRegistrationTestAccess(...))
- `artifacts/api-server/src/routes/auth.ts:302` — Register gate opens if the test header matches, even when public registration is closed. (const controlledTest = hasRegistrationTestAccess(request);)
- `artifacts/api-server/src/routes/auth.ts:116` — The env var is the only control; it appears only here in the auth/registration path. (const expected = process.env.RENOVA_REGISTRATION_TEST_TOKEN;)
- `AGENTS.md:41` — Repo rule violated: staging-only fixture code must refuse production/external database configuration.

### Conditions

- RENOVA_REGISTRATION_TEST_TOKEN is set in a production deployment (not verifiable from source; env values are not in the repo).
- Unauthenticated: the header + token value are all that is needed.

### Severity reasoning

- **Likelihood (low):** Exploitation requires the token to be set in production or leaked - env values are not in the repo, so neither is confirmed.
- **Impact (high):** Closed registration is fully bypassed for any participant role (SOCIETY/DEVELOPER/PMC/PROFESSIONAL).

### Reproduction (against a local instance only, never production)

Unauthenticated; present header x-renova-registration-test with the token value (if it is set/leaked in production).

Payload: POST /auth/register with header x-renova-registration-test: <token>

Steps:

1. Against a local instance with RENOVA_REGISTRATION_TEST_TOKEN set, POST /auth/register with the header.
2. Observe registration succeeds despite public registration being closed.
3. After the fix, repeat with NODE_ENV=production: the header is refused (503).

Observed result: **NOT executed against a running instance in this run (no OS-enforced sandbox). Established from source: the bypass has no production guard in code and the header name is public in the repo; whether the var is set in production is not verifiable from source. Confidence is high on the code defect; the production exposure is conditional and unconfirmed.**

### Remediation

Refuse the bypass outright in production; add expiry; strip the header path from production builds.

In `artifacts/api-server/src/routes/auth.ts`:

```
// In hasRegistrationTestAccess, return false when NODE_ENV === "production" or VERCEL_ENV === "production".
// Add a startup warning if the var is set in production; rotate the token per staging run and never persist it in Vercel production env.
```

---

## Confirmed lows (condensed)

Each of these is fully specified in `findings.json`. The fix is given in one line; the trace and evidence are in the record.

### Per-account rate limits let anyone lock out a victim account and invalidate their OTP / reset link

- **Severity:** low · **Confidence:** high · **Fingerprint:** `auth-rate-limit-per-account-lockout`
- **What it is:** Every auth limiter counts ALL attempts, before any credential check, in a per-account bucket keyed by ("account", email). An unauthenticated attacker who knows only a victim's email can send 10 bad logins and the victim gets 429 for 15 minutes - repeatable indefinitely (about 10 requests per 15-minute window sustains it). The same pattern hits OTP verification (10/10 min) and resend/forgot (3/hr, 5/hr). Worse, resend/forgot REPLACE the victim's live secret: replaceVerificationOtp deletes unused OTPs and issues a fresh one, and replaceAuthToken does the same for password-reset tokens. So an attacker can rotate the victim's OTP every 60 s (cooldown) and their reset link every 60 s, so the code/link in the victim's inbox is stale on arrival, while also exhausting the victim's 3/hr resend quota. No CAPTCHA or progressive delay exists, and the per-IP bucket is 10x the policy limit, so it does not bind an attacker to one victim. Impact is availability only: the new OTP/link is emailed to the victim, the attacker never receives it, so there is NO account takeover.
- **Fix:** Count only failed credential/OTP attempts toward the per-account bucket; on resend, re-send the existing live token instead of rotating it (rotate only after expiry); add CAPTCHA after repeated failures.

### auth_rate_limits is never pruned: L's standard tier mints rows forever and one global row serializes all limiter upserts

- **Severity:** low · **Confidence:** high · **Fingerprint:** `auth-rate-limits-never-pruned`
- **What it is:** Every rate-limit bucket is a row keyed by (action, subjectHash, windowStartedAt) and nothing anywhere in the repo deletes expired rows: a repo-wide grep finds no production DELETE/prune of auth_rate_limits, no cleanup job, cron, scheduler, setInterval, pg_cron, or vercel.json cron. The table has only a window_started_at index, which would support pruning, not a TTL. L's standard tier writes TWO upserts per /api request (per-IP per-minute row + one global per-minute row), so the table grows by roughly one row per active IP per minute plus one row per minute forever - 1,440 rows/day from the global bucket alone (about 525k/year) - plus one row per distinct attacker-controlled subject per window, since buckets are keyed by attacker-chosen values (reset-token guesses, arbitrary emails, random privacy references). Separately, the STANDARD_REQUEST_GLOBAL bucket is a SINGLE row that every request's limiter upserts, so all concurrent requests serialize on that row's lock - a self-inflicted latency amplifier under flood (the flood itself is capped at 1000/min, so this degrades rather than kills). Minting is capped (100/min per IP, 1000/min global), so this is slow-burn bloat, not an acute outage.
- **Fix:** Add a scheduled prune (daily DELETE of expired buckets) and document it as a deployment dependency. Do not shard the global bucket as the primary fix (it changes limit semantics); pruning alone closes the growth.

### Consent withdrawal has no API: the ledger supports WITHDRAWN but nothing can write it

- **Severity:** low · **Confidence:** high · **Fingerprint:** `consent-withdrawal-no-endpoint`
- **What it is:** The consent ledger type is 'GIVEN' | 'WITHDRAWN' and the Phase B design document states consent is 'withdrawable' by design, but no route writes a WITHDRAWN event and no endpoint lets a user withdraw consent. A grep for WITHDRAWN across the API finds only the type definition and opportunity-interest withdrawal (a different concept). The only way a user can withdraw consent today is a manual privacy request handled by an admin, which is slower and not self-serve. Re-verified in Run 2 on main 45f62ab (K, H, L merged). A grep for "withdraw" in the privacy routes still returns nothing; the only consent-event writer is consentEventForEnquiry (action GIVEN).
- **Fix:** Add a withdrawal endpoint that records a WITHDRAWN event.

### Feasibility creation has a rate but no cap: a society account can accumulate unlimited requests (5/day forever)

- **Severity:** low · **Confidence:** high · **Fingerprint:** `feasibility-create-rate-no-cap`
- **What it is:** L added a 5/day-per-organization quota for creating feasibility requests, but unlike the document half of F6 there is no count/lifetime cap and no limit on open requests per society: a grep over feasibility.ts, feasibility-policy.ts, and the schema finds no max-open check. A compromised or malicious society account can create 5 requests a day indefinitely (about 150/month), each creating a request + property-data + history row and admin-triage work. The code itself applies the 'a rate is not a cap' reasoning to documents but not to creates.
- **Fix:** Add a max-open check inside the creation transaction, serialized so the check itself is not raceable (cf. C1).

### POST /privacy/requests reveals whether an email has an open privacy request of a given type

- **Severity:** low · **Confidence:** high · **Fingerprint:** `privacy-request-existence-oracle`
- **What it is:** Anyone (unauthenticated) can submit a privacy request for any email address. If that email already has an open non-pending request of the same type, the response returns the existing request's status (SUBMITTED / IN_REVIEW / MORE_INFORMATION_REQUIRED) and its reference; if there is no open request, the response is IDENTITY_PENDING / 'Check your email'. That lets an attacker probe whether a specific person has filed an ACCESS, CORRECTION, or DELETION request - i.e. whether they are exercising DPDP rights - and learn the request's reference. The reference alone grants nothing further (status lookup needs the 256-bit status token; verification needs the emailed token), and probing is rate-limited (5/hr per email, 50/hr per IP), so this is metadata disclosure, not account takeover. Secondary effect: re-submitting against an IDENTITY_PENDING request rotates the victim's verification token and re-sends them a verification email (token invalidation + inbox noise for the victim, though not observable by the attacker).
- **Fix:** Return a neutral response to unauthenticated callers whenever a duplicate exists; reveal the real status only to the authenticated owner or via the status-token endpoint.

### Privacy status token is a 90-day bearer with no per-token attempt cap, and a single admin can bypass email-ownership proof

- **Severity:** low · **Confidence:** high · **Fingerprint:** `privacy-status-token-long-lived-no-attempt-cap`
- **What it is:** Two parts. (a) The status token is a 32-byte random bearer (256-bit, so brute force is infeasible - this is NOT a brute-force claim) that lives 90 days, is never rotated, and has no failed-attempt counter. The status endpoint GET /privacy/requests/:reference/status has no privacy-specific rate limit (no rateLimitPrivacyRequest call, unlike submit and verify) - but it is NOT un-rate-limited: the Prompt L standard tier (100/min per IP, 1000/min global) applies to all non-health routes. The real exposure is a leaked token (URL in browser history, logs, referer, or a shared screenshot of the verification email link) granting read access to that request's status/history (including email + details) for three months. (b) Separately, the admin out-of-band verify lets a single ADMIN mark any IDENTITY_PENDING request verified on a free-text note (>=2 chars) and returns the new status token - so one compromised admin account can bypass email-ownership proof for an ACCESS/CORRECTION/DELETION request with no dual control or evidence requirement (an audit event is recorded).
- **Fix:** Shorten the status-token TTL and rotate it; add a per-token attempt cap and a privacy-specific rate limit; move the token out of the URL; require dual control for out-of-band verification.

### GET /billing/products returns full product rows, including the internal approvalReference, to any SOCIETY user

- **Severity:** low · **Confidence:** high · **Fingerprint:** `sandbox-products-approval-reference-disclosure`
- **What it is:** GET /billing/products lets any authenticated SOCIETY user list sandbox products. The handler calls .select() with no column list, so every column is returned, including approvalReference, which the schema marks notNull and which is an internal approval identifier (it is the sandbox analogue of a payment-approval reference). No secret is leaked (it is a reference, not a credential), but internal operational data is disclosed to every society user by default. Re-verified in Run 2 on main 45f62ab (K, H, L merged). The .select() is still unscoped and approvalReference is still a notNull column.
- **Fix:** Return only the fields the client needs.

### No session rotation or cap on login: a stolen session survives the victim signing in again

- **Severity:** low · **Confidence:** high · **Fingerprint:** `session-no-rotation-on-login`
- **What it is:** Login mints a fresh 32-byte session and leaves every prior session for that user valid for its full 14 days, with no idle timeout, no concurrent-session limit, and no "log out everywhere" endpoint. Password change/reset and email verification do bump credentialVersion and delete all sessions, so the gap is specifically session theft WITHOUT a password change: the victim re-logging in does not kill the attacker's session, and there is no way for the user to list or revoke sessions. There is NO logged-in change-password endpoint, so the only remedy is the forgot-password flow. The session cookie is httpOnly + SameSite=lax, so theft requires XSS, a shared device, or a log leak (no XSS was found).
- **Fix:** Rotate on login (revoke prior sessions or cap at N most recent with oldest evicted) and add a 'log out everywhere' action plus a logged-in change-password endpoint.

### Unbounded list endpoints (no limit/pagination): any authenticated user can enumerate the whole directory in one request

- **Severity:** low · **Confidence:** high · **Fingerprint:** `unbounded-list-endpoints-no-pagination`
- **What it is:** Several list endpoints return EVERY matching row with no LIMIT, offset/cursor, or max - unlike admin enquiries/privacy (limit(250)) and email-jobs (limit(100)). GET /opportunities (DEVELOPER/PMC), GET /societies/me/opportunities, the interests lists, GET /feasibility/me, GET /admin/feasibility, and GET /billing/orders all lack a cap. Any authenticated DEVELOPER/PMC can enumerate the entire published-opportunity directory in one request today, and as the tables grow a single request returns an unbounded JSON payload (DB + bandwidth + client-parse cost), amplifying the standard tier's 100/min/IP budget (which bounds request rate, not response size). The data itself is intended to be discoverable by those roles, so the harm is payload growth/DoS as tables grow, not unauthorized access.
- **Fix:** Add a server-side cap (limit(100)) plus cursor/offset pagination to every list endpoint, matching the existing 250-row admin pattern.

---

## Fixed since Run 1

Five findings that were confirmed in Run 1 (main `aeb7aa8`) are FIXED on main `45f62ab`. They are recorded as rejected in `findings.json` with the fix cited, and are listed here so the change is visible without reading the JSON.

### F2 — unauthenticated legacy demo API

- **Fingerprint:** `demo-api-no-auth` · **Status in Run 2:** rejected (fixed)
- Prompt H deleted the legacy demo router (`artifacts/api-server/src/routes/renova.ts`) and its mount; the route table now carries a comment recording the deletion. Live check: GET /api/dashboard with no login returns 404 `{"error":"Not found","path":"/api/dashboard"}` — no demo data (verified 29 Nov 2026 ~02:19 and ~03:23 IST).

### F3 — no security headers

- **Fingerprint:** `missing-security-headers` · **Status in Run 2:** rejected (fixed)
- Prompt H added a global API header middleware (HSTS max-age=31536000; includeSubDomains, nosniff, X-Frame-Options DENY, Referrer-Policy, CSP `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'none'; style-src 'none'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; worker-src 'none'; manifest-src 'none'`, COOP) and a matching `vercel.json` header block for the frontend.

### F5 — enquiry rate limit defeated by IP+email rotation

- **Fingerprint:** `enquiry-rate-limit-ip-rotation` · **Status in Run 2:** rejected (fixed)
- Prompt H added a global enquiry limit (`ENQUIRY_SUBMIT_GLOBAL`, 100/hr) enforced after Zod validation and before the transaction, alongside the per-IP fingerprint limit (20/hr).

### F6 — no quota on feasibility requests/uploads

- **Fingerprint:** `feasibility-no-upload-quota` · **Status in Run 2:** rejected (fixed)
- Prompt L added `FEASIBILITY_CREATE` (5/day per society, per-IP 50/day) and `FEASIBILITY_DOCUMENT` (20/24h per request) plus a hard count cap of 20 AVAILABLE documents per request. The remaining gap is the race between the count check and the Blob put — now its own finding, C1.

### F8 — `.gitignore` does not ignore `.env`

- **Fingerprint:** `gitignore-missing-dotenv` · **Status in Run 2:** rejected (fixed)
- Prompt H added `.env` and `.env.*` to `.gitignore`. The git history was already clean; the fix is preventive.

---

## Rejected records

The 25 rejected records are the 20 carried Run 1 rejected candidates (re-verified on `45f62ab`, with the fix cited where H or L closed the underlying nit) plus the 5 fixed Run 1 findings above. Each is fully specified in `findings.json` with `claimed_root_cause`, trace, evidence and `reason`.

| Fingerprint | Reason (one line) |
|---|---|
| `enquiry-rate-limit-ip-rotation` | Prompt H added the global 100/hr limit alongside the per-IP 20/hr limit, enforced before any enquiry/consent/email-job is created. |
| `feasibility-no-upload-quota` | Prompt L added both quotas: FEASIBILITY_CREATE (5/day per society) and FEASIBILITY_DOCUMENT (20/day per request) plus a hard count cap of 20 AVAILABLE documents per request. |
| `gitignore-missing-dotenv` | Prompt H added. |
| `h-admin-routes-no-auth` | Every /admin/* route carries requireAuth() + requireRole('ADMIN'); the assignee check additionally requires the target to be an active ADMIN; there is no users-delete route. |
| `h-ai-endpoint-abuse` | There is no AI surface in this codebase (no model calls, no completion endpoints), so the attack class does not apply. |
| `h-direct-db-access-browser` | The browser has no database access at all; all data flows through the server, which enforces authentication and org scoping. |
| `h-fake-payment-callback` | A forged callback fails the HMAC, and a forged provider order fails the re-fetch/amount check; replays are deduplicated. |
| `h-idor-cross-org` | Ownership is re-derived from the session on every route (org-scoped SQL joins, 404 on mismatch, no existence oracle). |
| `h-live-payment-price-edit` | Live payments are refused by configuration (production env or a non-test key throws 503), the amount is read from the database, and the provider order is re-fetched and amount-checked. |
| `h-live-secrets-in-git` | The sweep found zero live secrets in history; the two suspicious-looking hits are 30-character TEST-ONLY placeholders. |
| `h-mass-assignment-promotion` | No mass assignment exists: every write lists explicit fields from a Zod-parsed object, and the role is derived server-side. |
| `h-negative-quantity` | Negative or zero values are rejected by Zod at the boundary on every numeric input checked. |
| `h-opportunities-ilike-wildcard` | A % query returns at most the same PUBLISHED set the unfiltered list already returns, so no additional data is disclosed. |
| `h-otp-brute-force` | Five attempts per token plus a 10-minute expiry plus per-account rate limits make guessing a 6-digit code infeasible (at most a handful of guesses per token lifetime). |
| `h-passwords-plaintext` | Passwords are stored as salt:derived scrypt hashes and compared with timingSafeEqual. |
| `h-privacy-status-no-rate-limit` | A 256-bit token cannot be guessed in practice; the endpoint leaks nothing on a wrong guess. |
| `h-race-condition-check-then-act` | All the named check-then-act paths are guarded by a lock, a conditional update or a unique constraint. |
| `h-registration-creates-admin` | No role field is read from the client at signup; the role is derived server-side from a fixed participant list that excludes ADMIN, and a test pins that. |
| `h-reset-password-no-rate-limit` | Guessing a 256-bit single-use token is infeasible with or without a rate limit; the missing rate limit is at most a minor abuse-control gap (an attacker can trigger reset emails), not a brute-force vulnerability. |
| `h-scrypt-params-unpinned` | Node's scryptSync defaults (N=16384, r=8, p=1) are the standard recommended values, and an 8-character floor meets the NIST minimum. |
| `h-sql-injection-unvalidated-input` | Every database route Zod-parses its input first and Drizzle parameterises the queries; the only raw sql() calls are advisory locks, counters and enum lists with bound values. |
| `h-stored-xss-user-content` | React escapes every interpolation and email HTML escapes user values; the single dangerouslySetInnerHTML uses developer-supplied config, not user data. |
| `h-upload-validation` | Type allowlist plus magic-byte verification plus private storage plus attachment disposition means an uploaded file cannot be served as executable content. |
| `legacy-demo-api-unauthenticated` | Prompt H deleted routes/renova. |
| `missing-security-headers` | Prompt H added the five security headers on both sides: the API middleware (renova-app. |
