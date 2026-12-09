# NIRMAQ system design & architecture

Factual map of how NIRMAQ is built today (9 Dec 2026, main `59fef3a`).
This is the "learn system design first" answer for this codebase: what the
parts are, how a request flows, where data lives, and what deliberately does
not exist yet. Update it when the architecture changes; do not let it drift
into aspiration.

## Shape: one monorepo, two deployables, one database

```
Browser
  │  https://nirmaq.in
  ▼
artifacts/renova          React 19 + Vite SPA (Vercel project: renova)
  │  /api/* rewrite
  ▼
artifacts/api-server      Express 5 API (Vercel project: api-server)
  │  Drizzle ORM, parameterized queries only
  ▼
PostgreSQL (Neon)         single source of truth for users, orgs,
                          enquiries, feasibility, privacy, billing
```

- `lib/db` — Drizzle schema (`src/schema/`), migrations (`drizzle/`,
  journal 0000–0008; 0009 owned by open PR #35; 0010 provisional, not
  journalled), operator scripts (first-admin provisioning, preflight).
- `lib/api-zod` — shared Zod contracts; the API validates every input
  server-side. The frontend is never trusted.
- `lib/api-client-react` — typed client hooks for the SPA.
- `artifacts/mockup-sandbox` — design mockups only; not part of the product
  request path.
- Historical `RENOVA_*` env names and `artifacts/renova` paths are preserved
  on purpose (brand is NIRMAQ; internal names are compatibility surface).

## Request flow (enquiry example)

1. SPA form → `POST /api/enquiries` (same-origin via the Vercel rewrite).
2. API middleware, in order: request logging (pino, redacted) → CORS
   allow-list (fail-closed) → security headers → body parsers (256 KB cap)
   → DB-backed rate limits (100/min/IP, 1000/min global) → route handler.
3. Handler validates with Zod, writes enquiry + consent event + email jobs
   in one transaction, writes an audit log row.
4. Email jobs are processed by an admin-triggered endpoint; there is no
   background scheduler yet (known gap, see below).
5. Errors return a neutral JSON shape; 5xx details are withheld from the
   response and logged server-side with sensitive fields redacted.

## Auth, roles, isolation

- Password auth (scrypt N=2^17, OWASP minimum, per-hash salt, rehash on
  login for legacy hashes) + server-side sessions in Postgres, httpOnly
  cookies. Tokens (verify/reset/privacy) are stored hashed, single-use,
  expiring.
- Roles: SOCIETY, DEVELOPER, PMC, PROFESSIONAL, ADMIN. `requireAuth` /
  `requireRole` per route; ownership enforced inside queries
  (organization-scoped), neutral 404s so IDs cannot be probed.
- Public registration is CLOSED behind release flags. Registration can
  never create an ADMIN; the first admin is created once by the operator
  script `lib/db/scripts/provision-first-admin.mjs`.
- Payments are SANDBOX ONLY: the gate refuses production/live keys,
  prices are server-side, checkout is idempotent, webhooks are
  HMAC-verified and re-fetched before an order is marked PAID.

## Data model

- Schema is planned, not ad-hoc: users/organizations/members, societies,
  developer/PMC/professional profiles, opportunities + interests,
  feasibility requests/property data/documents/assessments/history,
  enquiries + email jobs, privacy requests/consent events, audit logs,
  auth sessions/tokens/rate limits, sandbox billing.
- Indexes and unique constraints live in the Drizzle schema alongside the
  tables; queries use the query builder (bound parameters), pagination
  helpers for lists, and transactions for multi-row writes.
- Migration discipline: journal is the ledger. Do not add a migration that
  collides with 0009 (PR #35) or journal 0010 before the production
  baseline is reconciled (see `docs/migration-reconciliation.md`).

## Caching, performance, scale posture

- API responses: `Cache-Control: no-store` (authenticated/personal data).
- Hashed Vite assets under `/assets/`: `public, max-age=31536000,
  immutable` (content-hashed filenames make this safe). HTML stays fresh.
- No Redis, no in-memory cache layer, no microservices: at current traffic
  (pre-launch, registration closed) Postgres + CDN-static is the right
  size. Add caching only with a measured hot path, not on speculation.
- Rate limiting is DB-backed so it holds across serverless instances.

## Observability & debugging

- Structured pino logs with credential redaction; request id, method,
  path (no query string), status. No `console.*` in API source.
- `GET /api/healthz` (process up) and `GET /api/readyz` (DB reachable +
  required schema columns present) for uptime checks.
- Audit logs in Postgres for admin/security-relevant actions.
- Known gap: no error-tracking/alerting integration (e.g. Sentry) and no
  log-retention policy documented yet. Add before public registration
  opens; until then, Vercel function logs + readyz are the signal.

## Backups, rollback, recovery

- Runbook: `docs/backup-recovery-runbook-2026-11-26.md`. As of that
  runbook, no backup/restore is configured in-repo and no restore has been
  rehearsed; Neon PITR availability must be confirmed in the console and a
  branch-only restore rehearsed. Do not claim backups are verified until
  that rehearsal passes.
- Code rollback = revert the merge commit / redeploy the previous Vercel
  deployment. Database rollback = PITR/branch restore per runbook, never
  in-place on production without owner approval.

## Testing & change safety

- API: unit tests (`src/**/*.test.ts`), PGlite integration suite, privacy
  suite. Frontend: `tests/*.test.mjs` (page meta, security headers,
  secrets-in-bundle guard, form contracts). Typechecks + builds gate merges
  by process; CI wiring is in draft PR #77.
- Change discipline: branch → draft PR → owner review/merge. No direct
  production changes, no implicit migrations in builds/deploys.

## Deliberately not built yet

Public registration opening, live payments, email scheduler, error
tracking/alerting, Redis/caching layer, microservices, in-product AI
agents. Each needs an owner decision and a measured need, in that order.
