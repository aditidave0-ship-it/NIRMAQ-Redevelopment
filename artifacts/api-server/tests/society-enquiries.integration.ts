import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import express, { type ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import { eq } from "drizzle-orm";
import {
  engine,
  db,
  users,
  authSessions,
  enquiries,
  enquiryEmailJobs,
  privacyConsentEvents,
  auditLogs,
  societyEnquiryDetails,
  societyEnquiryDocuments,
} from "./database";
import societyEnquiriesRouter from "../src/routes/society-enquiries";
import { putCalls, resetPutCalls } from "./blob-stub";

// Society feasibility form integration suite: PGlite with the canonical
// journal + provisional 0010 (privacy) + provisional 0011 (society
// enquiry) applied, the real router, and the in-memory Blob stub. No
// real database, Blob store or email provider is touched.

process.env.BLOB_READ_WRITE_TOKEN = "TEST-ONLY-blob-token";
process.env.CORS_ORIGINS = "https://nirmaq.in";
delete process.env.RENOVA_EMAIL_PROVIDER;
delete process.env.RESEND_API_KEY;
delete process.env.RENOVA_ADMIN_ENQUIRY_EMAIL;

const journal = JSON.parse(
  await readFile("../../lib/db/drizzle/meta/_journal.json", "utf8"),
);
for (const entry of journal.entries)
  await engine.exec(
    await readFile(`../../lib/db/drizzle/${entry.tag}.sql`, "utf8"),
  );
await engine.exec(
  await readFile(
    "../../lib/db/drizzle/provisional/0010_privacy_phase_b.sql",
    "utf8",
  ),
);
await engine.exec(
  await readFile(
    "../../lib/db/drizzle/provisional/0011_society_enquiry.sql",
    "utf8",
  ),
);

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "256kb", strict: true }), cookieParser());
app.use("/api", societyEnquiriesRouter);
const testErrors: ErrorRequestHandler = (error, _request, response, _next) => {
  response
    .status(error.name === "ZodError" ? 400 : (error.status ?? 500))
    .json({ error: error.message ?? "Test request rejected" });
};
app.use(testErrors);
const server = createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert.ok(address && typeof address !== "string");
const origin = `http://127.0.0.1:${address.port}`;

let checks = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  checks++;
}

async function sessionCookie(role: "ADMIN" | "SOCIETY", n: number) {
  const [user] = await db
    .insert(users)
    .values({
      email: `test-society-${role.toLowerCase()}-${n}@example.invalid`,
      displayName: `TEST ONLY ${role} ${n}`,
      role,
      passwordHash: "TEST-ONLY-not-a-real-hash",
      emailVerifiedAt: new Date(),
    })
    .returning();
  const rawToken = randomBytes(32).toString("base64url");
  await db.insert(authSessions).values({
    userId: user.id,
    tokenHash: createHash("sha256").update(rawToken).digest("hex"),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  });
  return `renova_session=${rawToken}`;
}
const adminCookie = await sessionCookie("ADMIN", 1);
const societyCookie = await sessionCookie("SOCIETY", 1);

const baseSubmission = {
  societyName: "TEST ONLY Example Cooperative Housing Society",
  ctsNumber: "CTS 1234",
  districtCode: "483",
  talukaCode: "7179",
  villageLocality: "Andheri West",
  address: "TEST ONLY Example Road, Andheri West, Mumbai",
  googleLocation: "https://maps.app.goo.gl/test-only",
  plotAreaSqm: 2500.5,
  roadWidth: { kind: "preset", metres: 13 },
  buildingAgeYears: 42,
  residentialMembers: 80,
  commercialMembers: 4,
  residentialCarpetSqft: 52000,
  commercialCarpetSqft: 3000,
  remarks: "TEST ONLY please guide us on redevelopment.",
  contactName: "TEST ONLY Secretary",
  phone: "+91 98765 43210",
  consent: true,
  marketingConsent: true,
  website: "",
};

async function postSociety(
  body: unknown,
  headers: Record<string, string> = {},
) {
  return fetch(`${origin}/api/society-enquiries`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

try {
  // --- Validation and abuse guards -------------------------------------
  const noKey = await postSociety(baseSubmission);
  assert.equal(noKey.status, 400, "Idempotency-Key is required");
  checks++;

  const crossSite = await postSociety(baseSubmission, {
    "idempotency-key": "test-cross-site-0001",
    origin: "https://evil.example",
  });
  assert.equal(crossSite.status, 403, "cross-site origin refused");
  checks++;

  const honeypot = await postSociety(
    { ...baseSubmission, website: "https://spam.example" },
    { "idempotency-key": "test-honeypot-0001" },
  );
  assert.equal(honeypot.status, 400, "honeypot rejects");
  checks++;

  const wrongTaluka = await postSociety(
    { ...baseSubmission, districtCode: "482" },
    { "idempotency-key": "test-taluka-0001" },
  );
  assert.equal(wrongTaluka.status, 400, "taluka must belong to district");
  checks++;

  const noLocation = await postSociety(
    { ...baseSubmission, address: null, googleLocation: null },
    { "idempotency-key": "test-location-0001" },
  );
  assert.equal(noLocation.status, 400, "address or Google location required");
  checks++;

  // --- Creation without email (phone-only), marketing given ------------
  const created = await postSociety(baseSubmission, {
    "idempotency-key": "test-society-0001",
    origin: "https://nirmaq.in",
  });
  assert.equal(created.status, 201, "society enquiry created");
  checks++;
  const createdBody = await created.json();
  check(/^SOC-\d{4}-[0-9A-F]{12}$/.test(createdBody.reference), "reference");
  check(
    typeof createdBody.uploadToken === "string" &&
      createdBody.uploadToken.length >= 32,
    "upload token returned once at creation",
  );
  assert.deepEqual(createdBody.totals, {
    totalMembers: 84,
    totalCarpetSqft: 55000,
  });
  assert.equal(createdBody.totalMembers, 84);
  assert.equal(createdBody.totalCarpetSqft, 55000);
  checks++;
  assert.equal(createdBody.email.acknowledgement, null);
  checks++;
  const reference: string = createdBody.reference;
  const uploadToken: string = createdBody.uploadToken;

  const [parent] = await db
    .select()
    .from(enquiries)
    .where(eq(enquiries.reference, reference));
  check(parent, "parent enquiry row saved");
  assert.equal(parent.email, null);
  assert.equal(parent.source, "FEASIBILITY_DETAILED");
  assert.equal(parent.actorType, "Housing Society");
  assert.equal(parent.city, "Mumbai Suburban");
  checks += 4;

  const [details] = await db
    .select()
    .from(societyEnquiryDetails)
    .where(eq(societyEnquiryDetails.enquiryId, parent.id));
  check(details, "details row saved");
  assert.equal(details.totalMembers, 84);
  assert.equal(details.districtName, "Mumbai Suburban");
  assert.equal(details.talukaName, "Andheri");
  assert.notEqual(details.uploadTokenHash, uploadToken);
  assert.equal(
    details.uploadTokenHash,
    createHash("sha256").update(uploadToken).digest("hex"),
  );
  check(
    details.uploadTokenExpiresAt.getTime() > Date.now(),
    "upload token expiry in the future",
  );
  checks += 5;

  const consentEvents = await db
    .select()
    .from(privacyConsentEvents)
    .where(eq(privacyConsentEvents.subjectId, parent.id));
  assert.equal(consentEvents.length, 2, "consent + marketing events");
  const byPurpose = new Map(consentEvents.map((e) => [e.purpose, e]));
  assert.equal(byPurpose.get("ENQUIRY_RESPONSE")?.action, "GIVEN");
  assert.equal(byPurpose.get("MARKETING")?.action, "GIVEN");
  assert.equal(byPurpose.get("ENQUIRY_RESPONSE")?.email, null);
  checks += 4;

  const jobs = await db
    .select()
    .from(enquiryEmailJobs)
    .where(eq(enquiryEmailJobs.enquiryId, parent.id));
  assert.deepEqual(
    jobs.map((job) => job.kind),
    ["ADMIN"],
    "no acknowledgement job without an email",
  );
  checks++;

  // --- Idempotency -------------------------------------------------------
  const replay = await postSociety(baseSubmission, {
    "idempotency-key": "test-society-0001",
  });
  assert.equal(replay.status, 200, "same key + same payload replays");
  const replayBody = await replay.json();
  assert.equal(replayBody.reference, reference);
  assert.equal(replayBody.uploadToken, null, "token never returned twice");
  checks += 3;
  assert.equal((await db.select().from(enquiries)).length, 1);
  checks++;

  const conflict = await postSociety(
    { ...baseSubmission, residentialMembers: 81 },
    { "idempotency-key": "test-society-0001" },
  );
  assert.equal(conflict.status, 409, "same key + different payload conflicts");
  checks++;

  // --- Creation with email, marketing declined ---------------------------
  const withEmail = await postSociety(
    {
      ...baseSubmission,
      email: "secretary@example.invalid",
      marketingConsent: false,
    },
    { "idempotency-key": "test-society-0002" },
  );
  assert.equal(withEmail.status, 201);
  const withEmailBody = await withEmail.json();
  checks++;
  const [secondParent] = await db
    .select()
    .from(enquiries)
    .where(eq(enquiries.reference, withEmailBody.reference));
  const secondJobs = await db
    .select()
    .from(enquiryEmailJobs)
    .where(eq(enquiryEmailJobs.enquiryId, secondParent.id));
  assert.deepEqual(secondJobs.map((job) => job.kind).sort(), [
    "ACKNOWLEDGEMENT",
    "ADMIN",
  ]);
  checks++;
  const secondConsent = await db
    .select()
    .from(privacyConsentEvents)
    .where(eq(privacyConsentEvents.subjectId, secondParent.id));
  assert.equal(
    secondConsent.find((e) => e.purpose === "MARKETING")?.action,
    "WITHDRAWN",
    "declined marketing is recorded as its own event",
  );
  checks++;

  // --- Document upload ---------------------------------------------------
  resetPutCalls();
  const pdfBytes = Buffer.from("%PDF-1.7\nTEST ONLY society document\n");
  const pngBytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from("TEST ONLY png"),
  ]);
  const jpgBytes = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.from("TEST ONLY jpg"),
  ]);

  async function upload(
    ref: string,
    fileName: string,
    contentType: string,
    body: Buffer,
    token: string,
  ) {
    return fetch(
      `${origin}/api/society-enquiries/${ref}/documents?filename=${encodeURIComponent(fileName)}`,
      {
        method: "PUT",
        headers: { "content-type": contentType, "x-upload-token": token },
        body: new Uint8Array(body),
      },
    );
  }

  const wrongToken = await upload(
    reference,
    "property-card.pdf",
    "application/pdf",
    pdfBytes,
    "wrong-token-wrong-token-wrong-token",
  );
  assert.equal(wrongToken.status, 404, "wrong upload token is a generic 404");
  assert.equal(putCalls.length, 0, "refused upload wrote no Blob object");
  checks += 2;

  const magicMismatch = await upload(
    reference,
    "property-card.pdf",
    "application/pdf",
    pngBytes,
    uploadToken,
  );
  assert.equal(magicMismatch.status, 400, "magic bytes must match type");
  assert.equal(putCalls.length, 0);
  checks += 2;

  const nameMismatch = await upload(
    reference,
    "property-card.png",
    "application/pdf",
    pdfBytes,
    uploadToken,
  );
  assert.equal(nameMismatch.status, 400, "file name must match type");
  checks++;

  const uploaded = await upload(
    reference,
    "property-card.pdf",
    "application/pdf",
    pdfBytes,
    uploadToken,
  );
  assert.equal(uploaded.status, 201, "PDF uploaded");
  const uploadedBody = await uploaded.json();
  check(uploadedBody.document?.id, "document id returned");
  assert.equal(uploadedBody.document.url, undefined, "no public URL returned");
  assert.equal(
    uploadedBody.document.storageKey,
    undefined,
    "no storage key returned",
  );
  assert.equal(putCalls.length, 1);
  assert.equal(putCalls[0].access, "private", "Blob put is private");
  checks += 6;
  const documentId: string = uploadedBody.document.id;

  const [docRow] = await db
    .select()
    .from(societyEnquiryDocuments)
    .where(eq(societyEnquiryDocuments.id, documentId));
  assert.equal(docRow.status, "AVAILABLE");
  assert.equal(docRow.storageProvider, "VERCEL_BLOB_PRIVATE");
  checks += 2;

  // Fill to the 5-document cap, then the 6th is refused.
  for (const [name, type, bytes] of [
    ["scan-1.jpg", "image/jpeg", jpgBytes],
    ["scan-2.png", "image/png", pngBytes],
    ["scan-3.pdf", "application/pdf", pdfBytes],
    ["scan-4.pdf", "application/pdf", pdfBytes],
  ] as const) {
    const res = await upload(reference, name, type, bytes, uploadToken);
    assert.equal(res.status, 201, `${name} uploaded`);
    checks++;
  }
  const sixth = await upload(
    reference,
    "scan-5.pdf",
    "application/pdf",
    pdfBytes,
    uploadToken,
  );
  assert.equal(sixth.status, 409, "6th document refused at the cap");
  checks++;

  const oversized = await upload(
    withEmailBody.reference,
    "big.pdf",
    "application/pdf",
    Buffer.alloc(10 * 1024 * 1024 + 1, 0x25),
    withEmailBody.uploadToken,
  );
  assert.equal(oversized.status, 413, "documents over 10 MB refused");
  checks++;

  // Expired token: age the second enquiry's token past expiry.
  await db
    .update(societyEnquiryDetails)
    .set({ uploadTokenExpiresAt: new Date(Date.now() - 1000) })
    .where(eq(societyEnquiryDetails.enquiryId, secondParent.id));
  const expired = await upload(
    withEmailBody.reference,
    "late.pdf",
    "application/pdf",
    pdfBytes,
    withEmailBody.uploadToken,
  );
  assert.equal(expired.status, 410, "expired upload token refused");
  checks++;

  // --- Admin read + download ---------------------------------------------
  const unauthDetail = await fetch(
    `${origin}/api/admin/society-enquiries/${reference}`,
  );
  assert.equal(unauthDetail.status, 401);
  checks++;
  const societyDetail = await fetch(
    `${origin}/api/admin/society-enquiries/${reference}`,
    { headers: { cookie: societyCookie } },
  );
  assert.equal(societyDetail.status, 403, "non-admin cannot read detail");
  checks++;

  const detail = await fetch(
    `${origin}/api/admin/society-enquiries/${reference}`,
    { headers: { cookie: adminCookie } },
  );
  assert.equal(detail.status, 200, "admin reads society enquiry");
  const detailBody = await detail.json();
  assert.equal(detailBody.documents.length, 5);
  assert.equal(detailBody.details.uploadTokenHash, undefined);
  assert.equal(detailBody.details.idempotencyKey, undefined);
  assert.equal(detailBody.details.payloadHash, undefined);
  assert.equal(detailBody.documents[0].storageKey, undefined);
  checks += 6;

  const downloadPath = `/api/admin/society-enquiries/${reference}/documents/${documentId}/download`;
  const unauthDownload = await fetch(origin + downloadPath);
  assert.equal(unauthDownload.status, 401);
  checks++;
  const societyDownload = await fetch(origin + downloadPath, {
    headers: { cookie: societyCookie },
  });
  assert.equal(societyDownload.status, 403, "download is ADMIN-only");
  checks++;

  const download = await fetch(origin + downloadPath, {
    headers: { cookie: adminCookie },
  });
  assert.equal(download.status, 200, "admin downloads private document");
  assert.equal(download.headers.get("content-type"), "application/pdf");
  check(
    (download.headers.get("content-disposition") ?? "").includes(
      "property-card.pdf",
    ),
    "attachment disposition carries the file name",
  );
  const downloaded = Buffer.from(await download.arrayBuffer());
  check(downloaded.equals(pdfBytes), "downloaded bytes match uploaded bytes");
  checks += 3;

  const audits = await db
    .select()
    .from(auditLogs)
    .where(eq(auditLogs.entityId, parent.id));
  const actions = new Set(audits.map((row) => row.action));
  for (const action of [
    "SOCIETY_ENQUIRY_CREATED",
    "SOCIETY_ENQUIRY_DOCUMENT_ADDED",
    "ADMIN_SOCIETY_ENQUIRY_READ",
    "SOCIETY_ENQUIRY_DOCUMENT_DOWNLOADED",
  ]) {
    check(actions.has(action), `audit row ${action}`);
  }

  console.log(`society-enquiries integration: ${checks} checks passed`);
} finally {
  server.close();
}
