import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import express, { type ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import { and, eq } from "drizzle-orm";
import {
  engine,
  db,
  users,
  organizations,
  organizationMembers,
  authSessions,
  authTokens,
  enquiries,
  privacyRequests,
  privacyRequestEvents,
  privacyConsentEvents,
  userAttestations,
} from "./database";
import auth from "../src/routes/auth";
import enquiriesRouter from "../src/routes/enquiries";
import privacyRouter from "../src/routes/privacy";
import { hashPassword } from "../src/lib/session";

// NIRMAQ Phase B — privacy integration acceptance (isolated PGlite).
// Covers: consent enforcement + failure path, the privacy request workflow
// (submit / verify / status), the Admin queue + status workflow + holds,
// server-side 18+ attestation, retention dry-run, and role-based access.
// Email is intercepted, never sent out.
const previousOtpSecret = process.env.RENOVA_AUTH_TOKEN_SECRET;
process.env.RENOVA_AUTH_TOKEN_SECRET =
  "TEST-ONLY-otp-secret-at-least-thirty-two-characters";
const previousNodeEnv = process.env.NODE_ENV;
process.env.NODE_ENV = "production";
process.env.RENOVA_EMAIL_PROVIDER = "resend";
process.env.RESEND_API_KEY = "TEST-ONLY-no-real-provider-key";
process.env.RENOVA_APP_URL = "https://qa.example.invalid";
process.env.RENOVA_EMAIL_FROM = "TEST ONLY <no-mail@example.invalid>";
process.env.RENOVA_REGISTRATION_TEST_TOKEN =
  "TEST-ONLY-local-registration";
delete process.env.RENOVA_REGISTRATION_OPEN;
delete process.env.RENOVA_BETA_RELEASE_APPROVED;

const nativeFetch = globalThis.fetch;
const sent: Array<{ to: string[]; text: string }> = [];
globalThis.fetch = async (input, init) => {
  const url =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  if (url === "https://api.resend.com/emails") {
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ id: "TEST-ONLY-delivery" });
  }
  return nativeFetch(input, init);
};

const journal = JSON.parse(
  await readFile("../../lib/db/drizzle/meta/_journal.json", "utf8"),
);
// Migration guard: Phase B must NOT ship a numbered migration while PR #35's
// 0009 is still open. The journal must not contain a 0010 entry.
assert.equal(
  journal.entries.some((entry: { tag: string }) =>
    entry.tag.startsWith("0010"),
  ),
  false,
  "migration journal must not contain a Phase B 0010 entry",
);
for (const entry of journal.entries)
  await engine.exec(
    await readFile(`../../lib/db/drizzle/${entry.tag}.sql`, "utf8"),
  );
// The provisional Phase B schema is applied from the clearly-marked
// provisional file only — it becomes 0010 once 0009 lands.
await engine.exec(
  await readFile(
    "../../lib/db/drizzle/provisional/0010_privacy_phase_b.sql",
    "utf8",
  ),
);

const app = express();
app.use(express.json(), cookieParser());
app.use("/api", auth, enquiriesRouter, privacyRouter);
const testErrors: ErrorRequestHandler = (error, _request, response, _next) => {
  response
    .status(error.name === "ZodError" ? 400 : (error.status ?? 500))
    .json({ error: "Test request rejected" });
};
app.use(testErrors);
const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;
let checks = 0;

async function request(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) {
  return nativeFetch(origin + "/api" + path, {
    method,
    headers: {
      "content-type": "application/json",
      cookie,
      ...extraHeaders,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function account(
  role: "SOCIETY" | "DEVELOPER" | "PMC" | "PROFESSIONAL" | "ADMIN",
  n: number,
) {
  const [user] = await db
    .insert(users)
    .values({
      email: `test-${role.toLowerCase()}-${n}@example.invalid`,
      displayName: `TEST ONLY ${role} ${n}`,
      role,
      passwordHash: hashPassword("old-password-test"),
      emailVerifiedAt: new Date(),
    })
    .returning();
  const [org] = await db
    .insert(organizations)
    .values({
      name: `TEST ONLY ${role} ${n}`,
      // organization_kind has no ADMIN value; the Admin's role lives on the
      // user row, so any valid kind works for the fixture organisation.
      kind: role === "ADMIN" ? "PMC" : role,
    })
    .returning();
  await db
    .insert(organizationMembers)
    .values({ userId: user.id, organizationId: org.id });
  const response = await request("/auth/login", "POST", "", {
    email: user.email,
    password: "old-password-test",
  });
  assert.equal(response.status, 200);
  checks++;
  return {
    user,
    org,
    cookie: response.headers.get("set-cookie")!.split(";")[0],
  };
}

function privacyVerificationToken(email: string): {
  reference: string;
  token: string;
} {
  const message = [...sent]
    .reverse()
    .find(
      (row) =>
        row.to.includes(email) && row.text.includes("/privacy?reference="),
    );
  assert.ok(message, "verification email must be captured");
  checks++;
  const link = message.text.match(/https:\/\/\S+privacy\?reference=\S+/)?.[0];
  assert.ok(link);
  checks++;
  const url = new URL(link);
  const reference = url.searchParams.get("reference");
  // Prompt J Run 3 — the token moved from the ?token= query to the
  // #verify= fragment, so it never lands in a request line or access log.
  // new URL() keeps the fragment in .hash, not in searchParams.
  const token = url.hash.startsWith("#verify=")
    ? decodeURIComponent(url.hash.slice("#verify=".length))
    : null;
  assert.ok(reference && token);
  checks++;
  return { reference, token };
}

function emailOtp(email: string): string {
  const message = [...sent]
    .reverse()
    .find(
      (row) =>
        row.to.includes(email) && /verification code is \d{6}/.test(row.text),
    );
  assert.ok(message, "verification OTP email must be captured");
  checks++;
  return message.text.match(/verification code is (\d{6})/)![1];
}

const enquiryBody = {
  name: "TEST ONLY requester",
  organizationName: "TEST ONLY society",
  email: "privacy-enquiry@example.invalid",
  phone: "9876543210",
  city: "Mumbai",
  actorType: "Housing Society",
  message: "TEST ONLY enquiry for consent enforcement",
  source: "WEBSITE",
};

try {
  const admin = await account("ADMIN", 1);
  const society = await account("SOCIETY", 1);

  // --- Consent enforcement: no consent = no processing -------------------
  assert.equal(
    (await request("/enquiries", "POST", "", { ...enquiryBody, consent: false }))
      .status,
    400,
  );
  checks++;
  const enquiryResponse = await request("/enquiries", "POST", "", {
    ...enquiryBody,
    consent: true,
  });
  assert.equal(enquiryResponse.status, 201);
  checks++;
  const enquiryReference = ((await enquiryResponse.json()) as any).reference;
  const [enquiry] = await db
    .select()
    .from(enquiries)
    .where(eq(enquiries.reference, enquiryReference));
  assert.ok(enquiry);
  checks++;
  // The consent event is persisted with the enquiry, in the same transaction.
  const consentEvents = await db
    .select()
    .from(privacyConsentEvents)
    .where(eq(privacyConsentEvents.subjectId, enquiry.id));
  assert.equal(consentEvents.length, 1);
  checks++;
  assert.equal(consentEvents[0].action, "GIVEN");
  checks++;
  assert.equal(consentEvents[0].purpose, "ENQUIRY_RESPONSE");
  checks++;
  assert.equal(consentEvents[0].consentVersion, "v1");
  checks++;
  assert.equal(consentEvents[0].actor, "SUBJECT");
  checks++;
  const adminConsent = await request(
    `/admin/enquiries/${enquiry.id}/consent`,
    "GET",
    admin.cookie,
  );
  assert.equal(adminConsent.status, 200);
  checks++;
  assert.equal(((await adminConsent.json()) as any).consentEvents.length, 1);
  checks++;
  assert.equal(
    (await request(`/admin/enquiries/${enquiry.id}/consent`, "GET", society.cookie))
      .status,
    403,
  );
  checks++;

  // --- Privacy request: submit, duplicate, verify, status ----------------
  const requesterEmail = "privacy-requester@example.invalid";
  const submit = await request("/privacy/requests", "POST", "", {
    email: requesterEmail,
    type: "ACCESS",
    details: "TEST ONLY access request",
  });
  assert.equal(submit.status, 202);
  checks++;
  const submitted = (await submit.json()) as any;
  assert.equal(submitted.status, "IDENTITY_PENDING");
  checks++;
  assert.match(submitted.reference, /^PRV-\d{4}-[0-9A-Z]{10}$/);
  checks++;
  // Duplicate protection (H6): the same email + type is answered
  // neutrally and never returns the existing reference.
  const duplicate = await request("/privacy/requests", "POST", "", {
    email: requesterEmail,
    type: "ACCESS",
  });
  assert.equal(duplicate.status, 202);
  checks++;
  assert.equal(((await duplicate.json()) as any).reference, null);
  checks++;
  // Status is token-gated.
  assert.equal(
    (
      await request(
        `/privacy/requests/${submitted.reference}/status`,
        "GET",
      )
    ).status,
    401,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/privacy/requests/${submitted.reference}/status?token=${"0".repeat(64)}`,
        "GET",
      )
    ).status,
    401,
  );
  checks++;
  const { reference, token } = privacyVerificationToken(requesterEmail);
  assert.equal(reference, submitted.reference);
  checks++;
  // Wrong token: neutral 404 (Prompt J Run 3 — the verify endpoint no
  // longer distinguishes unknown / already-verified / expired / wrong
  // token), and the failed attempt is still recorded.
  assert.equal(
    (
      await request(`/privacy/requests/${reference}/verify`, "POST", "", {
        token: "0".repeat(64),
      })
    ).status,
    404,
  );
  checks++;
  const [afterFailure] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.reference, reference));
  assert.equal(afterFailure.verificationAttempts, 1);
  checks++;
  // Correct token: verified, status token issued.
  const verify = await request(`/privacy/requests/${reference}/verify`, "POST", "", {
    token,
  });
  assert.equal(verify.status, 200);
  checks++;
  const verified = (await verify.json()) as any;
  assert.equal(verified.status, "SUBMITTED");
  checks++;
  assert.equal(typeof verified.statusToken, "string");
  checks++;
  assert.ok(verified.history.some((event: any) => event.action === "VERIFIED"));
  checks++;
  // A second verification is answered with the same neutral 404 as a
  // wrong token (Prompt J Run 3) — it must not reveal the request was
  // already verified.
  assert.equal(
    (
      await request(`/privacy/requests/${reference}/verify`, "POST", "", {
        token,
      })
    ).status,
    404,
  );
  checks++;
  // Prompt J Run 4, fix-9 residual: the ?token= query fallback is GONE.
  // A status token in the query is ignored, never read — even a VALID
  // token in the query answers 401, exactly like a missing token. The
  // header form is the only way in.
  assert.equal(
    (
      await request(
        `/privacy/requests/${reference}/status?token=${verified.statusToken}`,
        "GET",
      )
    ).status,
    401,
  );
  checks++;
  // The header form works — and the token it returns is fresh (rotation).
  const status = await request(
    `/privacy/requests/${reference}/status`,
    "GET",
    "",
    undefined,
    { "x-privacy-status-token": verified.statusToken },
  );
  assert.equal(status.status, 200);
  checks++;
  const statusBody = (await status.json()) as any;
  assert.equal(statusBody.request.reference, reference);
  checks++;
  assert.equal(statusBody.request.status, "SUBMITTED");
  checks++;
  assert.ok(
    statusBody.history.every((event: any) => event.action !== "NOTE_ADDED"),
    "admin notes stay out of the subject-visible history",
  );
  checks++;

  // --- Prompt J Run 2, C2: a duplicate submission is neutral — same
  // shape as a fresh submission — and never rotates the victim's token --
  const c2Email = "c2-requester@example.invalid";
  const c2Submit = await request("/privacy/requests", "POST", "", {
    email: c2Email,
    type: "ACCESS",
    details: "TEST ONLY C2 oracle probe target",
  });
  assert.equal(c2Submit.status, 202);
  checks++;
  const c2Submitted = (await c2Submit.json()) as any;
  assert.equal(c2Submitted.status, "IDENTITY_PENDING");
  checks++;
  const c2Token = privacyVerificationToken(c2Email);
  assert.equal(c2Token.reference, c2Submitted.reference);
  checks++;
  const [c2Before] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.reference, c2Submitted.reference));
  assert.ok(c2Before.verificationTokenHash);
  checks++;
  const c2EmailCount = () =>
    sent.filter(
      (row) =>
        row.to.includes(c2Email) && row.text.includes("/privacy?reference="),
    ).length;
  assert.equal(c2EmailCount(), 1);
  checks++;
  // Probing the same email + type: exactly the fresh-submission shape —
  // same reference, IDENTITY_PENDING, same message — whatever the real
  // state is.
  const c2Duplicate = await request("/privacy/requests", "POST", "", {
    email: c2Email,
    type: "ACCESS",
  });
  assert.equal(c2Duplicate.status, 202);
  checks++;
  const c2DuplicateBody = (await c2Duplicate.json()) as any;
  // H6: a duplicate submission never discloses the existing reference.
  assert.equal(c2DuplicateBody.reference, null);
  checks++;
  assert.equal(c2DuplicateBody.status, "IDENTITY_PENDING");
  checks++;
  assert.equal(
    c2DuplicateBody.message,
    "Check your email to verify this request",
  );
  checks++;
  // The victim's token is untouched: same hash, same expiry, no extra
  // email, no attempts recorded.
  const [c2After] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.reference, c2Submitted.reference));
  assert.equal(c2After.verificationTokenHash, c2Before.verificationTokenHash);
  checks++;
  assert.equal(
    c2After.verificationExpiresAt?.getTime(),
    c2Before.verificationExpiresAt?.getTime(),
  );
  checks++;
  assert.equal(c2After.verificationAttempts, 0);
  checks++;
  assert.equal(c2EmailCount(), 1);
  checks++;
  // The original token still verifies — it was never rotated.
  assert.equal(
    (
      await request(
        `/privacy/requests/${c2Token.reference}/verify`,
        "POST",
        "",
        { token: c2Token.token },
      )
    ).status,
    200,
  );
  checks++;
  // And a duplicate against the now-SUBMITTED request still answers the
  // neutral IDENTITY_PENDING wording — the real status never leaks.
  const c2DuplicateVerified = await request("/privacy/requests", "POST", "", {
    email: c2Email,
    type: "ACCESS",
  });
  assert.equal(c2DuplicateVerified.status, 202);
  checks++;
  assert.equal(
    ((await c2DuplicateVerified.json()) as any).status,
    "IDENTITY_PENDING",
  );
  checks++;

  // --- Admin queue: RBAC, workflow, invalid transitions ------------------
  assert.equal((await request("/admin/privacy-requests", "GET")).status, 401);
  checks++;
  assert.equal(
    (await request("/admin/privacy-requests", "GET", society.cookie)).status,
    403,
  );
  checks++;
  const queue = await request("/admin/privacy-requests", "GET", admin.cookie);
  assert.equal(queue.status, 200);
  checks++;
  const queueBody = (await queue.json()) as any;
  const queued = queueBody.requests.find(
    (row: any) => row.reference === reference,
  );
  assert.ok(queued);
  checks++;
  assert.equal(queued.verificationStatus, "VERIFIED");
  checks++;
  assert.equal(queued.verificationTokenHash, undefined);
  checks++;
  assert.equal(queued.statusTokenHash, undefined);
  checks++;
  const detail = await request(
    `/admin/privacy-requests/${queued.id}`,
    "GET",
    admin.cookie,
  );
  assert.equal(detail.status, 200);
  checks++;
  assert.ok(((await detail.json()) as any).history.length >= 3);
  checks++;
  // An illegal skip (SUBMITTED straight to FULFILLED) is rejected.
  assert.equal(
    (
      await request(`/admin/privacy-requests/${queued.id}`, "PATCH", admin.cookie, {
        status: "FULFILLED",
      })
    ).status,
    409,
  );
  checks++;
  const inReview = await request(
    `/admin/privacy-requests/${queued.id}`,
    "PATCH",
    admin.cookie,
    { status: "IN_REVIEW", note: "TEST ONLY review started" },
  );
  assert.equal(inReview.status, 200);
  checks++;
  assert.equal(((await inReview.json()) as any).request.status, "IN_REVIEW");
  checks++;
  const fulfilled = await request(
    `/admin/privacy-requests/${queued.id}`,
    "PATCH",
    admin.cookie,
    { status: "FULFILLED" },
  );
  assert.equal(fulfilled.status, 200);
  checks++;
  assert.equal(((await fulfilled.json()) as any).request.status, "FULFILLED");
  checks++;
  // A fulfilled request cannot move backwards.
  assert.equal(
    (
      await request(`/admin/privacy-requests/${queued.id}`, "PATCH", admin.cookie, {
        status: "IN_REVIEW",
      })
    ).status,
    409,
  );
  checks++;

  // --- Prompt J Run 2, B7: status token — 7-day TTL, rotation on use,
  // per-token attempt cap, dual-control admin verification ---------------
  const admin2 = await account("ADMIN", 2);
  const b7Email = "b7-requester@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: b7Email,
        type: "ACCESS",
        details: "TEST ONLY B7 status token",
      })
    ).status,
    202,
  );
  checks++;
  const b7Verified = privacyVerificationToken(b7Email);
  const b7Verify = await request(
    `/privacy/requests/${b7Verified.reference}/verify`,
    "POST",
    "",
    { token: b7Verified.token },
  );
  assert.equal(b7Verify.status, 200);
  checks++;
  const b7Token1 = ((await b7Verify.json()) as any).statusToken;
  assert.equal(typeof b7Token1, "string");
  checks++;
  // A status read in the header works — and ROTATES the token.
  const b7Status1 = await request(
    `/privacy/requests/${b7Verified.reference}/status`,
    "GET",
    "",
    undefined,
    { "x-privacy-status-token": b7Token1 },
  );
  assert.equal(b7Status1.status, 200);
  checks++;
  const b7Token2 = ((await b7Status1.json()) as any).statusToken;
  assert.equal(typeof b7Token2, "string");
  checks++;
  assert.notEqual(b7Token2, b7Token1);
  checks++;
  // The old token is dead from here on.
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Verified.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": b7Token1 },
      )
    ).status,
    401,
  );
  checks++;
  // Prompt J Run 4, fix-9 residual: the ?token= form is GONE. A valid
  // token in the query answers 401 — and the token is NOT consumed by
  // the refused read: the same token still works in the header, and
  // rotates there.
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Verified.reference}/status?token=${b7Token2}`,
        "GET",
      )
    ).status,
    401,
  );
  checks++;
  const b7Status2 = await request(
    `/privacy/requests/${b7Verified.reference}/status`,
    "GET",
    "",
    undefined,
    { "x-privacy-status-token": b7Token2 },
  );
  assert.equal(b7Status2.status, 200);
  checks++;
  const b7Token3 = ((await b7Status2.json()) as any).statusToken;
  assert.notEqual(b7Token3, b7Token2);
  checks++;
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Verified.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": b7Token2 },
      )
    ).status,
    401,
  );
  checks++;
  // Per-token attempt cap: 10 wrong guesses against one token value are
  // 401s; the 11th is a 429 (a fresh wrong value gets its own budget).
  const b7Wrong = "1".repeat(64);
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal(
      (
        await request(
          `/privacy/requests/${b7Verified.reference}/status`,
          "GET",
          "",
          undefined,
          { "x-privacy-status-token": b7Wrong },
        )
      ).status,
      401,
    );
    checks++;
  }
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Verified.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": b7Wrong },
      )
    ).status,
    429,
  );
  checks++;
  // The real token still works after the wrong-value cap tripped.
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Verified.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": b7Token3 },
      )
    ).status,
    200,
  );
  checks++;
  // A token issued under the old 90-day TTL stops working 7 days after
  // verification, even though its stored expiry is 30 days out.
  const b7OldEmail = "b7-old-token@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: b7OldEmail,
        type: "ACCESS",
      })
    ).status,
    202,
  );
  checks++;
  const b7Old = privacyVerificationToken(b7OldEmail);
  const b7OldVerify = await request(
    `/privacy/requests/${b7Old.reference}/verify`,
    "POST",
    "",
    { token: b7Old.token },
  );
  assert.equal(b7OldVerify.status, 200);
  checks++;
  const b7OldToken = ((await b7OldVerify.json()) as any).statusToken;
  const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  const thirtyDaysOut = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await db
    .update(privacyRequests)
    .set({
      verificationUsedAt: eightDaysAgo,
      statusTokenExpiresAt: thirtyDaysOut,
    })
    .where(eq(privacyRequests.reference, b7Old.reference));
  assert.equal(
    (
      await request(
        `/privacy/requests/${b7Old.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": b7OldToken },
      )
    ).status,
    401,
  );
  checks++;
  // Dual control: one admin alone cannot verify, even with a note.
  const b7DualEmail = "b7-dual@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: b7DualEmail,
        type: "ACCESS",
      })
    ).status,
    202,
  );
  checks++;
  const [b7DualRow] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.email, b7DualEmail));
  assert.equal(b7DualRow.status, "IDENTITY_PENDING");
  checks++;
  // Confirm with no pending request: rejected.
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${b7DualRow.id}/verify`,
        "POST",
        admin.cookie,
        { note: "TEST ONLY confirm with nothing pending", confirm: true },
      )
    ).status,
    409,
  );
  checks++;
  // Admin 1 requests: 202 pending, still unverified.
  const b7Requested = await request(
    `/admin/privacy-requests/${b7DualRow.id}/verify`,
    "POST",
    admin.cookie,
    { note: "TEST ONLY verified by phone call" },
  );
  assert.equal(b7Requested.status, 202);
  checks++;
  assert.equal(((await b7Requested.json()) as any).status, "VERIFY_PENDING");
  checks++;
  const [b7StillPending] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, b7DualRow.id));
  assert.equal(b7StillPending.status, "IDENTITY_PENDING");
  checks++;
  // The same admin cannot confirm their own request.
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${b7DualRow.id}/verify`,
        "POST",
        admin.cookie,
        { note: "TEST ONLY self-confirm", confirm: true },
      )
    ).status,
    409,
  );
  checks++;
  // A second, different admin confirms: verified.
  const b7Confirmed = await request(
    `/admin/privacy-requests/${b7DualRow.id}/verify`,
    "POST",
    admin2.cookie,
    {
      note: "TEST ONLY confirmed identity from the call notes",
      confirm: true,
    },
  );
  assert.equal(b7Confirmed.status, 200);
  checks++;
  assert.equal(((await b7Confirmed.json()) as any).status, "SUBMITTED");
  checks++;
  const b7Detail = await request(
    `/admin/privacy-requests/${b7DualRow.id}`,
    "GET",
    admin.cookie,
  );
  assert.equal(b7Detail.status, 200);
  checks++;
  const b7History = ((await b7Detail.json()) as any).history;
  assert.ok(
    b7History.some((event: any) => event.action === "VERIFY_REQUESTED"),
  );
  checks++;
  const b7VerifiedEvent = b7History.find(
    (event: any) => event.action === "VERIFIED",
  );
  assert.ok(b7VerifiedEvent);
  checks++;
  assert.equal(b7VerifiedEvent.metadata.dualControl, true);
  checks++;
  assert.equal(b7VerifiedEvent.metadata.requestedBy, admin.user.id);
  checks++;
  assert.equal(b7VerifiedEvent.metadata.confirmedBy, admin2.user.id);
  checks++;

  // --- Prompt J Run 4 (N4): status-token re-issue -------------------------
  // Every status read rotates the bearer, and a verified requester who
  // lost the rotated token had no way back. The re-issue endpoint emails
  // a fresh verification link (same #verify= fragment form, never a query
  // string); verifying with it issues a fresh status token. The endpoint
  // is neutral 202 whether or not the reference exists.
  const n4Email = "n4-requester@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: n4Email,
        type: "ACCESS",
        details: "TEST ONLY N4 re-issue",
      })
    ).status,
    202,
  );
  checks++;
  const n4First = privacyVerificationToken(n4Email);
  const n4Verify = await request(
    `/privacy/requests/${n4First.reference}/verify`,
    "POST",
    "",
    { token: n4First.token },
  );
  assert.equal(n4Verify.status, 200);
  checks++;
  const n4Token1 = ((await n4Verify.json()) as any).statusToken;
  // One header read rotates the token to n4Token2 — which is then "lost".
  const n4Status1 = await request(
    `/privacy/requests/${n4First.reference}/status`,
    "GET",
    "",
    undefined,
    { "x-privacy-status-token": n4Token1 },
  );
  assert.equal(n4Status1.status, 200);
  checks++;
  const n4Token2 = ((await n4Status1.json()) as any).statusToken;
  assert.notEqual(n4Token2, n4Token1);
  checks++;
  // Re-issue is neutral: the real reference and an unknown one answer
  // exactly alike (202), so the endpoint cannot probe for references.
  assert.equal(
    (
      await request(
        `/privacy/requests/${n4First.reference}/status/reissue`,
        "POST",
        "",
      )
    ).status,
    202,
  );
  checks++;
  assert.equal(
    (
      await request(
        "/privacy/requests/PRV-0000-UNKNOWN123/status/reissue",
        "POST",
        "",
      )
    ).status,
    202,
  );
  checks++;
  // The fresh verification link re-issues the status token: verifying
  // with it answers like a normal verify, with a fresh status token,
  // and the history shows STATUS_TOKEN_REISSUED — the request itself
  // stays SUBMITTED.
  const n4Fresh = privacyVerificationToken(n4Email);
  assert.equal(n4Fresh.reference, n4First.reference);
  checks++;
  const n4Reverify = await request(
    `/privacy/requests/${n4Fresh.reference}/verify`,
    "POST",
    "",
    { token: n4Fresh.token },
  );
  assert.equal(n4Reverify.status, 200);
  checks++;
  const n4Reverified = (await n4Reverify.json()) as any;
  assert.equal(n4Reverified.status, "SUBMITTED");
  checks++;
  assert.equal(typeof n4Reverified.statusToken, "string");
  checks++;
  assert.notEqual(n4Reverified.statusToken, n4Token2);
  checks++;
  assert.ok(
    n4Reverified.history.some(
      (event: any) => event.action === "STATUS_TOKEN_REISSUED",
    ),
  );
  checks++;
  // The re-issued token works; the lost one is dead.
  assert.equal(
    (
      await request(
        `/privacy/requests/${n4First.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": n4Reverified.statusToken },
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/privacy/requests/${n4First.reference}/status`,
        "GET",
        "",
        undefined,
        { "x-privacy-status-token": n4Token2 },
      )
    ).status,
    401,
  );
  checks++;

  // --- Prompt J Run 4, boundary-(c): dual-control request expiry --------
  // A VERIFY_REQUESTED event older than 72h is stale: a different admin
  // cannot confirm it any more, the requester must ask again — and the
  // expiry itself is on the trail. A fresh request still confirms.
  const ttlEmail = "run4-dual-ttl@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: ttlEmail,
        type: "ACCESS",
      })
    ).status,
    202,
  );
  checks++;
  const [ttlRow] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.email, ttlEmail));
  assert.equal(ttlRow.status, "IDENTITY_PENDING");
  checks++;
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${ttlRow.id}/verify`,
        "POST",
        admin.cookie,
        { note: "TEST ONLY stale dual-control request" },
      )
    ).status,
    202,
  );
  checks++;
  const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000);
  await db
    .update(privacyRequestEvents)
    .set({ createdAt: fourDaysAgo })
    .where(
      and(
        eq(privacyRequestEvents.requestId, ttlRow.id),
        eq(privacyRequestEvents.action, "VERIFY_REQUESTED"),
      ),
    );
  const ttlExpired = await request(
    `/admin/privacy-requests/${ttlRow.id}/verify`,
    "POST",
    admin2.cookie,
    { note: "TEST ONLY stale confirm", confirm: true },
  );
  assert.equal(ttlExpired.status, 410);
  checks++;
  assert.equal(
    ((await ttlExpired.json()) as any).code,
    "VERIFY_REQUEST_EXPIRED",
  );
  checks++;
  const [ttlStillPending] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, ttlRow.id));
  assert.equal(ttlStillPending.status, "IDENTITY_PENDING");
  checks++;
  const ttlDetail = await request(
    `/admin/privacy-requests/${ttlRow.id}`,
    "GET",
    admin.cookie,
  );
  assert.equal(ttlDetail.status, 200);
  checks++;
  assert.ok(
    ((await ttlDetail.json()) as any).history.some(
      (event: any) => event.action === "VERIFY_REQUEST_EXPIRED",
    ),
  );
  checks++;
  // Re-request, then confirm: the fresh request confirms normally.
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${ttlRow.id}/verify`,
        "POST",
        admin.cookie,
        { note: "TEST ONLY fresh dual-control request" },
      )
    ).status,
    202,
  );
  checks++;
  const ttlConfirmed = await request(
    `/admin/privacy-requests/${ttlRow.id}/verify`,
    "POST",
    admin2.cookie,
    { note: "TEST ONLY fresh confirm", confirm: true },
  );
  assert.equal(ttlConfirmed.status, 200);
  checks++;
  assert.equal(((await ttlConfirmed.json()) as any).status, "SUBMITTED");
  checks++;

  // --- Prompt J Run 4 (H3-1): server-side analytics consent -------------
  // GA4 consent had no withdrawal path — localStorage only, no server
  // record, privacy page silent. Anonymous visitors are recorded in
  // audit_logs keyed by their browser visitor id; signed-in visitors in
  // the consent ledger (ACCOUNT + ANALYTICS), which the existing
  // withdrawal API then covers.
  const visitorId = randomUUID();
  const noChoice = await request(
    `/privacy/consent/analytics?visitorId=${visitorId}`,
    "GET",
  );
  assert.equal(noChoice.status, 200);
  checks++;
  assert.equal(((await noChoice.json()) as any).choice, null);
  checks++;
  const grant = await request("/privacy/consent/analytics", "POST", "", {
    visitorId,
    choice: "granted",
  });
  assert.equal(grant.status, 201);
  checks++;
  assert.equal(((await grant.json()) as any).source, "server");
  checks++;
  // Signed-cookie binding (2026-12-21): the grant sets an httpOnly
  // cookie; only the browser holding it can read/flip the record.
  const visitorCookie = grant.headers
    .get("set-cookie")!
    .split(";")[0];
  assert.match(visitorCookie, /^nirmaq_analytics_visitor=/);
  checks++;
  const granted = await request(
    `/privacy/consent/analytics?visitorId=${visitorId}`,
    "GET",
    visitorCookie,
  );
  assert.equal(((await granted.json()) as any).choice, "granted");
  checks++;
  const unboundRead = await request(
    `/privacy/consent/analytics?visitorId=${visitorId}`,
    "GET",
  );
  assert.equal(((await unboundRead.json()) as any).choice, null);
  checks++;
  assert.equal(
    (
      await request("/privacy/consent/analytics", "POST", "", {
        visitorId,
        choice: "denied",
      })
    ).status,
    403,
    "a bound record cannot be flipped without the cookie",
  );
  checks++;
  // Withdrawal (denied) overwrites the grant server-side; a bad visitor
  // id is a 400.
  const denied = await request(
    "/privacy/consent/analytics",
    "POST",
    visitorCookie,
    {
      visitorId,
      choice: "denied",
    },
  );
  assert.equal(denied.status, 201);
  checks++;
  const deniedRead = await request(
    `/privacy/consent/analytics?visitorId=${visitorId}`,
    "GET",
    visitorCookie,
  );
  assert.equal(((await deniedRead.json()) as any).choice, "denied");
  checks++;
  assert.equal(
    (
      await request(
        "/privacy/consent/analytics?visitorId=not-a-uuid",
        "GET",
      )
    ).status,
    400,
  );
  checks++;
  // Signed-in: the ledger is the record, and withdrawing it through the
  // existing consent API flips the server-side choice to denied.
  const ledgerVisitor = randomUUID();
  const ledgerGrant = await request(
    "/privacy/consent/analytics",
    "POST",
    society.cookie,
    { visitorId: ledgerVisitor, choice: "granted" },
  );
  assert.equal(ledgerGrant.status, 201);
  checks++;
  assert.equal(((await ledgerGrant.json()) as any).source, "ledger");
  checks++;
  const ledgerRead = await request(
    `/privacy/consent/analytics?visitorId=${ledgerVisitor}`,
    "GET",
    society.cookie,
  );
  const ledgerBody = (await ledgerRead.json()) as any;
  assert.equal(ledgerBody.choice, "granted");
  checks++;
  assert.equal(ledgerBody.source, "ledger");
  checks++;
  const ledgerWithdraw = await request(
    "/privacy/consent/withdraw",
    "POST",
    society.cookie,
    {
      subjectType: "ACCOUNT",
      subjectId: society.user.id,
      purpose: "ANALYTICS",
    },
  );
  assert.equal(ledgerWithdraw.status, 201);
  checks++;
  const afterWithdraw = await request(
    `/privacy/consent/analytics?visitorId=${ledgerVisitor}`,
    "GET",
    society.cookie,
  );
  assert.equal(((await afterWithdraw.json()) as any).choice, "denied");
  checks++;

  // --- H2: re-registering an unverified email replaces nothing -------
  // The pending account's password/role/name/org are untouched; the
  // only effect is re-sending the existing verification code to the
  // inbox (here suppressed by the 60s cooldown), with the same neutral
  // 202. Forgot-password still sends a re-verification code instead of
  // a reset link for an unverified account.
  const registrationTestToken = {
    "x-renova-registration-test": "TEST-ONLY-local-registration",
  };
  const squatEmail = "n1-squat@example.invalid";
  const squatRegister = await request(
    "/auth/register",
    "POST",
    "",
    {
      email: squatEmail,
      password: "correct-horse-42",
      displayName: "TEST ONLY squatter",
      participantType: "PMC",
      organizationName: "TEST ONLY n1",
      ageAttestation: true,
    },
    registrationTestToken,
  );
  assert.equal(squatRegister.status, 202);
  checks++;
  const [squattedUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, squatEmail));
  assert.ok(squattedUser && squattedUser.emailVerifiedAt === null);
  checks++;
  const reclaimRegister = await request(
    "/auth/register",
    "POST",
    "",
    {
      email: squatEmail,
      password: "battery-staple-42",
      displayName: "TEST ONLY victim",
      participantType: "PMC",
      organizationName: "TEST ONLY n1",
      ageAttestation: true,
    },
    registrationTestToken,
  );
  assert.equal(reclaimRegister.status, 202);
  checks++;
  const [reclaimedUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, squatEmail));
  assert.ok(reclaimedUser);
  checks++;
  assert.equal(reclaimedUser.id, squattedUser.id);
  checks++;
  assert.equal(reclaimedUser.displayName, squattedUser.displayName);
  checks++;
  assert.equal(reclaimedUser.role, squattedUser.role);
  checks++;
  assert.equal(reclaimedUser.passwordHash, squattedUser.passwordHash);
  checks++;
  // Only the inbox owner can verify the code; the originally-set
  // password is the one that signs in, not the re-submitted one.
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: squatEmail,
        otp: emailOtp(squatEmail),
      })
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request("/auth/login", "POST", "", {
        email: squatEmail,
        password: "battery-staple-42",
      })
    ).status,
    401,
  );
  checks++;
  assert.equal(
    (
      await request("/auth/login", "POST", "", {
        email: squatEmail,
        password: "correct-horse-42",
      })
    ).status,
    200,
  );
  checks++;
  // Forgot-password for an unverified account: 202, and a fresh
  // re-verification code is emailed (not a reset link). The resend has
  // a 60s cooldown, so the registration token is aged past it first.
  const fpEmail = "n1-forgot@example.invalid";
  assert.equal(
    (
      await request(
        "/auth/register",
        "POST",
        "",
        {
          email: fpEmail,
          password: "fp-password-test",
          displayName: "TEST ONLY fp",
          participantType: "PMC",
          organizationName: "TEST ONLY n1",
          ageAttestation: true,
        },
        registrationTestToken,
      )
    ).status,
    202,
  );
  checks++;
  const [fpUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, fpEmail));
  await db
    .update(authTokens)
    .set({ createdAt: new Date(Date.now() - 2 * 60 * 1000) })
    .where(eq(authTokens.userId, fpUser.id));
  const otpEmailCount = () =>
    sent.filter(
      (row) =>
        row.to.includes(fpEmail) && /verification code is \d{6}/.test(row.text),
    ).length;
  const otpBefore = otpEmailCount();
  assert.equal(
    (await request("/auth/forgot-password", "POST", "", { email: fpEmail }))
      .status,
    202,
  );
  checks++;
  assert.equal(
    otpEmailCount(),
    otpBefore + 1,
    "forgot-password sends a re-verification code for an unverified account",
  );
  checks++;
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: fpEmail,
        otp: emailOtp(fpEmail),
      })
    ).status,
    200,
  );
  checks++;

  // --- Security audit 2026-12-21 (H1): per-token OTP attempt cap -------
  // Five wrong guesses invalidate the code (superseding the Run 4 N2
  // behaviour); the owner recovers through the rate-limited resend
  // path, which rotates a fresh code.
  const n2Email = "n2-otp@example.invalid";
  assert.equal(
    (
      await request(
        "/auth/register",
        "POST",
        "",
        {
          email: n2Email,
          password: "n2-password-test",
          displayName: "TEST ONLY n2",
          participantType: "PMC",
          organizationName: "TEST ONLY n2",
          ageAttestation: true,
        },
        registrationTestToken,
      )
    ).status,
    202,
  );
  checks++;
  const liveOtp = emailOtp(n2Email);
  const wrongOtp = liveOtp === "000000" ? "000001" : "000000";
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(
      (
        await request("/auth/verify-email", "POST", "", {
          email: n2Email,
          otp: wrongOtp,
        })
      ).status,
      400,
      `wrong OTP guess ${attempt + 1} of 5`,
    );
    checks++;
  }
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: n2Email,
        otp: liveOtp,
      })
    ).status,
    400,
    "the code is invalidated after five wrong guesses (H1 cap)",
  );
  checks++;
  const [n2User] = await db
    .select()
    .from(users)
    .where(eq(users.email, n2Email));
  await db
    .update(authTokens)
    .set({ createdAt: new Date(Date.now() - 2 * 60 * 1000) })
    .where(eq(authTokens.userId, n2User.id));
  assert.equal(
    (
      await request("/auth/resend-verification", "POST", "", {
        email: n2Email,
      })
    ).status,
    202,
  );
  checks++;
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: n2Email,
        otp: emailOtp(n2Email),
      })
    ).status,
    200,
    "a fresh code from resend verifies after the cap",
  );
  checks++;

  // --- Holds block fulfilment ---------------------------------------------
  const heldEmail = "privacy-held@example.invalid";
  assert.equal(
    (
      await request("/privacy/requests", "POST", "", {
        email: heldEmail,
        type: "DELETION",
      })
    ).status,
    202,
  );
  checks++;
  const held = privacyVerificationToken(heldEmail);
  assert.equal(
    (
      await request(`/privacy/requests/${held.reference}/verify`, "POST", "", {
        token: held.token,
      })
    ).status,
    200,
  );
  checks++;
  const [heldRow] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.reference, held.reference));
  const hold = await request(
    `/admin/privacy-requests/${heldRow.id}`,
    "PATCH",
    admin.cookie,
    { holdReason: "TEST ONLY legal review pending" },
  );
  assert.equal(hold.status, 200);
  checks++;
  assert.equal(((await hold.json()) as any).request.underHold, true);
  checks++;
  const inReviewHeld = await request(
    `/admin/privacy-requests/${heldRow.id}`,
    "PATCH",
    admin.cookie,
    { status: "IN_REVIEW" },
  );
  assert.equal(inReviewHeld.status, 200);
  checks++;
  assert.equal(
    (
      await request(`/admin/privacy-requests/${heldRow.id}`, "PATCH", admin.cookie, {
        status: "FULFILLED",
      })
    ).status,
    409,
  );
  checks++;
  const released = await request(
    `/admin/privacy-requests/${heldRow.id}`,
    "PATCH",
    admin.cookie,
    { holdReleased: true },
  );
  assert.equal(released.status, 200);
  checks++;
  assert.equal(((await released.json()) as any).request.underHold, false);
  checks++;
  assert.equal(
    (
      await request(`/admin/privacy-requests/${heldRow.id}`, "PATCH", admin.cookie, {
        status: "FULFILLED",
      })
    ).status,
    200,
  );
  checks++;

  // --- Prompt K Task 2a: every request type files, duplicates return the
  // same reference ---------------------------------------------------------
  const promptKEmail = "prompt-k-requester@example.invalid";
  for (const type of ["CORRECTION", "DELETION"]) {
    const filed = await request("/privacy/requests", "POST", "", {
      email: promptKEmail,
      type,
      details: "TEST ONLY prompt K request",
    });
    assert.equal(filed.status, 202);
    checks++;
    const filedBody = (await filed.json()) as any;
    assert.equal(filedBody.status, "IDENTITY_PENDING");
    checks++;
    assert.match(filedBody.reference, /^PRV-\d{4}-[0-9A-Z]{10}$/);
    checks++;
  }
  const deletionRows = (
    await db
      .select()
      .from(privacyRequests)
      .where(eq(privacyRequests.email, promptKEmail))
  ).filter((row) => row.type === "DELETION");
  assert.equal(deletionRows.length, 1);
  checks++;
  const deletionReference = deletionRows[0].reference;
  const duplicateDeletion = await request("/privacy/requests", "POST", "", {
    email: promptKEmail,
    type: "DELETION",
  });
  assert.equal(duplicateDeletion.status, 202);
  checks++;
  assert.equal(((await duplicateDeletion.json()) as any).reference, null);
  checks++;

  // --- Prompt K Task 2b: "Delete my account" files a DELETION request and
  // deletes nothing — no user/org rows removed, no session invalidated ----
  const usersBefore = (await db.select().from(users)).length;
  const orgsBefore = (await db.select().from(organizations)).length;
  const membersBefore = (await db.select().from(organizationMembers)).length;
  const sessionsBefore = (await db.select().from(authSessions)).length;
  const deleteMine = await request(
    "/privacy/requests",
    "POST",
    society.cookie,
    {
      email: society.user.email,
      type: "DELETION",
      details: "TEST ONLY delete my account",
    },
  );
  assert.equal(deleteMine.status, 202);
  checks++;
  const deleteMineBody = (await deleteMine.json()) as any;
  assert.equal(deleteMineBody.status, "SUBMITTED");
  checks++;
  assert.match(deleteMineBody.reference, /^PRV-\d{4}-[0-9A-Z]{10}$/);
  checks++;
  assert.equal((await db.select().from(users)).length, usersBefore);
  checks++;
  assert.equal((await db.select().from(organizations)).length, orgsBefore);
  checks++;
  assert.equal(
    (await db.select().from(organizationMembers)).length,
    membersBefore,
  );
  checks++;
  assert.equal((await db.select().from(authSessions)).length, sessionsBefore);
  checks++;
  // The account stays usable: the same session still authenticates.
  assert.equal((await request("/auth/me", "GET", society.cookie)).status, 200);
  checks++;
  const [deleteMineRow] = await db
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.reference, deleteMineBody.reference));
  assert.equal(deleteMineRow.type, "DELETION");
  checks++;
  assert.equal(deleteMineRow.requesterUserId, society.user.id);
  checks++;

  // --- Prompt K Task 2d: the admin queue view's API — non-admin blocked,
  // hold + decision through the existing PATCH route -----------------------
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${deleteMineRow.id}`,
        "PATCH",
        society.cookie,
        { status: "IN_REVIEW" },
      )
    ).status,
    403,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/privacy-requests/${deleteMineRow.id}`,
        "PATCH",
        "",
        { status: "IN_REVIEW" },
      )
    ).status,
    401,
  );
  checks++;
  const queueReview = await request(
    `/admin/privacy-requests/${deleteMineRow.id}`,
    "PATCH",
    admin.cookie,
    { status: "IN_REVIEW", note: "TEST ONLY prompt K review started" },
  );
  assert.equal(queueReview.status, 200);
  checks++;
  assert.equal(((await queueReview.json()) as any).request.status, "IN_REVIEW");
  checks++;
  const queueHold = await request(
    `/admin/privacy-requests/${deleteMineRow.id}`,
    "PATCH",
    admin.cookie,
    { holdReason: "TEST ONLY legal review pending" },
  );
  assert.equal(queueHold.status, 200);
  checks++;
  assert.equal(((await queueHold.json()) as any).request.underHold, true);
  checks++;
  const queueDetail = await request(
    `/admin/privacy-requests/${deleteMineRow.id}`,
    "GET",
    admin.cookie,
  );
  assert.equal(queueDetail.status, 200);
  checks++;
  const queueDetailBody = (await queueDetail.json()) as any;
  assert.equal(
    queueDetailBody.request.holdReason,
    "TEST ONLY legal review pending",
  );
  checks++;
  assert.ok(
    queueDetailBody.history.some(
      (event: any) => event.action === "HOLD_APPLIED",
    ),
  );
  checks++;
  assert.ok(
    queueDetailBody.history.some(
      (event: any) => event.action === "STATUS_CHANGED",
    ),
  );
  checks++;
  const queueDecision = await request(
    `/admin/privacy-requests/${deleteMineRow.id}`,
    "PATCH",
    admin.cookie,
    { status: "REJECTED", note: "TEST ONLY prompt K decision recorded" },
  );
  assert.equal(queueDecision.status, 200);
  checks++;
  assert.equal(
    ((await queueDecision.json()) as any).request.status,
    "REJECTED",
  );
  checks++;
  const queueClosed = await request(
    `/admin/privacy-requests/${deleteMineRow.id}`,
    "PATCH",
    admin.cookie,
    { status: "CLOSED" },
  );
  assert.equal(queueClosed.status, 200);
  checks++;
  assert.equal(((await queueClosed.json()) as any).request.status, "CLOSED");
  checks++;

  // --- 18+ attestation: required at registration -------------------------
  const attestationEmail = "privacy-attestation@example.invalid";
  assert.equal(
    (
      await request(
        "/auth/register",
        "POST",
        "",
        {
          email: attestationEmail,
          password: "test-password-valid",
          displayName: "TEST ONLY attestation",
          participantType: "PMC",
          organizationName: "TEST ONLY attestation",
        },
        { "x-renova-registration-test": "TEST-ONLY-local-registration" },
      )
    ).status,
    400,
  );
  checks++;
  assert.equal(
    (
      await request(
        "/auth/register",
        "POST",
        "",
        {
          email: attestationEmail,
          password: "test-password-valid",
          displayName: "TEST ONLY attestation",
          participantType: "PMC",
          organizationName: "TEST ONLY attestation",
          ageAttestation: true,
        },
        { "x-renova-registration-test": "TEST-ONLY-local-registration" },
      )
    ).status,
    202,
  );
  checks++;
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: attestationEmail,
        otp: emailOtp(attestationEmail),
      })
    ).status,
    200,
  );
  checks++;
  const attestationLogin = await request("/auth/login", "POST", "", {
    email: attestationEmail,
    password: "test-password-valid",
  });
  assert.equal(attestationLogin.status, 200);
  checks++;
  const attestationCookie = attestationLogin.headers
    .get("set-cookie")!
    .split(";")[0];
  const attestations = await request(
    "/auth/attestations/me",
    "GET",
    attestationCookie,
  );
  assert.equal(attestations.status, 200);
  checks++;
  const attestationBody = (await attestations.json()) as any;
  assert.equal(attestationBody.attestations.length, 1);
  checks++;
  assert.equal(attestationBody.attestations[0].type, "AGE_18_PLUS");
  checks++;
  assert.equal(attestationBody.attestations[0].version, "v1");
  checks++;
  assert.equal(attestationBody.attestations[0].source, "REGISTRATION");
  checks++;
  const [attestedUser] = await db
    .select()
    .from(users)
    .where(eq(users.email, attestationEmail));
  assert.ok(attestedUser);
  checks++;
  const attestationRows = await db
    .select()
    .from(userAttestations)
    .where(eq(userAttestations.userId, attestedUser.id));
  assert.equal(attestationRows.length, 1);
  checks++;
  assert.equal(attestationRows[0].attestationType, "AGE_18_PLUS");
  checks++;
  assert.equal(attestationRows[0].attestationVersion, "v1");
  checks++;
  assert.equal(attestationRows[0].source, "REGISTRATION");
  checks++;
  // An authenticated requester asking about their own email is verified by
  // session — no email round-trip.
  const selfRequest = await request(
    "/privacy/requests",
    "POST",
    attestationCookie,
    { email: attestationEmail, type: "CORRECTION" },
  );
  assert.equal(selfRequest.status, 202);
  checks++;
  assert.equal(((await selfRequest.json()) as any).status, "SUBMITTED");
  checks++;
  const mine = await request("/privacy/requests/me", "GET", attestationCookie);
  assert.equal(mine.status, 200);
  checks++;
  assert.ok(
    ((await mine.json()) as any).requests.some(
      (row: any) => row.email === attestationEmail && row.type === "CORRECTION",
    ),
  );
  checks++;
  // Logout invalidates the session created by the attested registration.
  assert.equal(
    (await request("/auth/logout", "POST", attestationCookie, {})).status,
    204,
  );
  checks++;
  assert.equal((await request("/auth/me", "GET", attestationCookie)).status, 401);
  checks++;

  // --- Prompt J Run 2, F7: consent withdrawal API ------------------------
  // The society files a second enquiry under their own email, so they own
  // its consent record.
  const f7EnquiryResponse = await request("/enquiries", "POST", "", {
    ...enquiryBody,
    email: society.user.email,
    message: "TEST ONLY enquiry for consent withdrawal",
    consent: true,
  });
  assert.equal(f7EnquiryResponse.status, 201);
  checks++;
  const f7EnquiryReference = ((await f7EnquiryResponse.json()) as any)
    .reference;
  const [f7Enquiry] = await db
    .select()
    .from(enquiries)
    .where(eq(enquiries.reference, f7EnquiryReference));
  assert.ok(f7Enquiry);
  checks++;
  const f7WithdrawBody = {
    subjectType: "ENQUIRY",
    subjectId: f7Enquiry.id,
  };
  // Unauthenticated withdrawal is refused; an unknown purpose is a 400
  // (MARKETING itself became a real purpose with the society form,
  // 23 Dec 2026, so the unknown example is a made-up variant);
  // a non-owner (here the admin, whose email does not match the enquiry)
  // learns nothing — 404 either way.
  assert.equal(
    (await request("/privacy/consent/withdraw", "POST", "", f7WithdrawBody))
      .status,
    401,
  );
  checks++;
  assert.equal(
    (
      await request("/privacy/consent/withdraw", "POST", society.cookie, {
        ...f7WithdrawBody,
        purpose: "MARKETING_BLASTS",
      })
    ).status,
    400,
  );
  checks++;
  assert.equal(
    (
      await request(
        "/privacy/consent/withdraw",
        "POST",
        admin.cookie,
        f7WithdrawBody,
      )
    ).status,
    404,
  );
  checks++;
  const usersBeforeWithdraw = (await db.select().from(users)).length;
  const sessionsBeforeWithdraw = (await db.select().from(authSessions)).length;
  const f7Withdraw = await request(
    "/privacy/consent/withdraw",
    "POST",
    society.cookie,
    { ...f7WithdrawBody, reason: "TEST ONLY no longer wants follow-up" },
  );
  assert.equal(f7Withdraw.status, 201);
  checks++;
  const f7Withdrawn = (await f7Withdraw.json()) as any;
  assert.equal(f7Withdrawn.event.action, "WITHDRAWN");
  checks++;
  assert.equal(f7Withdrawn.event.subjectId, f7Enquiry.id);
  checks++;
  assert.match(f7Withdrawn.message, /Nothing was deleted/);
  checks++;
  // Append-only: GIVEN is still there, WITHDRAWN is the latest — and the
  // withdrawal deleted nothing: enquiry, users and sessions all intact.
  const f7Events = (
    await db
      .select()
      .from(privacyConsentEvents)
      .where(eq(privacyConsentEvents.subjectId, f7Enquiry.id))
  ).sort(
    (a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  );
  assert.equal(f7Events.length, 2);
  checks++;
  assert.equal(f7Events[0].action, "GIVEN");
  checks++;
  assert.equal(f7Events[1].action, "WITHDRAWN");
  checks++;
  assert.equal(
    (await db.select().from(enquiries).where(eq(enquiries.id, f7Enquiry.id)))
      .length,
    1,
  );
  checks++;
  assert.equal((await db.select().from(users)).length, usersBeforeWithdraw);
  checks++;
  assert.equal(
    (await db.select().from(authSessions)).length,
    sessionsBeforeWithdraw,
  );
  checks++;
  // A second withdrawal is a 409 — consent is already withdrawn.
  assert.equal(
    (
      await request(
        "/privacy/consent/withdraw",
        "POST",
        society.cookie,
        f7WithdrawBody,
      )
    ).status,
    409,
  );
  checks++;
  // The subject sees their own history; the admin sees the withdrawal in
  // the per-enquiry consent view and in the consent-events queue.
  const f7Mine = await request("/privacy/consent/me", "GET", society.cookie);
  assert.equal(f7Mine.status, 200);
  checks++;
  assert.ok(
    ((await f7Mine.json()) as any).consentEvents.some(
      (event: any) =>
        event.subjectId === f7Enquiry.id && event.action === "WITHDRAWN",
    ),
  );
  checks++;
  const f7AdminView = await request(
    `/admin/enquiries/${f7Enquiry.id}/consent`,
    "GET",
    admin.cookie,
  );
  assert.equal(f7AdminView.status, 200);
  checks++;
  assert.ok(
    ((await f7AdminView.json()) as any).consentEvents.some(
      (event: any) => event.action === "WITHDRAWN",
    ),
  );
  checks++;
  const f7Queue = await request(
    "/admin/consent-events?action=WITHDRAWN",
    "GET",
    admin.cookie,
  );
  assert.equal(f7Queue.status, 200);
  checks++;
  assert.ok(
    ((await f7Queue.json()) as any).consentEvents.some(
      (event: any) =>
        event.subjectId === f7Enquiry.id && event.action === "WITHDRAWN",
    ),
  );
  checks++;
  assert.equal(
    (
      await request(
        "/admin/consent-events?action=WITHDRAWN",
        "GET",
        society.cookie,
      )
    ).status,
    403,
  );
  checks++;
  assert.equal(
    (await request("/admin/consent-events", "GET")).status,
    401,
  );
  checks++;
  // ACCOUNT withdrawal: no consent on record is a 409; with a GIVEN
  // account event on record (seeded here — no writer creates one yet),
  // the owner can withdraw it.
  assert.equal(
    (
      await request("/privacy/consent/withdraw", "POST", society.cookie, {
        subjectType: "ACCOUNT",
        subjectId: society.user.id,
      })
    ).status,
    409,
  );
  checks++;
  await db.insert(privacyConsentEvents).values({
    subjectType: "ACCOUNT",
    subjectId: society.user.id,
    email: society.user.email,
    purpose: "ENQUIRY_RESPONSE",
    consentVersion: "v1",
    action: "GIVEN",
    actor: "SUBJECT",
    metadata: { source: "TEST ONLY seed" },
  });
  const f7AccountWithdraw = await request(
    "/privacy/consent/withdraw",
    "POST",
    society.cookie,
    { subjectType: "ACCOUNT", subjectId: society.user.id },
  );
  assert.equal(f7AccountWithdraw.status, 201);
  checks++;
  assert.equal(
    ((await f7AccountWithdraw.json()) as any).event.action,
    "WITHDRAWN",
  );
  checks++;

  // --- Retention policies + dry-run (read-only — nothing is deleted) -------
  assert.equal(
    (await request("/admin/retention/dry-run", "GET", society.cookie)).status,
    403,
  );
  checks++;
  const policy = await request("/admin/retention/policies", "POST", admin.cookie, {
    dataCategory: "PRIVACY_REQUEST",
    retentionDays: 30,
    description: "TEST ONLY retention policy",
  });
  assert.equal(policy.status, 201);
  checks++;
  assert.equal(
    (
      await request("/admin/retention/policies", "POST", admin.cookie, {
        dataCategory: "PRIVACY_REQUEST",
        retentionDays: 90,
      })
    ).status,
    409,
  );
  checks++;
  const policies = await request("/admin/retention/policies", "GET", admin.cookie);
  assert.equal(policies.status, 200);
  checks++;
  const policiesBody = (await policies.json()) as any;
  assert.ok(
    policiesBody.policies.some(
      (row: any) =>
        row.dataCategory === "PRIVACY_REQUEST" && row.retentionDays === 30,
    ),
  );
  checks++;
  // Prompt J Run 4, B8 residual: the last uncapped list endpoint is now
  // capped at 100 — no list endpoint returns an unbounded payload.
  assert.ok(
    Array.isArray(policiesBody.policies) && policiesBody.policies.length <= 100,
  );
  checks++;
  const dryRun = await request("/admin/retention/dry-run", "GET", admin.cookie);
  assert.equal(dryRun.status, 200);
  checks++;
  const dryRunBody = (await dryRun.json()) as any;
  assert.equal(dryRunBody.deletedRows, 0);
  checks++;
  const privacyCategory = dryRunBody.categories.find(
    (row: any) => row.category === "PRIVACY_REQUEST",
  );
  assert.ok(privacyCategory);
  checks++;
  assert.equal(privacyCategory.policy.retentionDays, 30);
  checks++;
  assert.equal(privacyCategory.eligibleRows, 0);
  checks++;
  assert.ok(
    dryRunBody.categories.some(
      (row: any) =>
        row.category === "ENQUIRY" && row.note.includes("No active retention policy"),
    ),
  );
  checks++;

  console.log(`privacy integration checks passed: ${checks}`);
} finally {
  globalThis.fetch = nativeFetch;
  server.close();
  if (previousOtpSecret === undefined) delete process.env.RENOVA_AUTH_TOKEN_SECRET;
  else process.env.RENOVA_AUTH_TOKEN_SECRET = previousOtpSecret;
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
  for (const key of [
    "RENOVA_EMAIL_PROVIDER",
    "RESEND_API_KEY",
    "RENOVA_APP_URL",
    "RENOVA_EMAIL_FROM",
    "RENOVA_REGISTRATION_TEST_TOKEN",
  ])
    delete process.env[key];
  await engine.close();
}
