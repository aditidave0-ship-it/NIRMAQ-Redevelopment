# NIRMAQ secret investor preview link — owner runbook

Approved by the owner 20 Dec 2026. Public visitors keep seeing Coming
Soon. One private link lets one investor view the full website read-only.

## How it works

- Link shape: `https://nirmaq.in/preview/<long-random-token>`
- On first open the token is exchanged server-side for an httpOnly
  cookie and stripped from the address bar.
- **Expiry: 24 hours after first open** (not from creation, so the link
  can be created ahead). The investor may reopen it on his own phone
  inside that window. Forwarding the link only works inside the same
  24 hours and counts against a cap of 10 preview sessions.
- View-only is enforced by the API: enquiry, registration, privacy,
  payment and every other write is refused for a preview-only browser.
  The workspace/admin area still needs an ADMIN sign-in.
- Search engines: `/preview/` is disallowed in robots.txt and preview
  pages are noindex. The token is never stored in the repo, the JS
  bundle, logs, or the database — only its SHA-256 hash in a server
  environment variable.

## Create a link (owner steps)

1. Generate a token on your own computer (PowerShell):
   `[Convert]::ToBase64String((1..36 | ForEach-Object { Get-Random -Maximum 256 })) -replace '[+/=]','x'`
   Or any password manager's 40+ character random generator.
2. Hash it (PowerShell):
   `$t = Read-Host "Paste token"; $sha = [Security.Cryptography.SHA256]::Create(); [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($t))).Replace("-","").ToLower()`
3. In Vercel → **api-server** project → Settings → Environment Variables
   (Production), set:
   - `RENOVA_INVESTOR_PREVIEW_TOKEN_HASH` = the hash from step 2
   - `RENOVA_INVESTOR_PREVIEW_EXPIRES_AT` = outer deadline in ISO form,
     e.g. `2026-12-27T18:30:00.000Z` (the link cannot first-open after
     this, whatever happens)
   - Optional: `RENOVA_INVESTOR_PREVIEW_SECRET` = another long random
     value (extra cookie signing material)
4. Redeploy the api-server project. The renova frontend needs no new
   variable.
5. Share `https://nirmaq.in/preview/<token from step 1>` with the one
   investor only. Never paste the token in chat, email threads with
   others, or screenshots.

## Revoke / rotate instantly

Change or delete `RENOVA_INVESTOR_PREVIEW_TOKEN_HASH` in Vercel and
redeploy api-server. The link and every cookie it issued stop working
immediately. To issue a fresh link, repeat the create steps with a new
token.

## Status

A browser holding the link can read first-opened / expires / session
count from `GET /api/preview/investor`. There is no admin UI for this
yet; the env vars above are the control panel.
