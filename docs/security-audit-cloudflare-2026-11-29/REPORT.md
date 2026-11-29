# Security audit report — Prompt J, Run 2 (main `45f62ab`)

Cloudflare security-audit skill, standard profile, run against main `45f62ab` — the first main that contains **K (DPDP), H (safety fixes) and L (pre-deploy security) all merged**. Run 1 (28 Nov 2026, main `aeb7aa8`, draft PR #67) is the prior run; every Run 1 finding is re-verified here, and the K/H/L surfaces are hunted fresh.

**Verdict: the site is materially safer than Run 1, and the remaining work is now specific, not open-ended.** Five of Run 1's eight confirmed findings are fixed (F2 demo API, F3 headers, F5 enquiry rate limit, F6 feasibility quotas, F8 `.gitignore`). Three remain (F1 body-parser, F4 billing leak, F7 consent withdrawal). The fresh hunt found **nine new confirmed findings** — two medium (a race that defeats L's new document cap, and a registration test bypass with no production guard) and seven low — plus nine hardening notes. **Nothing found gives an attacker another user's data or a live payment.** The single most urgent item is still F1: one unauthenticated request can crash the API process, and the fix is one dependency upgrade (or one line, `inflate: false`).

## Read this first — honest corrections and limits

1. **Run 1's F2 is fixed, and it is fixed live.** The demo API is deleted and GET /api/dashboard with no login returns 404 on the live site (verified 29 Nov 2026 ~02:19 and ~03:23 IST). The F2 demo society data no longer leaks.
2. **Two Run 1 needs-validation items are narrower now.** N2: the production database baseline is verified (the production migration ran and was verified on 28 Nov 2026 — 9 journal rows, 31 tables, 61 columns across the 6 key tables). What remains open is only Neon backup / point-in-time recovery and whether a restore has ever been rehearsed. N3: a first-admin provisioning path now exists (Prompt H's CLI). What remains open is the owner decision (who is the first admin) and whether the CLI has been run in production.
3. **One path correction from the verifier.** The first-admin CLI is at `lib/db/scripts/provision-first-admin.mjs`, not under `artifacts/api-server/src/lib/db/scripts/` (that path does not exist). The run-metadata records this.
4. **One claim correction from the verifier.** The privacy status endpoint is **not** un-rate-limited: Prompt L's standard tier (100/min per IP, 1000/min global) applies to it. The B7 finding is about the 90-day token and the missing per-token attempt cap, not about the absence of any rate limit.
5. **No target code was executed in this run.** This environment has no OS-enforced sandbox, so no finding rests on a local reproduction. Exploitability claims rest on exact version matches, vendor advisories, and code that is directly visible in source. Every record states this in `execution.observed_result`. F1's crash, in particular, rests on the official Express advisory plus the exact version match — not on a crash observed here. Confidence is medium for that reason.
6. **This run had genuine hunter/verifier separation.** Unlike Run 1's single-agent approximation, Run 2 used separate subagents: hunter-a (K/H/L new surfaces), hunter-b (fresh-eyes re-hunt of the unchanged core), verifier-1 (hunter-b's 13 candidates + the 11 Run 1 re-verification claims), verifier-2 (hunter-a's 5 candidates). The agent checking a finding was never the agent that found it.
7. **Skill install deviation.** The documented install command (`npx --yes skills add …`) hung for ~6 minutes in this worktree (unlike Run 1, where `--yes` finished in ~4 s). The skill was instead copied from the main clone and verified byte-identical (same source, same commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`). Recorded in `run-metadata.json`.
8. **Nothing in this PR changes code, production, the database or any deployment.** It is audit output only, on branch `codex/prompt-j-run2`, as a [DO NOT MERGE] draft PR.

## Run profile

| Item | Value |
|---|---|
| Run | prompt-j-run-2 |
| Source | main `45f62ab56df9d6c4e5452a89565886807b16fcf2` (K + H + L merged) |
| Prior run | Run 1, main `aeb7aa8`, draft PR #67 (35 findings) |
| Branch | `codex/prompt-j-run2` (worktree `~/workspace/nirmaq-stage0-j2`) |
| Profile | standard |
| Skill | cloudflare/security-audit-skill, commit `c1c8a8c1471069fb0e188eeaff69b8e8db6564a8`, MIT |
| Hunters | hunter-a (K/H/L surfaces, 20 units), hunter-b (fresh-eyes core, 22 units) |
| Verifiers | verifier-1 (hunter-b + Run 1 claims), verifier-2 (hunter-a) |
| Coverage | 43 units: 37 candidate, 5 covered, 1 out_of_scope |
| Findings | **44**: 12 confirmed (3 medium, 9 low), 7 needs_validation, 25 rejected |
| Validators | `validate-findings.cjs` PASS (44 findings); `validate-coverage-ledger.cjs` PASS (43 units) |
| Phase 5 | Every trace/evidence path+line checked against the checkout; 10 line/scope corrections applied, both validators re-run (PASS) |

## Security posture — what the numbers mean

- **Confirmed: 12.** Three medium, nine low. No high, no critical.
- **Needs validation: 7.** The same seven fingerprints as Run 1; N2 and N3 are narrower (see above). None is resolvable from the repo.
- **Rejected: 25.** The 20 carried Run 1 rejected candidates (re-verified on `45f62ab`) plus the 5 fixed Run 1 findings, recorded as rejected with the fix cited.
- **The merged K/H/L work held up.** The fresh hunt on the K/H/L surfaces found real issues (C1–C5, B1/B2/B4/B7/B8), but none of them is a regression in the sense of breaking something that worked before — they are gaps in the new controls themselves (a race in the new cap, a missing prune in the new limiter, a missing guard on a test bypass) and in the unchanged core (per-account lockout, session rotation, unbounded lists). The H fixes that were meant to close Run 1 findings did close them: the demo API is gone, headers are set, the global enquiry limit exists, the document cap exists (with the C1 race), and `.env` is ignored.
- **No user-data or payment exposure.** As in Run 1, nothing found gives an attacker another user's data or a live payment. Payments are sandbox-only; the billing leak (F4) is an internal reference, not a credential.

## 1. Confirmed findings

| ID | Finding | Severity | Status vs Run 1 |
|---|---|---|---|
| F1 | body-parser 2.3.0, CVE-2026-111181: one unauthenticated request crashes the API process | **medium** | **Remains** (Run 1) |
| C1 | Feasibility document hard cap is raceable (TOCTOU): concurrent uploads exceed the 20-document cap | **medium** | **New** (L surface) |
| B2 | Registration test bypass has no production guard: if `RENOVA_REGISTRATION_TEST_TOKEN` is set in production, closed registration is fully bypassed | **medium** (conditional) | **New** (core) |
| F4 | `GET /billing/products` returns full product rows, including the internal `approvalReference`, to any SOCIETY user | low | **Remains** (Run 1) |
| F7 | Consent withdrawal has no API: the ledger supports WITHDRAWN but nothing can write it | low | **Remains** (Run 1) |
| B1 | Per-account rate limits let anyone lock out a victim account and invalidate their OTP / reset link | low | **New** (core) |
| B4 | No session rotation or cap on login: a stolen session survives the victim signing in again | low | **New** (core) |
| B7 | Privacy status token is a 90-day bearer token, no per-token attempt cap, and a single admin can bypass email-ownership proof | low | **New** (K surface) |
| B8 | Unbounded list endpoints (no limit/pagination): any authenticated user can enumerate the whole directory in one request | low | **New** (core) |
| C2 | `POST /privacy/requests` reveals whether an email has an open privacy request of a given type | low | **New** (K surface) |
| C3 | `auth_rate_limits` is never pruned: L's standard tier mints rows forever and one global row serializes all limiter upserts | low | **New** (L surface) |
| C4 | Feasibility creation has a rate but no cap: a society account can accumulate unlimited requests (5/day forever) | low | **New** (L surface) |

### F1 — body-parser 2.3.0, CVE-2026-111181 (medium, remains)

`body-parser` 2.3.0 is still the pinned version (`pnpm-lock.yaml:1804`; Express 5.2.1 resolves it at `:4858`). The app still mounts the parsers globally with default `inflate: true` (`renova-app.ts:62-64`). One unauthenticated POST with `Content-Encoding: gzip` and a valid gzip member for `{}` followed by a zero byte and trailing filler crashes the API process (official Express advisory, 22 Oct 2026; CVSS 7.5). The 256 kb body limit does not mitigate it — the advisory's proof-of-concept body is about 100 kb. **Fix:** upgrade body-parser to ≥ 2.4.0 **or** set `inflate: false` — not both blindly (Prompt L deliberately left it pinned pending the F1/F4/F7 addendum decision). Blast radius depends on the API process model, which is unknown (N1): on a long-lived host it kills all in-flight requests; on a Vercel serverless function it kills only that invocation.

### C1 — feasibility document hard cap is raceable (medium, new)

Prompt L's hard cap of 20 AVAILABLE documents per feasibility request is enforced by a plain `SELECT count()` on a non-transactional connection (`feasibility.ts:171-185`), checked **before** the Vercel Blob `put()` (`:581`), with the row inserted **after** the put (`:585+`). Two concurrent uploads both read a count below the cap, both upload, both insert. The race window is the whole upload, so a deliberate burst can exceed the cap by roughly 19 documents (~190 MB of private Blob storage) per request. The `FEASIBILITY_DOCUMENT` rate bucket (20/24h) is atomic but bounds admissions, not the final count. **Fix:** move the count check and the insert into one transaction with a row lock (or a conditional insert), or enforce the cap at the Blob put with a pre-allocated slot.

### B2 — registration test bypass has no production guard (medium, conditional, new)

`hasRegistrationTestAccess` (`auth.ts:113`) opens registration whenever the header `x-renova-registration-test` matches `RENOVA_REGISTRATION_TEST_TOKEN` — with **no** `NODE_ENV` / `VERCEL_ENV` / production guard anywhere in the path. This violates the repo's own rule (AGENTS.md: staging-fixture code must refuse production configuration). **The exposure is conditional:** if the variable is unset in production, the bypass is inert and the residual risk is informational. If it is set (or ever leaks), closed registration is fully bypassed for any participant role. **Fix:** add an explicit production refusal (return false when `VERCEL_ENV === "production"` or `NODE_ENV === "production"`), and confirm the variable is unset in the production Vercel project. This is the one finding whose severity turns on a single owner-side check.

### The nine lows (condensed; full records in `findings.json`)

- **F4 (remains):** `GET /billing/products` uses an unscoped `.select()` (`sandbox-billing.ts:74`), returning every column including the internal `approvalReference` (notNull in the schema) to any SOCIETY user. Fix: select only public fields.
- **F7 (remains):** no consent-withdrawal writer exists anywhere; the ledger supports WITHDRAWN but nothing can write it. This is a design decision (withdrawal appends a WITHDRAWN event only, never deletes anything; erasure stays on K's deletion-request path). Fix: build the withdrawal endpoint + admin handling.
- **B1:** per-account rate limits are enforced **before** any credential check (`auth.ts:144-165`), so anyone who knows a victim's email can lock them out of login (10/15 min), OTP verification (10/10 min) and resend/forgot (3/hr, 5/hr) — and rotate the victim's live OTP/reset token every 60 s, so the code in the victim's inbox is stale on arrival. No takeover is possible (the new token is emailed to the victim), so this is availability, not account compromise. Fix: count only failed attempts toward the per-account bucket; re-send the existing live token instead of rotating it.
- **B4:** `createSession` only INSERTs (`session.ts:72-91`); login never revokes prior sessions, and there is no session list / revoke-all endpoint and no logged-in change-password endpoint. A stolen session stays usable for the full 14 days even after the victim signs in again. Fix: revoke prior sessions on login (or cap sessions per user) and add a revoke-all endpoint.
- **B7:** the privacy status token lives 90 days (`privacy-tokens.ts:16`), is never rotated, and the status endpoint has no per-token attempt cap (the standard tier bounds rate, not attempts). Separately, a single ADMIN with a free-text note can mark any IDENTITY_PENDING request verified (`privacy.ts:930`), bypassing email-ownership proof. Fix: shorten the TTL, add a per-token attempt cap, and require a second admin (or a documented out-of-band step) for the verify action.
- **B8:** six list endpoints return every row with no `.limit()` and no pagination parameters (`GET /opportunities`, the interests lists, `/societies/me/opportunities`, the feasibility lists, `GET /billing/orders`). The data is intended to be discoverable by those roles, so the harm is payload growth / DoS as tables grow. Fix: add a default page size (the admin lists already cap at 250 rows — follow that pattern).
- **C2:** `POST /privacy/requests` returns the existing open request's status + reference when a duplicate (email, type) is submitted (`privacy.ts:348-392`), instead of a neutral response. Anyone can probe whether a named person has an open ACCESS/CORRECTION/DELETION request. A secondary effect: re-submitting against an IDENTITY_PENDING request rotates the victim's verification token and re-sends the email. Fix: return the same neutral response for duplicates as for new requests.
- **C3:** `auth_rate_limits` is never pruned (repo-wide grep finds no prune anywhere). Every request costs two upserts (per-IP + global), and the global bucket is a single constant row, so all limiter upserts serialize on it. Growth is ~1,440 rows/day from the global bucket alone — slow-burn bloat, not an acute DoS. Fix: add a periodic prune (or a TTL) and shard the global bucket.
- **C4:** feasibility creation has a rate (5/day per society) but no max-open or lifetime cap — a society account can accumulate ~150 requests/month forever, each creating a request + property-data + history row plus admin triage work. Fix: cap open requests per society (and auto-close stale DRAFTs).

## 2. Hardening notes (not findings)

These are real in code but do not meet the bar for a confirmed finding (latent, operator-only, or a policy choice for Aditi). They are recorded here, not in `findings.json`.

| # | Note | Why it is not a finding |
|---|---|---|
| B3 | Login skips dummy password verification — a timing oracle (`auth.ts:726`) | Register already reveals existence with a 409, so the oracle adds nothing an attacker cannot already learn. |
| B5 | `readSession` / login pick an arbitrary org when a user has >1 membership (`.limit(1)`, no ORDER BY) | Latent: exactly one `insert(organizationMembers)` exists in the codebase (registration), so no user can have two memberships today. |
| B6 | External HTTP calls inside DB transactions (Resend send + Razorpay verify) | Reliability, not security: duplicate-send is mitigated by the Resend Idempotency-Key + attempt cap / manual review; the checkout provider call is correctly after commit. |
| B9 | Feasibility drafts store PII in localStorage forever — no expiry, no clear after send | Same note as Run 1; on-device only, and the user controls their own device. |
| B10 | Profile `website` / `logoUrl` accept `javascript:` / `data:` URLs (Zod `.url()` only) | Latent: no renderer consumes the values as a URL today. |
| B11 | Feasibility `:id` is never UUID-validated — a malformed id returns 500, not 400/404 | No data is exposed; it is an error-shape nit. |
| B12 | Password policy is length-only (min 8, no common/breached check) | A policy floor for Aditi to set, per Run 1. |
| B13 | Fixed-window rate limiting allows a 2× burst across a window boundary | Doubling a small budget creates no practical exploit; the OTP per-token cap still binds. |
| C5 | First-admin script's "refuses twice" is non-atomic, and it has no production/staging guard | Operator-only tool; no attacker-reachable principal. |

Run 1 hardening notes that still stand: CSRF protection is SameSite=Lax only (no token); `isMapsLink` is a weak substring check; the feasibility dashboard copy still contradicts itself on whether files leave the device; `ContactForm` still posts directly to `/api/enquiries`. Two Run 1 notes are now closed: scrypt parameters are pinned (`session.ts:36-46`), and the opportunities `ilike` `%`/`_` escaping is fixed (`escapeIlike`).

## 3. Positive patterns (held on re-check)

- **Admin gating, registration closure, payments, SQL, XSS, org isolation, OTP mechanics** all still hold on `45f62ab` (spot-checked by both hunters). Registration is closed and fail-closed at three layers; the controlled-test bypass header is the one hole (B2).
- **H's hardening landed cleanly:** security headers on the API and the frontend, CORS allow-list with fail-closed default, the global enquiry limit, the first-admin CLI, the backup runbook, the secret sweep, `.env` in `.gitignore`.
- **L's hardening landed cleanly:** the standard tier (100/min per IP, 1000/min global) bounds every non-health route; the reset-password limit closes the reset-email abuse gap; the dependency refresh pulls qs 6.16.1 + proxy-addr 2.0.8 + undici 6.29.1; the feasibility quotas exist (with the C1 race).
- **K's privacy surface held up:** the privacy-request flow, the deletion-request path (deletes nothing — test-proven), the admin privacy queue gating, the breach templates (templates only, no sending path), and the status-token flow are all sound except for C2 and B7.
- **The 15-attack gist re-run** (the same checklist that fed Prompt H) was re-checked as part of hunter-b's fresh-eyes pass: payments, input validation/injection, auth token/OTP mechanics (other than B1–B4), org isolation/RBAC, frontend XSS/secrets, email, and session cookie/CSRF are all SAFE or N/A on `45f62ab`. The new confirmed findings in those areas are B1, B2, B4, B7 and B8.

## 4. Coverage summary

43 units (37 candidate, 5 covered, 1 out_of_scope). All 12 confirmed and 7 needs-validation fingerprints appear on at least one unit.

| Unit group | Units | What happened |
|---|---|---|
| K/H/L new surfaces (hunter-a) | 20 | Privacy-request page, admin privacy queue, delete-my-account, breach templates, first-admin CLI, standard rate limit, reset-password rate limit, feasibility quotas, plus the Run 1 re-verification it checked. Produced C1–C5. |
| Fresh-eyes core + frontend (hunter-b) | 22 | Auth, sessions, org isolation, payments, billing, opportunities, feasibility, profiles, frontend. Produced B1–B13. |
| Mockup sandbox | 1 | Out of scope (dev-only mockup, no production surface). |
| Covered (no finding) | 5 | Breach-notification templates, reset-password rate-limit surface, FeasibilityDashboard localStorage drafts, GetStarted Phase 1 pages, admin privacy queue. |

Prior-status mapping (how Run 2's units relate to Run 1): 4 confirmed-same-source (F1/F4/F7 units), 6 confirmed-changed-source (F2/F3/F5/F6/F8 units), 3 needs-validation (N2/N3/N5 units — the other N records sit on units that also carry a confirmed finding, which takes priority), 5 covered-same-source, 16 covered-changed-source, 8 new (K/H/L units), 1 out_of_scope. Note: the validator has no `prior_rejected_*` status, so rejected-only units are recorded as `prior_covered_same_source` / `prior_covered_changed_source` (the unit was reviewed in Run 1 and no finding resulted). Recorded in `run-metadata.json`.

## 5. Needs validation (7 — no severity)

| ID | Question | What changed since Run 1 |
|---|---|---|
| N1 | Production Node.js version vs CVE-2026-111497 (Brotli, critical 9.2, CISA KEV) | Unchanged — still blocked by the Vercel 2FA (the api-server dashboard cannot be opened yet). |
| N2 | Neon backup / recovery | **Narrower** — the production baseline is now verified; only backup/PITR + restore rehearsal remain open. |
| N3 | First-admin provisioning | **Narrower** — the CLI exists; only the owner decision (who) + the production run remain open. |
| N4 | Production `CORS_ORIGINS` value | Unchanged — still blocked by the Vercel 2FA. |
| N5 | `trust proxy: 1` + X-Forwarded-For behaviour | Unchanged — depends on the deployment. |
| N6 | API process model | Unchanged — depends on the Vercel dashboard; bounds F1's blast radius. |
| N7 | Whether the Replit autoscale deployment is live | Unchanged. |

Full detail for each is in `NEEDS-VALIDATION.md`; every record is fully specified in `findings.json`.

## 6. Run 1 re-verification — the eight findings, one run later

| Run 1 | Severity | Run 2 status | Evidence of the fix (or the remaining exposure) |
|---|---|---|---|
| F1 body-parser CVE-2026-111181 | medium | **Remains** | Still 2.3.0 (`pnpm-lock.yaml:1804`); parsers still global with default inflate (`renova-app.ts:62-64`). |
| F2 open demo API | medium | **Fixed** | Router deleted; live GET /api/dashboard → 404, no demo data. |
| F3 no security headers | low | **Fixed** | API middleware (`renova-app.ts:72-79`) + `vercel.json` headers (`:3-23`). |
| F4 billing `approvalReference` leak | low | **Remains** | Still unscoped `.select()` (`sandbox-billing.ts:74`); `approvalReference` still notNull in the schema. |
| F5 enquiry rate limit (IP rotation) | low | **Fixed** | Global limit 100/hr (`enquiries.ts:95-112`, called `:126`). |
| F6 no feasibility quota | low | **Fixed** | `FEASIBILITY_CREATE` 5/day + `FEASIBILITY_DOCUMENT` 20/24h + hard 20-doc cap (`feasibility.ts:123-185`). The cap's race is the new finding C1. |
| F7 no consent-withdrawal API | low | **Remains** | Zero "withdraw" hits in `privacy.ts`; ledger supports WITHDRAWN, nothing writes it. |
| F8 `.gitignore` missing `.env` | info | **Fixed** | `.env` + `.env.*` at `.gitignore:7-8`. |

## 7. What is still open / needs Aditi

1. **Fix order (suggested, Aditi decides):** F1 first (one dependency upgrade — the only finding with a published exploit and a trivial fix), then B2 (one production guard + one Vercel check — the only finding that can bypass closed registration), then C1 (the race in L's new cap), then F4 + C2 + B7 (one-line or small fixes), then B1/B4/B8/C3/C4 (rate-limit and session hardening), then F7 (a design decision, not just code).
2. **The follow-up scope is now larger than F1/F4/F7 alone.** The F1/F4/F7 addendum (draft spec, awaiting her decision) covers three of the twelve confirmed findings. The nine new findings need a home too — either folded into the same follow-up or a second prompt. The two mediums are F1 and C1; B2 is medium-conditional on one Vercel check.
3. **Two owner-side checks unblock two findings.** (a) Confirm `RENOVA_REGISTRATION_TEST_TOKEN` is unset in the production Vercel project (B2 drops to informational if it is). (b) The six-item Vercel inspection (api-server project, production commit SHA, `DATABASE_URL` / `DATABASE_URL_UNPOOLED` presence, `DATABASE_URL` row's Updated time / integration-managed status) — still blocked by the Vercel 2FA, and it also answers N1, N4 and N6. This is the same inspection that unblocks the readyz-503 connection fix, which is the standing priority after J.
4. **The seven needs-validation questions (§5)** need owner/operator answers, above all the Vercel Node version (N1), the Neon backup/PITR status (N2), and the first admin (N3 — who, and when the CLI is run in production).
5. **Second run after the fixes.** A third run is expected once the follow-up lands — repeated runs find what a single run misses, and this run's nine new findings are the proof of that.
6. **Nothing in this PR changes code, production, the database or any deployment.** It is audit output only, on branch `codex/prompt-j-run2`, as a [DO NOT MERGE] draft PR. PR #67 (Run 1) stays open as DRAFT [DO NOT MERGE] awaiting her review/merge decision.
