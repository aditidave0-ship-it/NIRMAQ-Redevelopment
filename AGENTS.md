# NIRMAQ project instructions

These standing instructions reflect the owner's decisions. Follow them for all work in this repository until the owner explicitly changes them.

## Current public brand
- The current public product name is NIRMAQ. Use NIRMAQ in new public-facing copy and user-facing UI.
- No NIRMAQ tagline has been approved. The NIRMAQ logo and favicon were supplied and approved by the owner on 23 Nov 2026 (final line mark: old society building → rising curve → new tower, NIRMAQ wordmark; navy on ivory + ivory on navy). Web assets live in artifacts/renova/public/brand/ with public/favicon.png. Do not invent a different logo; use only these approved assets.
- The intended application origin is https://nirmaq.in, but domain attachment, DNS and HTTPS are unverified. Do not configure or claim it is live without explicit approval.
- Preserve historical RENOVA repository paths, environment-variable names, internal identifiers and compatibility references unless a separately approved migration explicitly changes them.

## Continuity and integration
- Continue the existing backend implementation and draft PR #24; the requested recovery baseline is commit 866469d. Inspect current branches and PRs before editing. Preserve completed work and coordinate through GitHub.
- Review overlap with PRs #25, #26 and subsequent backend PRs. Reuse existing authentication, profiles, feasibility, opportunities and enquiries rather than introducing parallel implementations.
- Focus on backend reliability and controlled testing. Homepage direction (approved 27 Nov 2026 — Phase 1, PR #66): the homepage and navigation as built in Phase 1 are the approved direction — locked theme (navy #141D39, ivory, DM Sans + Playfair Display, no plum), approved composite hero artwork, one Get Started journey (/get-started), one society front door (the feasibility check first). Future homepage work builds on Phase 1; do not restart the redesign, substitute a different homepage, or re-open the theme.

## Approved experience
- Preserve the approved homepage and local intro video deployed through PR #25.
- The intro uses artifacts/renova/public/renova-intro.mp4. Do not replace, regenerate, shorten, recolor, crop, blur, cover, erase watermarks from, or otherwise alter its content.
- Preserve full-screen playback, muted autoplay, playsInline, Skip Intro, playback-end navigation and the existing 820 ms exit transition.
- Owner direction (16 Dec 2026): do not show a founder name, Founder's Thought/Message, or founder biography on the public website unless the owner explicitly restores them. Do not name Aditi Dave as Founder/Co-Founder or invent biographies or credentials.
- Owner direction (16 Dec 2026): while the public site is in COMING_SOON mode, a signed-in ADMIN may preview the full website through the existing server session; public visitors and non-admin accounts must continue to see Coming Soon.

## Production and release boundaries
- Keep public registration CLOSED and retain the reviewed release-control mechanism.
- Never bypass email verification or weaken authorization, organization isolation or session invalidation to demonstrate a feature.
- Audit the actual production schema and migration ledger read-only, compare historical migration hashes and rehearse upgrades in an isolated non-production database.
- Do not edit/delete production migration history, reset/drop/recreate production data, or execute production migrations without explicit owner approval for the concrete reviewed plan.
- Builds and deployments must not implicitly execute production migrations.
- Do not purchase/configure a domain, change DNS, accept a paid plan, make billing commitments or change production authentication settings without explicit approval.
- Previously authorized Vercel access may be used within the existing RENOVA setup scope. Credentials remain exclusively in secure server/environment configuration; never expose them in chat, screenshots, logs, source, commits or PR descriptions.

## Backend work and testing
- Complete email OTP through the existing verification infrastructure: secure generation and hashed storage, expiry, single use, attempt limits, resend limits, concurrency protection and delivery.
- Configure and test email in staging where authorized. Keep brand, sender and application origin configurable. Identify missing sender credentials/approvals precisely.
- Public enquiries follow frontend → Web3Forms → info@nirmaq.in mailbox (owner decision 21 Dec 2026, superseding the earlier API → PostgreSQL enquiry flow), with strict client validation, honeypot/CAPTCHA abuse protection and the delivered email as the record. Never substitute localStorage or fake success for delivery; authenticated feasibility/opportunity workflows still use API → PostgreSQL.
- Exception (owner direction 23 Dec 2026): the society feasibility single-page form supersedes Web3Forms for THIS form only. It submits to the API (`POST /api/society-enquiries`, Idempotency-Key required) and persists in PostgreSQL (enquiries parent + society_enquiry_details, consent/marketing-consent ledger events, audit log, email outbox), with documents uploaded as private Vercel Blob objects through the one-time upload token and read only through the ADMIN download route. Every other public enquiry remains on the Web3Forms flow above.
- Society feasibility/opportunities and Developer/PMC interests must use real authenticated APIs and enforced ownership/role permissions.
- Feasibility is a structured request and professional/Admin assessment workflow. Do not fabricate FSI, TDR, development permissions, heights, costs, returns or regulatory conclusions.
- Checkout, orders, payment webhooks and receipts are authorized in SANDBOX mode only. Do not invent prices, activate live payments or trust a client callback as proof of payment.
- Do not add chat, proposals, unrelated modules or decorative substitute functionality during this stabilization task.
- Use clearly labelled controlled test accounts/data. Test authentication, password recovery, session persistence/invalidation, role boundaries, organization isolation, feasibility, draft/edit/publish and interests.
- The owner explicitly authorized isolated staging fixtures on 12 October 2026. Society, Developer, PMC and Professional fixtures may register through controlled test admission and verify through the real OTP endpoint with privately captured sandbox email. A test-only Admin fixture may process staging enquiries/assessments. Never manually verify production users or ship a production verification bypass.
- Staging-only fixture code must be excluded from production bundles, refuse production/external database configuration, keep secrets private and block real provider delivery. Clearly distinguish local embedded PostgreSQL staging, managed staging, authenticated browser acceptance and production acceptance.
- Test approved intro behavior on desktop/mobile, production and the latest preview. Run relevant frozen-install, builds, typechecks, security and deployment checks.

## Reporting and evidence
- Keep draft work unmerged until critical issues are resolved.
- Separate CODE VERIFIED, BROWSER VERIFIED and PRODUCTION VERIFIED.
- Real email readiness requires actual inbox delivery and successful verification/reset/OTP exercise. Provider acceptance, simulated delivery and frontend builds alone do not prove production readiness.
- Report each backend module as WORKING, BLOCKED or NOT STARTED, with PR/commit, actual test evidence, deployment status, precise remaining blockers and any required owner approval.
- Continue independent authorized work while external credentials or production approvals are pending.
