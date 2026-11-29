# Needs validation — Prompt J, Run 2 (main `45f62ab`)

Seven source-grounded candidates whose decisive validation is blocked on a fact that is **not in the repo** — a deployment setting, a console-only value, or an owner decision. These carry **no severity**: they are open questions, not findings. Each record is fully specified in `findings.json` (validator: PASS, 44 findings). Nothing here was confirmed by assertion.

Two of the seven are narrower than in Run 1. **N2**: the production database baseline is now verified (the production migration ran and was verified on 28 Nov 2026 — 9 journal rows, 31 tables, 61 columns across the 6 key tables) — what remains open is only Neon backup / point-in-time recovery and whether a restore has ever been rehearsed. **N3**: a first-admin provisioning path now exists (Prompt H's CLI at `lib/db/scripts/provision-first-admin.mjs`) — what remains open is the owner decision (who is the first admin, and has the CLI been run in production). The other five (N1, N4, N5, N6, N7) are unchanged from Run 1.

---

## N1 — API process model is unknown: it bounds the blast radius of the body-parser crash (and any future process crash)

- **Fingerprint:** `api-process-model-unknown`

**Claimed root cause.** The production process model is undocumented, so the availability impact of any process crash cannot be bounded from source.

**Why it cannot be settled from source.** The API server has no vercel.json in the repo, so its deployment shape is not in source: it is reached through a rewrite to api-server-delta-teal.vercel.app, which is consistent with a Vercel serverless function but is not proof of it. The distinction matters for the body-parser finding (CVE-2026-111181): on a long-lived host a single malicious request kills every in-flight request, while on a serverless function it kills only that invocation. The same distinction applies to any future uncaught-exception crash. Re-verified in Run 2 on main 45f62ab (K, H, L merged). Still not resolvable from the repo.

**Blockers.**

- deployment: The api-server project's Vercel configuration (serverless function vs long-lived host) must be read from the Vercel dashboard.

**Validation plan.**

- (deployment) 1. In the Vercel dashboard, confirm whether the api-server project deploys as serverless functions (and which runtime) or as a long-lived host.
- (deployment) 2. Record the answer in the repo (or in the audit follow-up) so the body-parser finding's blast radius is stated correctly.

---

## N2 — Production CORS_ORIGINS value is unknown: credentials are allowed, so the origin list must be exactly the approved hosts

- **Fingerprint:** `cors-origins-production-value`

**Claimed root cause.** A misconfigured CORS_ORIGINS value in production (wildcard, attacker-controlled or stale preview origin) combined with credentials: true would allow cross-origin authenticated API calls.

**Why it cannot be settled from source.** The CORS configuration is fail-closed in code: origins come from the CORS_ORIGINS environment variable, credentials: true is set, and an unset variable means origin: false (no cross-origin access at all). That is the correct design, but the actual production value is deployment-only and is not in the repo. If it ever includes a wildcard, an attacker origin or a stale preview deployment, cross-origin requests with credentials would be accepted from that origin. Re-verified in Run 2 on main 45f62ab (K, H, L merged). The CORS code itself is sound (allow-list only, no * with credentials, fail-closed when unset); only the production value is still unknown.

**Blockers.**

- environment: The production CORS_ORIGINS value lives in the Vercel project settings and is not in the repo.

**Validation plan.**

- (deployment) 1. In the Vercel dashboard for the api-server project, read CORS_ORIGINS and confirm it lists exactly https://nirmaq.in (and any explicitly approved preview origins, e.g. *.vercel.app preview deployments) - no wildcard, no other domains.
- (deployment) 2. Confirm the value after any preview deployment is added or removed.

---

## N3 — First-admin provisioning path exists (CLI) but no admin is named and it has not been run in production

- **Fingerprint:** `first-admin-provisioning-missing`

**Claimed root cause.** The provisioning path now exists (H CLI), but no admin is named and the production run has not happened; the bootstrap step still needs the owner decision and an operator run.

**Why it cannot be settled from source.** Prompt H added the first-admin CLI (lib/db/scripts/provision-first-admin.mjs): operator-only, refuses unless RENOVA_PROVISION_FIRST_ADMIN=confirm, refuses if an ADMIN already exists, requires a password of at least 12 characters, runs in a single transaction with an audit row. The 'no provisioning path' half of the Run 1 record is FIXED. What remains open is the owner decision (who the first admin is) and the production run itself; no admin account is created by the PR, and whether an admin already exists in production cannot be checked from source.

**Blockers.**

- owner_decision: Who the first admin is (name/email) is Aditi's decision and is not in the repo.
- environment: Whether an admin already exists in production cannot be checked from source; the production run must be done by the owner.

**Validation plan.**

- (local) Aditi names the first admin (email + display name); record the decision in the repo (or in the audit follow-up) without recording the password.
- (deployment) The owner runs the CLI against production (RENOVA_PROVISION_FIRST_ADMIN=confirm + DATABASE_URL_UNPOOLED) and confirms the admin can log in.

---

## N4 — Neon backup / recovery is unverified (production baseline is now verified)

- **Fingerprint:** `neon-backup-recovery-unverified`

**Claimed root cause.** No backup/recovery is configured anywhere in the repo (per the backup runbook); PITR/retention and restore rehearsals are still unverified, although the production baseline is now verified.

**Why it cannot be settled from source.** The production database baseline half is now VERIFIED (operator-verified 28 Nov 2026: the production migration ran and was checked - 9 journal rows, 31 tables, 61 columns across the 6 key tables). What remains unverified is backup/recovery: the backup runbook states 'no backup/recovery is configured anywhere in the repo', Neon point-in-time recovery (PITR) is CAN'T TELL pending an owner email-verification step, and restore rehearsals are 'prepared, not run'. No backup code or schedule exists in the repo.

**Blockers.**

- deployment: Neon console access is owner-only; backups/PITR status and retention are not visible from the repo.
- owner_action: The owner must complete the Neon email-verification step, confirm PITR/retention, and run restore rehearsal A on a branch and record the result.

**Validation plan.**

- (local) Record the PITR/retention answer and the rehearsal result in the repo (or in the audit follow-up).
- (deployment) In the Neon console, confirm whether PITR is enabled on the production branch and its retention; run restore rehearsal A (from docs/backup-recovery-runbook-2026-11-26.md) on a branch and record the result.

---

## N5 — Production Node.js version vs CVE-2026-111497 (Node.js Brotli, critical 9.2, CISA KEV): runtime version is unknown

- **Fingerprint:** `node-brotli-cve-2026-111497-runtime`

**Claimed root cause.** If production runs an unpatched Node version, a malicious Brotli-compressed request body could trigger the CVE-2026-111497 flaw (remote code execution per the advisory).

**Why it cannot be settled from source.** CVE-2026-111497 ('Node2Shell') is a critical (CVSS 9.2) Brotli decompression flaw in Node.js, added to the CISA Known Exploited Vulnerabilities catalog on 27 Oct 2026 and fixed in Node 22.23.4 / 24.22.1 / 26.12.1 on 21 Oct 2026. The API inflates Brotli request bodies by default (express.json()/urlencoded() with default inflate, renova-app.ts:49-50), so the vulnerable code path exists in source. But no package.json in the repo pins a Node version (no 'engines' field anywhere) and the API server has no vercel.json, so the production Node version is unknown and this cannot be settled from source. The VM used for this audit runs Node v24.22.1 (patched), which says nothing about production. Re-verified in Run 2 on main 45f62ab (K, H, L merged). Still not resolvable from the repo: no engines field in any package.json, and the production Node version is Vercel-side.

**Blockers.**

- environment: Production Node.js version is not in the repo and cannot be read from source.
- deployment: The Vercel Node.js runtime version for the api-server project must be read from the Vercel dashboard or a deployment log.

**Validation plan.**

- (deployment) 1. In the Vercel dashboard, open the api-server project settings and read the Node.js version (or read it from a recent deployment log).
- (deployment) 2. Confirm the version is >=22.23.4, >=24.22.1 or >=26.12.1 (the patched lines). If it is older, upgrade and redeploy.
- (deployment) 3. If the Replit autoscale deployment (.replit) is also live, confirm its Node version too (it declares modules = ['nodejs-24'], which is the 24 line, but the exact patch version is unknown).

---

## N6 — A Replit autoscale deployment is configured (.replit) but it is unknown whether it is live and what it serves

- **Fingerprint:** `replit-deployment-live-unknown`

**Claimed root cause.** An undocumented second deployment would be an unreviewed public surface with its own configuration, outside the Vercel-focused review in this audit.

**Why it cannot be settled from source.** The repo root contains a .replit file declaring modules = ['nodejs-24'] and deploymentTarget = 'autoscale' with a post-merge hook that runs pnpm install. That means a Replit deployment of this repo may exist alongside the Vercel deployment. If it is live, it is a second public surface serving the same code with different configuration (different environment variables, different CORS origins, different Node patch version, and possibly a different database). Nothing in the repo says whether it is deployed, what URL it has, or what it serves. Re-verified in Run 2 on main 45f62ab (K, H, L merged). Still not resolvable from the repo.

**Blockers.**

- deployment: Whether the Replit deployment is live, its URL, and what it serves are owner-only facts not in the repo.

**Validation plan.**

- (deployment) 1. Aditi (or the operator) confirms whether the Replit deployment is live and, if so, its URL and what it serves.
- (deployment) 2. If it is live, add it to the audit scope (or shut it down if it is not needed) and align its environment variables with production.

---

## N7 — trust proxy: 1 plus IP-keyed rate limits: whether X-Forwarded-For can be spoofed depends on the deployment, and it is unknown

- **Fingerprint:** `trust-proxy-xff-rate-limit-spoofing`

**Claimed root cause.** If the deployment appends client-supplied X-Forwarded-For values, request.ip is attacker-controlled and IP-keyed rate limits can be bypassed or weaponised against other users' IPs.

**Why it cannot be settled from source.** The app sets trust proxy to 1, so Express takes the client IP from X-Forwarded-For. IP-keyed controls depend on that value: auth rate limits hash ip|email (auth-rate-limit.ts:35-37), the login IP bucket is x10, and the enquiry fingerprint is SHA-256(ip|email). Whether a client-supplied X-Forwarded-For is honoured depends on whether Vercel overwrites the header or appends to it, which is a deployment fact not in the repo. If Vercel appends, an attacker can bypass IP limits by rotating spoofed IPs and can poison a victim IP's bucket (a login denial-of-service for a shared or NAT IP). Account-keyed limits still bind in that case, which bounds the damage. Re-verified in Run 2 on main 45f62ab (K, H, L merged). Still not resolvable from the repo: whether Vercel overwrites or appends X-Forwarded-For is deployment-side.

**Blockers.**

- deployment: Whether Vercel overwrites or appends X-Forwarded-For for the api-server project is not in the repo and cannot be probed from here (no live-endpoint probing in this run).

**Validation plan.**

- (deployment) 1. Check the Vercel documentation and the api-server deployment logs for how req.ip is derived under a client-supplied X-Forwarded-For (send a test request with a spoofed header to a non-production deployment and observe the logged IP).
- (deployment) 2. If Vercel appends, set trust proxy to the value that matches the actual proxy count, or switch the rate-limit key to a server-derived value.

---
