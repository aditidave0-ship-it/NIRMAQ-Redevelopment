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

- Library function: `pruneExpiredRateLimitBuckets` in
  `artifacts/api-server/src/lib/rate-limit-prune.ts` (cutoff computed from
  the policies, not hardcoded).
- Admin endpoint: `POST /admin/rate-limits/prune` (ADMIN only), in
  `artifacts/api-server/src/routes/rate-limit-maintenance.ts`. Returns
  `{ deleted: <count> }`.
- Operator script: `lib/db/scripts/prune-rate-limits.mjs` (raw SQL, same
  7-day rule — keep its `LONGEST_WINDOW_HOURS` in sync with the longest
  `windowMs` in the policies if a longer window is ever added).

## How to run it daily (pick one; the endpoint is preferred)

1. **Vercel Cron (preferred):** add a daily cron that calls
   `POST https://nirmaq.in/api/admin/rate-limits/prune` with an Admin
   session. The endpoint is ADMIN-only, so the cron must authenticate as an
   Admin (use the first-admin account provisioned by
   `lib/db/scripts/provision-first-admin.mjs`).
2. **Operator cron:** run the script daily from the operator's machine:
   `DATABASE_URL_UNPOOLED=<from the Neon console> node lib/db/scripts/prune-rate-limits.mjs`
   Never paste the connection string in chat.
3. **Manual:** an Admin calls `POST /admin/rate-limits/prune` from the
   admin tools. Use this only as a stopgap — a daily schedule is required.

## Verifying it works

- After a run, the endpoint/script prints how many expired buckets were
  deleted.
- In the database: `SELECT count(*) FROM auth_rate_limits WHERE
  window_started_at < now() - interval '7 days'` should return 0 shortly
  after a prune run.
- The integration suite covers it: the security integration test inserts an
  expired bucket and a live bucket, runs the prune, and asserts only the
  expired one is deleted.

## If a longer window is ever added

Raise the cutoff in BOTH places: the library function computes it from
`AUTH_RATE_LIMIT_POLICIES` automatically, but the operator script's
`LONGEST_WINDOW_HOURS` is a literal — update it to match, and update this
runbook.
