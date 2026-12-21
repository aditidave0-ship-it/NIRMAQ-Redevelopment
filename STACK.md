# NIRMAQ — STACK.md

The one-page map of what NIRMAQ is built with, where things live, what
must not be swapped, and how to run/check it. Read this first, then
`AGENTS.md` (owner rules), `design.md` (look), and
`docs/system-design-architecture.md` (deeper architecture).

Verified against `main` `71554c1` on 21 Dec 2026 from `package.json`
files, `pnpm-workspace.yaml`, and `pnpm-lock.yaml`. When the stack
changes, update this file in the same PR — a stale stack file is worse
than none.

## Shape

One pnpm monorepo, two deployables, one database:

```
Browser ── https://nirmaq.in
  ▼
artifacts/renova       React + Vite SPA   (Vercel project: renova)
  │  /api/* rewrite (artifacts/renova/vercel.json)
  ▼
artifacts/api-server   Express API       (Vercel project: api-server)
  │  Drizzle ORM, parameterized queries
  ▼
PostgreSQL (Neon)      users, orgs, enquiries, feasibility, privacy, billing
```

Historical `RENOVA_*` env names and `artifacts/renova` paths are
compatibility surface, kept on purpose. The public brand is NIRMAQ.

## Stack and versions (resolved in `pnpm-lock.yaml`)

| Layer | Choice | Version |
|---|---|---|
| Package manager | pnpm (pinned in root `package.json`) | 10.34.9 |
| Language | TypeScript | 5.9.3 |
| Frontend | React + React DOM | 19.1.0 |
| Frontend build | Vite | 7.3.8 |
| Routing (SPA) | wouter | 3.10.0 |
| Styling | Tailwind CSS | 4.3.3 |
| Motion | framer-motion | 12.42.2 |
| API | Express | 5.2.1 |
| Validation | Zod (catalog) | 3.25.76 |
| ORM / migrations | Drizzle ORM / drizzle-kit | 0.45.2 / 0.31.10 |
| DB driver | pg | 8.22.0 |
| Logging | pino (redacted, structured) | 9.14.0 |
| API bundling | esbuild | 0.28.1 |
| Tests | Node built-in test runner (+ tsx 4.23.x for API TS tests) | — |

No Node version is pinned in `package.json` (no `engines` field) —
do not invent one here; record it when the owner pins it.

## Where things live

- `artifacts/renova` — the public website + authenticated workspace
  (React/Vite). Site-mode switch in `src/site-mode.ts`; page meta /
  prerender in `scripts/prerender-meta.mjs`; tests in `tests/*.test.mjs`.
- `artifacts/api-server` — Express API. Routes in `src/routes/`,
  domain logic in `src/lib/` (auth/session, email + enquiry email
  jobs, feasibility, privacy, investor preview, alerts), entry wiring
  in `src/renova-app.ts`. Unit tests sit beside the code as
  `src/**/*.test.ts`; integration suites in `tests/`.
- `artifacts/mockup-sandbox` — design mockups only. Not in the product
  request path; never ship product behaviour from here.
- `lib/db` — Drizzle schema (`src/schema/`), versioned migrations
  (`drizzle/`, journal is the ledger), operator scripts (first-admin
  provisioning, production preflight). Exports `@workspace/db`.
- `lib/api-zod` — shared Zod contracts; the API validates every input
  server-side. The frontend is never trusted.
- `lib/api-client-react` — typed API client hooks for the SPA.
- `lib/api-spec` — OpenAPI spec + orval codegen (`pnpm --filter
  @workspace/api-spec run codegen`).
- `scripts` — workspace scripts package (typecheck only today).
- `docs/` — runbooks and architecture notes, incl.
  `docs/system-design-architecture.md`,
  `docs/investor-preview-link.md`,
  `docs/monitoring-alerts-runbook.md`,
  `docs/backup-recovery-runbook-2026-11-26.md`.
- `.env.example` — environment variable **names only**, never values.

## Platform services (owner-confirmed operating setup)

- **Hosting:** Vercel, two projects — `renova` (frontend, owns the
  `/api/*` rewrite and the cron entries) and `api-server` (API).
  Crons in `artifacts/renova/vercel.json`: rate-limit prune
  `0 3 * * *`, enquiry email-job retry drain `0 4 * * *`, both
  secret-guarded on the API side.
- **Database:** Neon PostgreSQL. The API reads `DATABASE_URL`
  (single underscore). No second database, no parallel store.
- **Mail:** `info@nirmaq.in` mailbox on Zoho Mail (receiving/replying);
  transactional sending via Resend (`RENOVA_EMAIL_PROVIDER=resend`,
  `RENOVA_EMAIL_FROM`, `RESEND_API_KEY`). Do not move MX records or
  re-route `info@` to a free forwarder — that would break Zoho
  receiving. Enquiry email is an outbox (`enquiry_email_jobs`):
  `ACCEPTED` means provider acceptance, **not** inbox delivery.
- **File storage:** Vercel Blob (`@vercel/blob`,
  `BLOB_READ_WRITE_TOKEN`).
- **Payments:** Razorpay **sandbox/test only**
  (`RENOVA_PAYMENTS_MODE`, test keys). Live payments stay off; the
  gate refuses live keys.
- **Analytics:** GA4 only when `VITE_GA4_MEASUREMENT_ID` is set and
  consent allows; off by default.

## Auth and access (do not redesign casually)

- Password auth (scrypt) + **server-side sessions in Postgres,
  httpOnly cookie** (`sameSite=lax`). Roles: SOCIETY, DEVELOPER, PMC,
  PROFESSIONAL, ADMIN. Verify/reset/privacy tokens stored hashed,
  single-use, expiring. Email OTP only — no phone OTP.
- **Public registration is CLOSED** behind
  `RENOVA_REGISTRATION_OPEN` + `RENOVA_BETA_RELEASE_APPROVED` on
  `api-server`. Registration can never create an ADMIN; the first
  admin is created once by `lib/db/scripts/provision-first-admin.mjs`.
- **Coming Soon / LIVE switch:** `VITE_NIRMAQ_SITE_MODE` in the Vercel
  `renova` project. Only an explicit `LIVE` shows the full public
  site; unset/mistyped means `COMING_SOON`. Founder name/thought/
  biography stay off the public site unless the owner restores them.
- **Investor preview:** secret link `/preview/<token>` exchanged
  server-side for an httpOnly cookie, view-only, expiring, revocable
  via `RENOVA_INVESTOR_PREVIEW_TOKEN_HASH` /
  `RENOVA_INVESTOR_PREVIEW_EXPIRES_AT` on `api-server`. Runbook:
  `docs/investor-preview-link.md`. The token never goes in chat, the
  repo, or logs.

## Do-not-switch list

These are settled owner decisions. Proposing a swap needs the owner's
explicit go first — never swap inside an unrelated PR:

- No Clerk / Auth0 / Firebase Auth (or any hosted auth) — auth stays
  server sessions + httpOnly cookie.
- No Supabase, no MongoDB — Neon PostgreSQL + Drizzle stays the only
  database.
- No JWT in `localStorage` (no tokens in browser storage at all).
- No mail re-routing: Zoho `info@nirmaq.in` + Resend sending stays.
- No new framework/hosting migration (Next.js, Netlify, etc.) and no
  real-time 3D; the locked look is in `design.md` (navy `#141D39` on
  ivory, Playfair Display + DM Sans, no plum/purple gradient).
- No Redis/microservices/cache layer without a measured need.
- No live payments, no public registration opening, no fee/charge
  figures published — each needs its own owner decision.

## Run, test, build, typecheck (exact scripts)

Install (frozen, from the repo root — pnpm only; the preinstall guard
rejects npm/yarn lockfiles):

```bash
pnpm install --frozen-lockfile
```

| Task | Exact command |
|---|---|
| Dev (frontend + API together) | `pnpm run dev` |
| Typecheck everything | `pnpm run typecheck` |
| Typecheck libs only | `pnpm run typecheck:libs` |
| Build everything (typecheck + all builds) | `pnpm run build` |
| Audit production deps | `pnpm run audit` |
| Frontend dev / build / serve | `pnpm --filter @workspace/renova run dev` / `build` / `serve` |
| Frontend tests | `pnpm --filter @workspace/renova run test` |
| Frontend typecheck | `pnpm --filter @workspace/renova run typecheck` |
| API dev / build / start | `pnpm --filter @workspace/api-server run dev` / `build` / `start` |
| API unit tests | `pnpm --filter @workspace/api-server run test` |
| API integration / privacy suites | `pnpm --filter @workspace/api-server run test:integration` / `test:privacy` |
| API typecheck | `pnpm --filter @workspace/api-server run typecheck` |
| DB generate migration | `pnpm --filter @workspace/db run generate` |
| DB migrate | `pnpm --filter @workspace/db run migrate` |
| API spec codegen | `pnpm --filter @workspace/api-spec run codegen` |

Frontend dev server: port 5173 (proxies `/api`); API: port 5000.
Database scripts (`generate`/`migrate`/`push`, preflight, provisioning)
touch real data — see gates below before running any of them against
anything but a local/isolated database.

Health probes: `GET /api/healthz` (process up) and `GET /api/readyz`
(DB reachable + required schema columns; `503` until usable). See
`docs/monitoring-alerts-runbook.md` for what to watch and alert on.

## Gates (how changes ship)

- Branch → **draft PR** → owner review. **Never merge or deploy
  without Aditi explicitly naming that PR.** A `[DO NOT MERGE]` label
  is not a merge approval.
- No production database, environment-variable, DNS, or mail changes
  without explicit owner approval for that concrete change. Builds
  and deploys never run migrations implicitly.
- Secrets live only in Vercel/Neon/provider dashboards and secure
  flows — never in chat, PRs, commits, logs, or screenshots.
  `.env.example` carries names only.
- Destructive actions (delete, drop, reset, force-push) need the
  owner's explicit yes for that action.
- Every change ships with its tests run and evidence reported
  (command, result, timestamp). Separate CODE VERIFIED / BROWSER
  VERIFIED / PRODUCTION VERIFIED — never claim production from a
  local check, and never claim email delivery from provider
  acceptance.
- Read the real docs for the APIs you touch before writing code
  against them; do not code from memory of an older version.
