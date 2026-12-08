# Rate-limit prune runbook — Prompt J Run 2, Task 10 (C3)

29 Nov 2026. Required deployment step: run the prune DAILY. Without it the
`auth_rate_limits` table grows without bound.

## Why

The rate limiter writes one row per (action, subject, window). No cleanup
existed anywhere — no job, cron, scheduler, `setInterval`, `pg_cron` or
vercel.json cron. Growth is ~1,440 rows/day from the global bucket alone
(~525k/year). The single `STANDARD_REQUEST_GLOBAL` row also serializes all
limiter upserts, so the table is hot as well as growing. Pruning alone
closes the growth; the global bucket is deliberately NOT sharded (sharding
changes limit semantics).

## What the prune does

Deletes `auth_rate_limits` rows whose window started more than 7 days ago.
7 days is the longest rate-limit window in
`artifacts/api-server/src/lib/auth-rate-limit.ts` (`AUTH_RATE_LIMIT_POLICIES`:
`PRIVACY_STATUS` is 7 days — the status-token TTL from B7;
`FEASIBILITY_CREATE` and `FEASIBILITY_DOCUMENT` are 24h; every other window
is shorter). A live bucket is therefore never deleted. Shorter-window
buckets are kept for up to 7d after expiry and pruned on a later run.

The same daily run also deletes (Prompt J Run 4 — N5, N1):
- expired `auth_sessions` and `auth_tokens` rows (expiry is enforced on
  read, so an expired row is unusable; deleting it changes no live
  behaviour);
- accounts still unverified (`is_active` false, `email_verified_at` null)
  and created more than 72h ago. The organisation, membership, society /
  professional profile, verification token and attestation rows cascade
  from the user row; the audit row for the original registration survives
  with a null actor. A verified account is never touched.

- Library functions: `pruneExpiredRateLimitBuckets`,
  `pruneExpiredAuthRows`, `pruneUnverifiedAccounts` in
  `artifacts/api-server/src/lib/rate-limit-prune.ts` (cutoff computed from
  the policies, not hardcoded; the 72h unverified-account TTL is
  `UNVERIFIED_ACCOUNT_TTL_MS` in the same file).
- Admin endpoint: `POST /admin/rate-limits/prune` (ADMIN only), in
  `artifacts/api-server/src/routes/rate-limit-maintenance.ts`. Returns
  `{ deletedRateLimitBuckets, deletedExpiredSessions,
  deletedExpiredTokens, deletedUnverifiedAccounts }`.
- Scheduled endpoint: `GET /admin/rate-limits/prune-cron` (same file) —
  see below.
- Operator script: `lib/db/scripts/prune-rate-limits.mjs` (raw SQL, same
  rules — keep its `LONGEST_WINDOW_HOURS` in sync with the longest
  `windowMs` in the policies if a longer window is ever added, and its
  `UNVERIFIED_ACCOUNT_TTL_HOURS` in sync with `UNVERIFIED_ACCOUNT_TTL_MS`).

## How to run it daily

1. **Vercel Cron (preferred — fixed in Prompt J Run 4):** the old
   instruction told Vercel Cron to call `POST /admin/rate-limits/prune`
   with an Admin session. That could never work: Vercel Cron invokes
   **GET only**, and the endpoint is ADMIN-only — a cron cannot hold an
   Admin session. The working trigger is:
   - `GET /api/admin/rate-limits/prune-cron`, guarded by a cron secret
     (header `x-renova-cron-secret`, or `Authorization: Bearer <secret>`),
     which runs the same three prunes and returns the counts. It refuses
     with the same 503 whether the secret is unconfigured or wrong.
   - The `"crons"` entry in `artifacts/renova/vercel.json` (daily,
     03:00 UTC): the frontend project rewrites `/api/*` to the api-server
     deployment, so the cron invocation reaches the api-server endpoint.
2. **Owner steps (do these after the next deploy, or the cron never
   runs):**
   - Set `RENOVA_CRON_SECRET` in the **api-server** Vercel project to a
     long random value (or rely on Vercel's auto-provisioned `CRON_SECRET`
     — the endpoint accepts either; the value the cron sends must match
     the value the api-server project holds). Never paste the secret in
     chat.
   - In the Vercel dashboard, confirm the cron is listed for the
     frontend project (Jobs/Crons) after deploy. The dashboard listing
     is the proof the trigger exists — this repo cannot prove it from
     source. Until Aditi confirms it there, the prune is manual-only.
   - First run: call the GET endpoint once with the secret (curl) and
     check the returned counts, or use the manual POST below.
3. **Operator cron (fallback):** run the script daily from the
   operator's machine:
   `DATABASE_URL_UNPOOLED=<from the Neon console> node lib/db/scripts/prune-rate-limits.mjs`
   Never paste the connection string in chat.
4. **Manual (stopgap):** an Admin calls `POST /admin/rate-limits/prune`
   from the admin tools. Use this only as a stopgap — a daily schedule is
   required.

## Verifying it works

- After a run, the endpoint/script reports how many rows were deleted in
  each category (expired rate-limit buckets, expired auth sessions,
  expired auth tokens, unverified accounts older than 72h).
- In the database: `SELECT count(*) FROM auth_rate_limits WHERE
  window_started_at < now() - interval '7 days'` should return 0 shortly
  after a prune run. Likewise `SELECT count(*) FROM auth_sessions WHERE
  expires_at < now()` and `SELECT count(*) FROM auth_tokens WHERE
  expires_at < now()` should return 0, and no row in `users` should be
  both unverified and created more than 72h ago.
- The cron itself is verified in the Vercel dashboard (Jobs/Crons for the
  frontend project): the entry must be listed, and its run history must
  show a daily 200. A 503 there means the cron secret is not set (or not
  the same value) in the api-server project — see step 2 above.
- The integration suite covers it: the security integration test inserts
  an expired bucket and a live bucket, runs the prune, and asserts only
  the expired one is deleted; it also covers expired sessions/tokens and
  unverified accounts the same way.

## If a longer window is ever added

Raise the cutoff in BOTH places: the library function computes it from
`AUTH_RATE_LIMIT_POLICIES` automatically, but the operator script's
`LONGEST_WINDOW_HOURS` is a literal — update it to match, and update this
runbook.
