# TLS certificate chain — Chrome P-256 CA distrust (15 March 2027)

Written 9 Dec 2026 after verifying a video claim against Google's announcement.

## What Google actually announced

- On 3 Dec 2026 the Chrome Security Team announced ("Keeping HTTPS
  Connections Safe in Chrome") that from 00:00 UTC on **15 March 2027**,
  Chrome intends to stop trusting **certificate-authority (CA) keys** that use
  ECDSA P-256. A site whose certificate chain includes a root or intermediate
  CA certificate with a P-256 key will get a full-page warning in Chrome,
  even if the site's own certificate is unexpired.
- The site's own (leaf) key is **not** the trigger. The CA keys above it are.
- Google did **not** announce that RSA or P-256 has been publicly broken.
  The change is framed as an interim step toward post-quantum cryptography
  (hybrid ML-KEM key exchange, e.g. X25519MLKEM768, is recommended separately
  and is not part of the March deadline).
- A compliant replacement chain uses CA keys that are ECDSA P-384 or RSA of
  at least 3072 bits.

## NIRMAQ position

- NIRMAQ does not manage its own TLS certificates. Vercel terminates TLS for
  nirmaq.in and issues/renews certificates automatically.
- Vercel's certificates come from Let's Encrypt, whose ECDSA intermediates
  use P-384 (not P-256), and Vercel has stated no customer action is needed
  for this change; certificates move to P-384 as they renew. Hybrid ML-KEM
  key exchange is on by default on Vercel.
- Conclusion at 9 Dec 2026: **no NIRMAQ code or configuration change is
  required.** This is a verify-and-monitor item, not a build item.

## Rechecks (owner/team, calendar)

1. **Early Feb 2027:** inspect the live chain for nirmaq.in (browser
   certificate viewer or an SSL chain checker). Confirm no CA certificate in
   the chain shows ECDSA P-256 / prime256v1. If one does, raise it with
   Vercel support immediately — do not wait for March.
2. **Early Mar 2027:** repeat the check before 15 March 2027.
3. If NIRMAQ ever moves off Vercel or terminates TLS itself, re-run this
   check against the new host/CA before cutover, and prefer a P-384 or
   RSA-3072+ CA chain with hybrid ML-KEM key exchange enabled.

## What not to do

- Do not buy or manually install a certificate for nirmaq.in while Vercel
  manages TLS; it would fight the automatic renewal.
- Do not treat social-media claims that "RSA is cracked" as fact; follow
  Chrome Root Program / CA announcements for any date or scope change.
