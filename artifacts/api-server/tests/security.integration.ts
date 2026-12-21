import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import express, { type ErrorRequestHandler } from "express";
import cookieParser from "cookie-parser";
import { and, eq, ilike, isNull } from "drizzle-orm";
import {
  engine,
  db,
  users,
  organizations,
  societies,
  organizationMembers,
  authSessions,
  authTokens,
  authRateLimits,
  enquiries,
  opportunities,
  feasibilityRequests,
  feasibilityDocuments,
  feasibilityStatusHistory,
} from "./database";
import auth from "../src/routes/auth";
import opportunitiesRouter from "../src/routes/opportunities";
import workspace from "../src/routes/workspace";
import enquiriesRouter from "../src/routes/enquiries";
import profilesRouter from "../src/routes/profiles";
import feasibilityRouter from "../src/routes/feasibility";
import {
  hashPassword,
  createSession,
  readSession,
  verifyPassword,
} from "../src/lib/session";
import { issueAuthToken, issueEmailOtp } from "../src/lib/auth-tokens";
import {
  authRateLimitSubject,
  rateLimitWindowStart,
} from "../src/lib/auth-rate-limit";
import { testSandboxAndEmail } from "./sandbox-delivery";
import { closeStaleDraftFeasibilityRequests } from "../src/lib/feasibility-maintenance";
import sandboxBillingRouter from "../src/routes/sandbox-billing";
import emailJobsRouter from "../src/routes/email-jobs";
import { testAuthDelivery } from "./auth-delivery";
// Prompt L — the standard tier is proven through the production router
// composition (routes/index.ts), and document uploads through the Blob stub.
import routes from "../src/routes/index";
import {
  authRateLimitSubject,
  rateLimitWindowStart,
} from "../src/lib/auth-rate-limit";
import { pruneExpiredRateLimitBuckets } from "../src/lib/rate-limit-prune";
import { putCalls, resetPutCalls } from "./blob-stub";

const previousOtpSecret = process.env.RENOVA_AUTH_TOKEN_SECRET;
process.env.RENOVA_AUTH_TOKEN_SECRET =
  "TEST-ONLY-otp-secret-at-least-thirty-two-characters";
const journal = JSON.parse(
  await readFile("../../lib/db/drizzle/meta/_journal.json", "utf8"),
);
for (const entry of journal.entries)
  await engine.exec(
    await readFile(`../../lib/db/drizzle/${entry.tag}.sql`, "utf8"),
  );
// Phase B privacy tables (provisional 0010 — see docs/phase-b-migration-plan.md).
// The enquiry route now records a consent event with every enquiry, so the
// suite runs with the privacy schema applied, as deployments must.
await engine.exec(
  await readFile(
    "../../lib/db/drizzle/provisional/0010_privacy_phase_b.sql",
    "utf8",
  ),
);

const app = express();
// Prompt H, Task 5: mirror production (renova-app.ts sets trust proxy: 1)
// so request.ip reflects X-Forwarded-For in tests. The rate-limit test
// below uses a TEST-NET-3 documentation address to isolate its bucket.
app.set("trust proxy", 1);
app.use(
  "/api/billing/webhook",
  express.raw({ type: "application/json", limit: "256kb" }),
);
app.use(express.json(), cookieParser());
app.use(
  "/api",
  auth,
  opportunitiesRouter,
  workspace,
  enquiriesRouter,
  profilesRouter,
  feasibilityRouter,
  sandboxBillingRouter,
  emailJobsRouter,
);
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
// Prompt L — a second app on the production router composition, so the
// standard tier is proven through the real wiring (routes/index.ts mounts
// standardRateLimit after health, before every other router). trust proxy: 1
// lets the tests set the client IP with X-Forwarded-For, which is how the
// per-IP buckets and the IP-rotation case are exercised. The main app above
// has no trust proxy and no standard tier: its request volume exceeds the
// per-IP tier, and its routers are mounted individually.
const miniApp = express();
miniApp.set("trust proxy", 1);
miniApp.use(express.json(), cookieParser());
miniApp.use("/api", routes);
const miniErrors: ErrorRequestHandler = (error, _request, response, _next) => {
  response
    .status(error.name === "ZodError" ? 400 : (error.status ?? 500))
    .json({ error: "Test request rejected" });
};
miniApp.use(miniErrors);
const miniServer = createServer(miniApp);
await new Promise<void>((resolve) =>
  miniServer.listen(0, "127.0.0.1", resolve),
);
const miniAddress = miniServer.address();
assert.ok(miniAddress && typeof miniAddress !== "string");
const miniOrigin = `http://127.0.0.1:${miniAddress.port}`;
let checks = 0;
async function request(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
) {
  return fetch(origin + "/api" + path, {
    method,
    headers: { "content-type": "application/json", cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
async function account(
  role: "SOCIETY" | "DEVELOPER" | "PMC" | "PROFESSIONAL",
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
    .values({ name: `TEST ONLY ${role} ${n}`, kind: role })
    .returning();
  await db
    .insert(organizationMembers)
    .values({ userId: user.id, organizationId: org.id });
  if (role === "SOCIETY")
    await db.insert(societies).values({ organizationId: org.id });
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
try {
  // Prompt H, Task 4: the unauthenticated legacy demo API is deleted. All
  // six of its routes must now answer 404 — including to an unauthenticated
  // caller and including POST /projects, which used to accept and store
  // caller-supplied content. The public /regulations page now renders from
  // static frontend data instead of GET /api/regulations.
  for (const [method, path, body] of [
    ["GET", "/dashboard", undefined],
    ["GET", "/projects", undefined],
    ["GET", "/projects/project-1", undefined],
    [
      "POST",
      "/projects",
      {
        name: "TEST ONLY injected project",
        location: "Mumbai",
        societyType: "Co-operative Housing Society",
      },
    ],
    ["GET", "/professionals", undefined],
    ["GET", "/regulations", undefined],
  ] as const) {
    assert.equal((await request(path, method, "", body)).status, 404);
    checks++;
  }

  const professional = await account("PROFESSIONAL", 1);
  for (const specialization of [
    "ADVOCATE_LEGAL",
    "ARCHITECT",
    "STRUCTURAL_CONSULTANT",
    "VALUATION_FINANCE",
    "OTHER",
  ]) {
    const saved = await request("/profiles/me", "PUT", professional.cookie, {
      organizationName: "TEST ONLY professional",
      location: "Mumbai",
      description: "TEST ONLY practice",
      website: null,
      specialization,
      services: ["TEST ONLY services"],
      credentials: [{ name: "TEST ONLY private credential", isPublic: false }],
    });
    assert.equal(saved.status, 200);
    checks++;
    assert.equal(
      (
        (await (
          await request("/profiles/me", "GET", professional.cookie)
        ).json()) as any
      ).profile.specialization,
      specialization,
    );
    checks++;
  }
  assert.equal(
    (await request("/societies/me/opportunities", "GET", professional.cookie))
      .status,
    403,
  );
  checks++;
  const a = await account("SOCIETY", 1),
    b = await account("SOCIETY", 2),
    dev = await account("DEVELOPER", 1),
    pmc = await account("PMC", 1);
  for (const actor of [dev, pmc]) {
    const payload = {
      organizationName: `TEST ONLY ${actor.user.role} profile`,
      location: "Mumbai",
      officeLocation: "Mumbai",
      description: "TEST ONLY services",
      website: "https://company.example.invalid",
      publicEmail: "contact@example.invalid",
      // Role-specific fields only: profile schemas are strict
      // (security audit 2026-12-21), matching the real client payload.
      ...(actor.user.role === "DEVELOPER"
        ? { areasServed: ["Mumbai"] }
        : { locationsServed: ["Mumbai"], services: ["TEST ONLY consulting"] }),
      specializations: ["Redevelopment"],
      portfolio: [],
      credentials: [
        { name: "TEST ONLY private credential", isPublic: false },
        { name: "TEST ONLY public credential", isPublic: true },
      ],
      marketplaceVisible: true,
    };
    assert.equal(
      (await request("/profiles/me", "PUT", actor.cookie, payload)).status,
      200,
    );
    checks++;
    const owned = (
      (await (await request("/profiles/me", "GET", actor.cookie)).json()) as any
    ).profile;
    assert.equal(owned.organizationName, payload.organizationName);
    checks++;
    assert.equal(owned.credentials.length, 2);
    checks++;
    const visible = (
      (await (
        await request(
          `/marketplace/organizations/${actor.org.id}`,
          "GET",
          a.cookie,
        )
      ).json()) as any
    ).profile;
    assert.equal(visible.credentials.length, 1);
    checks++;
    assert.equal(visible.credentials[0].name, "TEST ONLY public credential");
    checks++;
    assert.equal(
      (
        await request(
          `/marketplace/organizations/${actor.org.id}`,
          "GET",
          pmc.cookie,
        )
      ).status,
      403,
    );
    checks++;
  }
  const token = issueAuthToken("PASSWORD_RESET");
  await db.insert(authTokens).values({
    userId: a.user.id,
    purpose: "PASSWORD_RESET",
    tokenHash: token.tokenHash,
    expiresAt: token.expiresAt,
  });
  const reset = await request("/auth/reset-password", "POST", "", {
    token: token.token,
    password: "new-password-test",
  });
  assert.equal(reset.status, 200);
  checks++;
  assert.equal((await request("/auth/me", "GET", a.cookie)).status, 401);
  checks++;
  assert.equal(
    (
      await request("/auth/login", "POST", "", {
        email: a.user.email,
        password: "old-password-test",
      })
    ).status,
    401,
  );
  checks++;
  assert.equal(
    (
      await request("/auth/reset-password", "POST", "", {
        token: token.token,
        password: "another-password",
      })
    ).status,
    400,
  );
  checks++;
  // Deterministic race interleaving: credentials read before reset, session insert after reset.
  let staleCookie = "";
  await createSession(
    db as never,
    a.user.id,
    {
      cookie(_name: string, value: string) {
        staleCookie = `renova_session=${value}`;
      },
    } as never,
    a.user.credentialVersion,
  );
  assert.equal((await request("/auth/me", "GET", staleCookie)).status, 401);
  checks++;
  const currentLogin = await request("/auth/login", "POST", "", {
    email: a.user.email,
    password: "new-password-test",
  });
  assert.equal(currentLogin.status, 200);
  checks++;
  a.cookie = currentLogin.headers.get("set-cookie")!.split(";")[0];
  const [updated] = await db
    .select()
    .from(users)
    .where(eq(users.id, a.user.id));
  assert.equal(
    verifyPassword("old-password-test", updated.passwordHash),
    false,
  );
  assert.equal(updated.credentialVersion, 1);
  checks++;
  const draft = {
    title: "TEST ONLY redevelopment",
    location: "Mumbai",
    description: "TEST ONLY private society brief for integration testing",
    publish: false,
  };
  const created = await request("/opportunities", "POST", a.cookie, draft);
  assert.equal(created.status, 201);
  const { opportunity } = (await created.json()) as any;
  checks++;
  assert.equal(
    (await request(`/opportunities/${opportunity.id}`, "GET", dev.cookie))
      .status,
    404,
  );
  checks++;
  for (const foreign of [b, dev, pmc]) {
    const expected = foreign === b ? 404 : 403;
    assert.equal(
      (
        await request(
          `/societies/me/opportunities/${opportunity.id}`,
          "GET",
          foreign.cookie,
        )
      ).status,
      expected,
    );
    assert.equal(
      (
        await request(
          `/societies/me/opportunities/${opportunity.id}`,
          "PATCH",
          foreign.cookie,
          { ...draft, publish: true },
        )
      ).status,
      expected,
    );
    checks += 2;
  }
  assert.equal(
    (await request(`/societies/me/opportunities/${opportunity.id}`)).status,
    401,
  );
  checks++;
  const saved = await request(
    `/societies/me/opportunities/${opportunity.id}`,
    "PATCH",
    a.cookie,
    { ...draft, title: "TEST ONLY edited draft" },
  );
  assert.equal(saved.status, 200);
  checks++;
  const reload = await request(
    `/societies/me/opportunities/${opportunity.id}`,
    "GET",
    a.cookie,
  );
  assert.equal(
    ((await reload.json()) as any).opportunity.title,
    "TEST ONLY edited draft",
  );
  checks++;
  // Prompt J Run 4 (N3): only an Admin publishes now. The suite's admin
  // fixture is created later (feasibility section); the opportunity gate
  // needs one here.
  const [oppAdmin] = await db
    .insert(users)
    .values({
      email: "opp-admin@example.invalid",
      displayName: "TEST ONLY opportunity admin",
      role: "ADMIN",
      passwordHash: hashPassword("test-admin-password"),
      emailVerifiedAt: new Date(),
    })
    .returning();
  let oppAdminCookie = "";
  await createSession(
    db as never,
    oppAdmin.id,
    {
      cookie(_name: string, value: string) {
        oppAdminCookie = `renova_session=${value}`;
      },
    } as never,
    0,
  );
  // The society publish endpoint now SUBMITS for review (DRAFT ->
  // UNDER_REVIEW): the public directory (PUBLISHED only) does not list
  // it yet.
  const submitted = await request(
    `/societies/me/opportunities/${opportunity.id}/publish`,
    "POST",
    a.cookie,
    {},
  );
  assert.equal(submitted.status, 200);
  checks++;
  assert.equal(
    ((await submitted.json()) as any).opportunity.status,
    "UNDER_REVIEW",
  );
  checks++;
  assert.equal(
    (await request(`/opportunities/${opportunity.id}`, "GET", dev.cookie))
      .status,
    404,
  );
  checks++;
  // A society cannot publish its own brief through the admin gate, and a
  // second submit is refused — only an Admin moves UNDER_REVIEW to
  // PUBLISHED.
  assert.equal(
    (
      await request(
        `/admin/opportunities/${opportunity.id}/publish`,
        "POST",
        a.cookie,
        {},
      )
    ).status,
    403,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/societies/me/opportunities/${opportunity.id}/publish`,
        "POST",
        a.cookie,
        {},
      )
    ).status,
    409,
  );
  checks++;
  const adminPublished = await request(
    `/admin/opportunities/${opportunity.id}/publish`,
    "POST",
    oppAdminCookie,
    {},
  );
  assert.equal(adminPublished.status, 200);
  checks++;
  const adminPublishedBody = (await adminPublished.json()) as any;
  assert.equal(adminPublishedBody.opportunity.status, "PUBLISHED");
  checks++;
  assert.ok(adminPublishedBody.opportunity.publishedAt);
  checks++;
  const published = await request(
    `/opportunities/${opportunity.id}`,
    "GET",
    dev.cookie,
  );
  const publicFields = ((await published.json()) as any).opportunity;
  assert.equal(published.status, 200);
  assert.equal("societyId" in publicFields, false);
  assert.equal("email" in publicFields, false);
  checks++;
  // Prompt H, Task 5: % and _ in a discovery search match literally, not
  // as LIKE wildcards. The second opportunity's title contains both.
  const wildcardDraft = {
    title: "TEST ONLY 100% redevelopment _pilot",
    location: "Mumbai",
    description: "TEST ONLY literal wildcard check",
    publish: false,
  };
  const wildcardCreated = await request(
    "/opportunities",
    "POST",
    a.cookie,
    wildcardDraft,
  );
  assert.equal(wildcardCreated.status, 201);
  checks++;
  const { opportunity: wildcardOpportunity } =
    (await wildcardCreated.json()) as any;
  // Society submit goes to UNDER_REVIEW; the Admin publishes it, and
  // only then does the public directory list it (the search tests below
  // need it PUBLISHED).
  const wildcardSubmitted = await request(
    `/societies/me/opportunities/${wildcardOpportunity.id}/publish`,
    "POST",
    a.cookie,
    {},
  );
  assert.equal(wildcardSubmitted.status, 200);
  checks++;
  assert.equal(
    ((await wildcardSubmitted.json()) as any).opportunity.status,
    "UNDER_REVIEW",
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/opportunities/${wildcardOpportunity.id}/publish`,
        "POST",
        oppAdminCookie,
        {},
      )
    ).status,
    200,
  );
  checks++;
  const searchIds = async (query: string) =>
    (
      (await (
        await request(`/opportunities?${query}`, "GET", dev.cookie)
      ).json()) as any
    ).opportunities.map((row: { id: string }) => row.id) as string[];
  // q=100% matches the literal % in the title.
  assert.equal(
    (await searchIds("q=100%25")).includes(wildcardOpportunity.id),
    true,
  );
  checks++;
  // q=100_ must NOT match "100%" — _ is literal, not a single-char wildcard.
  assert.equal(
    (await searchIds("q=100_")).includes(wildcardOpportunity.id),
    false,
  );
  checks++;
  // q=% matches only opportunities containing a literal % — not the whole
  // directory (the first opportunity has no % anywhere).
  const percentResults = await searchIds("q=%25");
  assert.equal(percentResults.includes(wildcardOpportunity.id), true);
  assert.equal(percentResults.includes(opportunity.id), false);
  checks += 2;
  for (const actor of [dev, pmc])
    assert.equal(
      (
        await request(
          `/opportunities/${opportunity.id}/interests`,
          "POST",
          actor.cookie,
          {},
        )
      ).status,
      201,
    );
  checks += 2;
  const received = await request("/societies/me/interests", "GET", a.cookie);
  const receivedInterests = ((await received.json()) as any).interests;
  assert.equal(receivedInterests.length, 2);
  checks++;
  assert.equal(
    (
      await request(
        `/opportunities/${opportunity.id}/interests`,
        "POST",
        dev.cookie,
        {},
      )
    ).status,
    409,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/societies/me/opportunities/${opportunity.id}`,
        "PATCH",
        a.cookie,
        { title: "TEST ONLY published edit" },
      )
    ).status,
    409,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/societies/me/opportunities/${opportunity.id}/publish`,
        "POST",
        b.cookie,
        {},
      )
    ).status,
    404,
  );
  checks++;
  const devInterest = receivedInterests.find(
    (item: any) => item.role === "DEVELOPER",
  );
  assert.equal(
    (
      await request(
        `/societies/me/interests/${devInterest.id}`,
        "PATCH",
        b.cookie,
        { status: "SHORTLISTED" },
      )
    ).status,
    404,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/societies/me/interests/${devInterest.id}`,
        "PATCH",
        a.cookie,
        { status: "SHORTLISTED" },
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/organizations/me/interests/${devInterest.id}`,
        "DELETE",
        pmc.cookie,
      )
    ).status,
    404,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/organizations/me/interests/${devInterest.id}`,
        "DELETE",
        dev.cookie,
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/societies/me/interests/${devInterest.id}`,
        "PATCH",
        a.cookie,
        { status: "RECEIVED" },
      )
    ).status,
    409,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/organizations/me/interests/${devInterest.id}`,
        "DELETE",
        dev.cookie,
      )
    ).status,
    409,
  );
  checks++;
  // Audit 20 Dec 2026 (workstream C) — re-expressing after withdrawal
  // reactivates the same interest row for society review instead of
  // answering 409 forever; a second live expression still conflicts.
  const reexpressed = await request(
    `/opportunities/${opportunity.id}/interests`,
    "POST",
    dev.cookie,
    { message: "TEST ONLY re-expressed after withdrawal" },
  );
  assert.equal(reexpressed.status, 201);
  checks++;
  const reexpressedInterest = ((await reexpressed.json()) as any).interest;
  assert.equal(reexpressedInterest.id, devInterest.id);
  assert.equal(reexpressedInterest.status, "PENDING");
  assert.equal(reexpressedInterest.reviewStatus, "RECEIVED");
  assert.equal(
    reexpressedInterest.message,
    "TEST ONLY re-expressed after withdrawal",
  );
  checks += 4;
  assert.equal(
    (
      await request(
        `/opportunities/${opportunity.id}/interests`,
        "POST",
        dev.cookie,
        {},
      )
    ).status,
    409,
  );
  checks++;
  // --- Prompt J Run 4 (N3): opportunity quota + publish gate -----------
  // Creation had no quota and publish:true went straight to the public
  // directory. Now: 5/day per society, 5 open per society, and
  // publish:true submits for review (UNDER_REVIEW, publishedAt null) —
  // only an Admin publishes. The two bounds are proved apart: the rate
  // binds with the cap free (all closed), and the cap binds with the
  // rate cleared.
  const capSociety = await account("SOCIETY", 3);
  const capDraft = (n: number) => ({
    title: `TEST ONLY cap ${n}`,
    location: "Mumbai",
    description: "TEST ONLY opportunity cap check",
    publish: false,
  });
  const capIds: string[] = [];
  for (let i = 1; i <= 5; i++) {
    const createdCap = await request(
      "/opportunities",
      "POST",
      capSociety.cookie,
      capDraft(i),
    );
    assert.equal(createdCap.status, 201, `opportunity create ${i} of 5`);
    checks++;
    capIds.push(((await createdCap.json()) as any).opportunity.id);
  }
  // The 6th create is refused and creates nothing — 5 open already.
  assert.equal(
    (await request("/opportunities", "POST", capSociety.cookie, capDraft(6)))
      .status,
    429,
    "the 6th opportunity for one society is refused",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(opportunities)
        .where(
          eq(
            opportunities.societyId,
            (
              await db
                .select()
                .from(societies)
                .where(eq(societies.organizationId, capSociety.org.id))
            )[0].id,
          ),
        )
    ).length,
    5,
    "a refused opportunity create writes no row",
  );
  checks++;
  // The rate binds on its own: a second society creates 5, closes all 5
  // (open cap free), and the 6th create is still refused — 5/day used.
  const rateSociety = await account("SOCIETY", 4);
  const rateIds: string[] = [];
  for (let i = 1; i <= 5; i++) {
    const createdRate = await request(
      "/opportunities",
      "POST",
      rateSociety.cookie,
      capDraft(i),
    );
    assert.equal(createdRate.status, 201, `rate opportunity ${i} of 5`);
    checks++;
    rateIds.push(((await createdRate.json()) as any).opportunity.id);
  }
  for (const id of rateIds) {
    assert.equal(
      (
        await request(
          `/societies/me/opportunities/${id}/close`,
          "POST",
          rateSociety.cookie,
          {},
        )
      ).status,
      200,
    );
    checks++;
  }
  assert.equal(
    (await request("/opportunities", "POST", rateSociety.cookie, capDraft(6)))
      .status,
    429,
    "the 6th create in a day is refused even with no open opportunities",
  );
  checks++;
  // The cap binds on its own: close one of the first society's 5, clear
  // its per-society rate bucket, and a create succeeds — 4 open, not 5.
  assert.equal(
    (
      await request(
        `/societies/me/opportunities/${capIds[0]}/close`,
        "POST",
        capSociety.cookie,
        {},
      )
    ).status,
    200,
  );
  checks++;
  await db.delete(authRateLimits).where(
    and(
      eq(authRateLimits.action, "OPPORTUNITY_CREATE"),
      eq(
        authRateLimits.subjectHash,
        authRateLimitSubject("organization", capSociety.org.id),
      ),
    ),
  );
  assert.equal(
    (await request("/opportunities", "POST", capSociety.cookie, capDraft(6)))
      .status,
    201,
    "closing an opportunity frees a slot under the cap",
  );
  checks++;
  // publish:true on create submits for review — never straight to the
  // public directory.
  const submitSociety = await account("SOCIETY", 5);
  const submittedCreate = await request("/opportunities", "POST", submitSociety.cookie, {
    title: "TEST ONLY submit on create",
    location: "Mumbai",
    description: "TEST ONLY publish:true submits for review",
    publish: true,
  });
  assert.equal(submittedCreate.status, 201);
  checks++;
  const submittedOpportunity = (await submittedCreate.json()) as any;
  assert.equal(submittedOpportunity.opportunity.status, "UNDER_REVIEW");
  checks++;
  assert.equal(submittedOpportunity.opportunity.publishedAt, null);
  checks++;
  assert.equal(
    (
      await request(
        `/opportunities/${submittedOpportunity.opportunity.id}`,
        "GET",
        dev.cookie,
      )
    ).status,
    404,
  );
  checks++;
  const profile = {
    organizationName: "TEST ONLY society profile",
    location: "Mumbai",
    description: "Test organization description",
  };
  assert.equal(
    (await request("/profiles/me", "PUT", a.cookie, profile)).status,
    200,
  );
  checks++;
  const aProfile = await request("/profiles/me", "GET", a.cookie);
  assert.equal(
    ((await aProfile.json()) as any).profile.organizationName,
    profile.organizationName,
  );
  checks++;
  const bProfile = await request("/profiles/me", "GET", b.cookie);
  assert.notEqual(
    ((await bProfile.json()) as any).profile.organizationName,
    profile.organizationName,
  );
  checks++;
  assert.equal(
    (
      await request("/profiles/me", "PUT", a.cookie, {
        organizationName: "TEST ONLY society profile",
        address: "TEST ONLY address",
        city: "Mumbai",
        memberCount: 20,
        buildingAge: 40,
        redevelopmentStatus: "Considering redevelopment",
      })
    ).status,
    200,
  );
  checks++;
  // Prompt H, Task 3.2: a profile update that smuggles in a role must not
  // promote the user. The PUT handler takes the role from the session
  // (request.auth); since the 2026-12-21 strict-schema sweep the extra
  // fields are rejected outright (400) and the user row keeps its role.
  assert.equal(
    (
      await request("/profiles/me", "PUT", a.cookie, {
        organizationName: "TEST ONLY society profile",
        city: "Mumbai",
        role: "ADMIN",
        isAdmin: true,
      })
    ).status,
    400,
  );
  checks++;
  assert.equal(
    (await db.select().from(users).where(eq(users.id, a.user.id)))[0].role,
    "SOCIETY",
  );
  checks++;
  assert.equal(
    (await request("/profiles/me", "PUT", pmc.cookie, {})).status,
    400,
  );
  checks++;
  const metric = await request("/workspace/metrics", "GET", a.cookie);
  assert.equal(((await metric.json()) as any).interests, 2);
  checks++;
  for (const actor of [dev, pmc]) {
    const interest = await request(
      "/organizations/me/interests",
      "GET",
      actor.cookie,
    );
    assert.equal(((await interest.json()) as any).interests.length, 1);
    checks++;
  }
  // Prompt J Run 2 follow-up, Task 9 (B8): list endpoints are paginated.
  // limit=1 returns at most one row with pagination metadata; offset=1
  // skips the first row, so the second page is empty (dev has one interest).
  const interestsPage1 = (await (
    await request("/organizations/me/interests?limit=1", "GET", dev.cookie)
  ).json()) as any;
  assert.equal(interestsPage1.interests.length, 1);
  checks++;
  assert.equal(interestsPage1.pagination.limit, 1);
  checks++;
  assert.equal(interestsPage1.pagination.offset, 0);
  checks++;
  assert.equal(interestsPage1.pagination.returned, 1);
  checks++;
  const interestsPage2 = (await (
    await request(
      "/organizations/me/interests?limit=1&offset=1",
      "GET",
      dev.cookie,
    )
  ).json()) as any;
  assert.equal(interestsPage2.interests.length, 0, "offset skips the row");
  checks++;
  assert.equal(interestsPage2.pagination.offset, 1);
  checks++;
  assert.equal(interestsPage2.pagination.returned, 0);
  checks++;
  const details = {
    societyName: "TEST ONLY society",
    propertyAddress: "TEST ONLY property",
    locality: "Mumbai",
    city: "Mumbai",
    pinCode: "400001",
    contactPerson: "TEST ONLY contact",
    contactEmail: "society@example.invalid",
    contactPhone: "9000000000",
    propertyData: { unknownFields: ["plotArea"] },
  };
  const feasible = await request("/feasibility", "POST", a.cookie, details);
  assert.equal(feasible.status, 201);
  checks++;
  const feasibility = ((await feasible.json()) as any).request;
  assert.equal(feasibility.status, "DRAFT");
  checks++;
  assert.equal(feasibility.assessment, null);
  checks++;
  for (const actor of [b, dev, pmc]) {
    for (const [method, path, body] of [
      ["GET", `/feasibility/${feasibility.id}`, undefined],
      ["PUT", `/feasibility/${feasibility.id}`, details],
      ["POST", `/feasibility/${feasibility.id}/submit`, {}],
    ] as const) {
      assert.equal(
        (await request(path, method, actor.cookie, body)).status,
        actor === b ? 404 : 403,
      );
      checks++;
    }
  }
  assert.equal(
    (
      await request(`/feasibility/${feasibility.id}`, "PUT", a.cookie, {
        ...details,
        societyName: "TEST ONLY edited society",
      })
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      (await (
        await request(`/feasibility/${feasibility.id}`, "GET", a.cookie)
      ).json()) as any
    ).request.societyName,
    "TEST ONLY edited society",
  );
  checks++;
  const submissions = await Promise.all([
    request(`/feasibility/${feasibility.id}/submit`, "POST", a.cookie, {}),
    request(`/feasibility/${feasibility.id}/submit`, "POST", a.cookie, {}),
  ]);
  assert.deepEqual(submissions.map((row) => row.status).sort(), [200, 409]);
  checks++;
  assert.equal(
    (await request(`/feasibility/${feasibility.id}`, "PUT", a.cookie, details))
      .status,
    409,
  );
  checks++;
  assert.deepEqual(
    ((await (await request("/feasibility/me", "GET", b.cookie)).json()) as any)
      .requests,
    [],
  );
  checks++;
  // Prompt J Run 2 follow-up, Task 9 (B8): the feasibility list is paginated.
  // limit=1 returns at most one row, with pagination metadata.
  const feasibilityPage = (await (
    await request("/feasibility/me?limit=1", "GET", a.cookie)
  ).json()) as any;
  assert.ok(feasibilityPage.requests.length <= 1);
  checks++;
  assert.equal(feasibilityPage.pagination.limit, 1);
  checks++;
  assert.equal(
    feasibilityPage.pagination.returned,
    feasibilityPage.requests.length,
  );
  checks++;
  for (const actor of [a, dev, pmc]) {
    assert.equal(
      (
        await request(
          `/admin/feasibility/${feasibility.id}/status`,
          "PATCH",
          actor.cookie,
          { status: "IN_REVIEW" },
        )
      ).status,
      403,
    );
    checks++;
  }
  const [admin] = await db
    .insert(users)
    .values({
      email: "admin@example.invalid",
      displayName: "TEST ONLY admin",
      role: "ADMIN",
      passwordHash: hashPassword("test-admin-password"),
      emailVerifiedAt: new Date(),
    })
    .returning();
  let adminCookie = "";
  await createSession(
    db as never,
    admin.id,
    {
      cookie(_name: string, value: string) {
        adminCookie = `renova_session=${value}`;
      },
    } as never,
    0,
  );
  for (const payload of [
    { status: "IN_REVIEW" },
    {
      status: "MORE_INFORMATION_REQUIRED",
      missingInformation: "TEST ONLY request more documents",
    },
  ]) {
    assert.equal(
      (
        await request(
          `/admin/feasibility/${feasibility.id}/status`,
          "PATCH",
          adminCookie,
          payload,
        )
      ).status,
      200,
    );
    checks++;
  }
  const responseDraft = await request(
    `/feasibility/${feasibility.id}`,
    "PUT",
    a.cookie,
    details,
  );
  assert.equal(responseDraft.status, 200);
  checks++;
  assert.equal(
    ((await responseDraft.json()) as any).request.status,
    "MORE_INFORMATION_REQUIRED",
  );
  checks++;
  assert.ok(
    (
      (await (
        await request("/admin/feasibility", "GET", adminCookie)
      ).json()) as any
    ).requests.some((row: any) => row.id === feasibility.id),
  );
  checks++;
  assert.equal(
    (
      await request(
        `/feasibility/${feasibility.id}/submit`,
        "POST",
        a.cookie,
        {},
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/status`,
        "PATCH",
        adminCookie,
        { status: "IN_REVIEW" },
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/publish`,
        "POST",
        adminCookie,
        {},
      )
    ).status,
    409,
  );
  checks++;
  // Audit 20 Dec 2026 (workstream C) — an assessment row with every
  // optional field empty exists but must not publish as
  // "Assessment ready", and documentsReviewed may only name
  // documents uploaded for this request.
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/assessment`,
        "PUT",
        adminCookie,
        { assumptions: [], documentsReviewed: [] },
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/publish`,
        "POST",
        adminCookie,
        {},
      )
    ).status,
    409,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/assessment`,
        "PUT",
        adminCookie,
        {
          professionalNotes: "TEST ONLY assessment with a foreign document",
          assumptions: [],
          documentsReviewed: ["00000000-0000-4000-8000-000000000001"],
        },
      )
    ).status,
    400,
  );
  checks++;
  assert.equal(
    (
      await request(
        `/admin/feasibility/${feasibility.id}/assessment`,
        "PUT",
        adminCookie,
        {
          professionalNotes:
            "TEST ONLY professional assessment; no invented conclusions",
          assumptions: [],
          documentsReviewed: [],
        },
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      (await (
        await request(`/feasibility/${feasibility.id}`, "GET", a.cookie)
      ).json()) as any
    ).request.assessment,
    null,
  );
  checks++;
  const publications = await Promise.all([
    request(
      `/admin/feasibility/${feasibility.id}/publish`,
      "POST",
      adminCookie,
      {},
    ),
    request(
      `/admin/feasibility/${feasibility.id}/publish`,
      "POST",
      adminCookie,
      {},
    ),
  ]);
  assert.deepEqual(publications.map((row) => row.status).sort(), [200, 409]);
  checks++;
  const finalResult = (
    (await (
      await request(`/feasibility/${feasibility.id}`, "GET", a.cookie)
    ).json()) as any
  ).request;
  assert.equal(finalResult.status, "ASSESSMENT_READY");
  checks++;
  assert.equal(
    finalResult.assessment.professionalNotes,
    "TEST ONLY professional assessment; no invented conclusions",
  );
  checks++;
  assert.deepEqual(
    finalResult.history.map((row: any) => row.toStatus),
    [
      "DRAFT",
      "SUBMITTED",
      "IN_REVIEW",
      "MORE_INFORMATION_REQUIRED",
      "SUBMITTED",
      "IN_REVIEW",
      "ASSESSMENT_READY",
    ],
  );
  checks++;
  const enquiry = await request("/enquiries", "POST", "", {
    name: "TEST ONLY person",
    organizationName: "TEST ONLY society",
    email: "enquiry@example.invalid",
    phone: "9000000000",
    city: "Mumbai",
    actorType: "Housing Society",
    message: "TEST ONLY request for controlled beta testing",
    consent: true,
  });
  assert.equal(enquiry.status, 201);
  checks++;
  assert.equal((await db.select().from(enquiries)).length, 1);
  checks++;
  assert.equal(
    (await request("/admin/enquiries", "GET", dev.cookie)).status,
    403,
  );
  checks++;
  const adminEnquiries = await request("/admin/enquiries", "GET", adminCookie);
  assert.equal(((await adminEnquiries.json()) as any).enquiries.length, 1);
  checks++;
  for (const purpose of ["EMAIL_VERIFICATION", "PASSWORD_RESET"] as const) {
    const expired = issueAuthToken(purpose);
    await db.insert(authTokens).values({
      userId: dev.user.id,
      purpose,
      tokenHash: expired.tokenHash,
      expiresAt: new Date(Date.now() - 1000),
    });
    const endpoint =
      purpose === "PASSWORD_RESET"
        ? "/auth/reset-password"
        : "/auth/verify-email";
    assert.equal(
      (
        await request(endpoint, "POST", "", {
          token: expired.token,
          password: "test-new-password",
        })
      ).status,
      400,
    );
    checks++;
    assert.equal(
      (
        await request(endpoint, "POST", "", {
          token: "x".repeat(43),
          password: "test-new-password",
        })
      ).status,
      400,
    );
    checks++;
  }
  // Multiple existing sessions are invalidated; fresh credentials can log in afterward.
  const second = await request("/auth/login", "POST", "", {
    email: dev.user.email,
    password: "old-password-test",
  });
  const secondCookie = second.headers.get("set-cookie")!.split(";")[0];
  const concurrentToken = issueAuthToken("PASSWORD_RESET");
  await db.insert(authTokens).values({
    userId: dev.user.id,
    purpose: "PASSWORD_RESET",
    tokenHash: concurrentToken.tokenHash,
    expiresAt: concurrentToken.expiresAt,
  });
  const [duringLogin, duringReset] = await Promise.all([
    request("/auth/login", "POST", "", {
      email: dev.user.email,
      password: "old-password-test",
    }),
    request("/auth/reset-password", "POST", "", {
      token: concurrentToken.token,
      password: "concurrent-new-password",
    }),
  ]);
  assert.equal(duringReset.status, 200);
  checks++;
  for (const cookie of [
    dev.cookie,
    secondCookie,
    duringLogin.headers.get("set-cookie")?.split(";")[0],
  ].filter(Boolean)) {
    assert.equal((await request("/auth/me", "GET", cookie!)).status, 401);
    checks++;
  }
  assert.equal(
    (
      await request("/auth/login", "POST", "", {
        email: dev.user.email,
        password: "concurrent-new-password",
      })
    ).status,
    200,
  );
  checks++;
  for (const role of ["SOCIETY", "DEVELOPER", "PMC"] as const) {
    const [unverified] = await db
      .insert(users)
      .values({
        email: `unverified-${role.toLowerCase()}@example.invalid`,
        displayName: "TEST ONLY verification",
        role,
        passwordHash: hashPassword("verification-password"),
        isActive: false,
      })
      .returning();
    assert.equal(
      (
        await request("/auth/login", "POST", "", {
          email: unverified.email,
          password: "verification-password",
        })
      ).status,
      401,
    );
    checks++;
    const verification = issueEmailOtp(unverified.id);
    let legacyCookie = "";
    await createSession(
      db as never,
      unverified.id,
      {
        cookie(_name: string, value: string) {
          legacyCookie = `renova_session=${value}`;
        },
      } as never,
      0,
    );
    await db.insert(authTokens).values({
      userId: unverified.id,
      purpose: "EMAIL_VERIFICATION",
      tokenHash: verification.tokenHash,
      expiresAt: verification.expiresAt,
    });
    assert.equal(
      (
        await request("/auth/verify-email", "POST", "", {
          email: unverified.email,
          otp: verification.otp,
        })
      ).status,
      200,
    );
    checks++;
    assert.equal((await request("/auth/me", "GET", legacyCookie)).status, 401);
    checks++;
    assert.equal(
      (
        await request("/auth/verify-email", "POST", "", {
          email: unverified.email,
          otp: verification.otp,
        })
      ).status,
      400,
    );
    checks++;
    assert.equal(
      (
        await request("/auth/login", "POST", "", {
          email: unverified.email,
          password: "verification-password",
        })
      ).status,
      200,
    );
    checks++;
  }
  const disabled = await account("DEVELOPER", 42);
  await db
    .update(users)
    .set({ isActive: false })
    .where(eq(users.id, disabled.user.id));
  const oldVerification = issueEmailOtp(disabled.user.id);
  await db.insert(authTokens).values({
    userId: disabled.user.id,
    purpose: "EMAIL_VERIFICATION",
    tokenHash: oldVerification.tokenHash,
    expiresAt: oldVerification.expiresAt,
  });
  assert.equal(
    (
      await request("/auth/verify-email", "POST", "", {
        email: disabled.user.email,
        otp: oldVerification.otp,
      })
    ).status,
    400,
    "verification must not reactivate a verified disabled account",
  );
  checks++;
  const [stillDisabled] = await db
    .select()
    .from(users)
    .where(eq(users.id, disabled.user.id));
  assert.equal(stillDisabled.isActive, false);
  checks++;
  assert.equal((await request("/auth/me", "GET", disabled.cookie)).status, 401);
  checks++;
  assert.equal(
    (
      await request("/auth/login", "POST", "", {
        email: disabled.user.email,
        password: "old-password-test",
      })
    ).status,
    401,
  );
  checks++;
  // Prompt L — standard tier, feasibility quotas, reset-password limit.
  // Document uploads go through the @vercel/blob stub (tests/blob-stub.ts),
  // so no real Blob object is ever written; the stub's putCalls prove it.
  const previousBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-only-blob-token";
  const pdf = Buffer.from("%PDF-1.4\nTEST ONLY document\n");
  async function uploadDocument(
    targetOrigin: string,
    cookie: string,
    requestId: string,
    body: Buffer,
    contentType = "application/pdf",
    ip?: string,
  ) {
    // Prompt J Run 4 (H3-3): fileName/category travel in request headers
    // now, not the URL query string — the query form is refused (400)
    // below, so a stale caller fails loudly instead of leaking document
    // metadata into edge/proxy logs, history and referers.
    return fetch(
      targetOrigin + `/api/feasibility/${requestId}/documents`,
      {
        method: "POST",
        headers: {
          "content-type": contentType,
          cookie,
          "x-feasibility-filename": encodeURIComponent("test-only.pdf"),
          "x-feasibility-category": encodeURIComponent("TEST ONLY"),
          ...(ip ? { "x-forwarded-for": ip } : {}),
        },
        body,
      },
    );
  }
  async function miniRequest(
    path: string,
    method = "GET",
    cookie = "",
    body?: unknown,
    ip?: string,
  ) {
    return fetch(miniOrigin + "/api" + path, {
      method,
      headers: {
        "content-type": "application/json",
        cookie,
        ...(ip ? { "x-forwarded-for": ip } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  async function seedRateLimitBucket(
    action: string,
    subject: string,
    count: number,
  ) {
    // Seed both the current minute and the next, so the test survives a
    // minute-boundary rollover between seeding and requesting. The upsert
    // matters for the global bucket, which earlier mini-app requests have
    // already incremented in the current window.
    const now = new Date();
    const windowMs = 60 * 1000;
    for (const offset of [0, windowMs]) {
      await db
        .insert(authRateLimits)
        .values({
          action,
          subjectHash: subject,
          windowStartedAt: rateLimitWindowStart(
            new Date(now.getTime() + offset),
            windowMs,
          ),
          requestCount: count,
        })
        .onConflictDoUpdate({
          target: [
            authRateLimits.action,
            authRateLimits.subjectHash,
            authRateLimits.windowStartedAt,
          ],
          set: { requestCount: count },
        });
    }
  }
  // Task 1 (F6, request half) — a society may create 5 feasibility requests
  // a day; the 6th is refused and creates nothing.
  const q = await account("SOCIETY", 90);
  const [qSociety] = await db
    .select()
    .from(societies)
    .where(eq(societies.organizationId, q.org.id));
  for (let i = 1; i <= 5; i++) {
    assert.equal(
      (await request("/feasibility", "POST", q.cookie, details)).status,
      201,
      `feasibility create ${i} of 5`,
    );
    checks++;
  }
  assert.equal(
    (await request("/feasibility", "POST", q.cookie, details)).status,
    429,
    "the 6th feasibility request in a day is refused",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityRequests)
        .where(eq(feasibilityRequests.societyId, qSociety.id))
    ).length,
    5,
    "a refused feasibility create writes no row",
  );
  checks++;
  // Task 3 (F6, document half) + Task 4 upload-guard re-checks. The guard
  // refusals run first: they happen before the quota check, so an invalid
  // upload consumes no quota.
  const d = await account("SOCIETY", 91);
  resetPutCalls();
  const docFeasible = await request("/feasibility", "POST", d.cookie, details);
  assert.equal(docFeasible.status, 201);
  checks++;
  const docRequest = ((await docFeasible.json()) as any).request;
  // PNG declared, PDF bytes inside: the magic-byte check refuses it.
  assert.equal(
    (await uploadDocument(origin, d.cookie, docRequest.id, pdf, "image/png"))
      .status,
    400,
  );
  checks++;
  // A type outside the allowlist is refused before the body is read.
  assert.equal(
    (
      await uploadDocument(
        origin,
        d.cookie,
        docRequest.id,
        Buffer.from("plain text"),
        "text/plain",
      )
    ).status,
    415,
  );
  checks++;
  // Over the 10 MB per-file limit.
  assert.equal(
    (
      await uploadDocument(
        origin,
        d.cookie,
        docRequest.id,
        Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]),
      )
    ).status,
    413,
  );
  checks++;
  // Prompt J Run 4 (H3-3): the old query-string form is refused outright
  // (400) — a stale caller fails loudly instead of silently leaking the
  // document name and category into logs. A guard refusal: no quota
  // consumed, no Blob object written.
  assert.equal(
    (
      await fetch(
        origin +
          `/api/feasibility/${docRequest.id}/documents?fileName=${encodeURIComponent("test-only.pdf")}&category=${encodeURIComponent("TEST ONLY")}`,
        {
          method: "POST",
          headers: { "content-type": "application/pdf", cookie: d.cookie },
          body: pdf,
        },
      )
    ).status,
    400,
    "fileName/category in the query string are refused",
  );
  checks++;
  assert.equal(putCalls.length, 0, "refused uploads wrote no Blob object");
  checks++;
  // A valid upload lands in private Blob storage with its SHA-256 recorded.
  assert.equal(
    (await uploadDocument(origin, d.cookie, docRequest.id, pdf)).status,
    201,
  );
  checks++;
  assert.equal(putCalls.length, 1);
  checks++;
  assert.equal(putCalls[0].access, "private");
  checks++;
  const [firstDoc] = await db
    .select()
    .from(feasibilityDocuments)
    .where(eq(feasibilityDocuments.requestId, docRequest.id));
  assert.equal(
    firstDoc.checksumSha256,
    createHash("sha256").update(pdf).digest("hex"),
  );
  checks++;
  // Uploads 2–8 succeed; the count after 8 proves the rows land.
  for (let i = 2; i <= 8; i++) {
    assert.equal(
      (await uploadDocument(origin, d.cookie, docRequest.id, pdf)).status,
      201,
      `document upload ${i} of 20`,
    );
    checks++;
  }
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityDocuments)
        .where(eq(feasibilityDocuments.requestId, docRequest.id))
    ).length,
    8,
    "document count after 8 uploads",
  );
  checks++;
  assert.equal(putCalls.length, 8, "Blob put calls after 8 uploads");
  checks++;
  // Uploads 9–20 succeed; the 21st is refused and writes nothing.
  for (let i = 9; i <= 20; i++) {
    assert.equal(
      (await uploadDocument(origin, d.cookie, docRequest.id, pdf)).status,
      201,
      `document upload ${i} of 20`,
    );
    checks++;
  }
  assert.equal(
    (await uploadDocument(origin, d.cookie, docRequest.id, pdf)).status,
    429,
    "the 21st document on one request is refused",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityDocuments)
        .where(eq(feasibilityDocuments.requestId, docRequest.id))
    ).length,
    20,
    "a refused upload writes no row",
  );
  checks++;
  assert.equal(putCalls.length, 20, "a refused upload writes no Blob object");
  checks++;
  // The 21st refusal above comes from the daily burst bucket. Prove the
  // hard count cap binds on its own: empty the burst bucket and try again —
  // the bucket allows it, the count (20 of 20) still refuses it.
  await db
    .delete(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, "FEASIBILITY_DOCUMENT"),
        eq(
          authRateLimits.subjectHash,
          authRateLimitSubject("feasibility-request", docRequest.id),
        ),
      ),
    );
  assert.equal(
    (await uploadDocument(origin, d.cookie, docRequest.id, pdf)).status,
    429,
    "the count cap refuses a 21st document even with a fresh burst bucket",
  );
  checks++;
  assert.equal(putCalls.length, 20);
  checks++;
  // The cap is per request, not per society: a second request for the same
  // society accepts a document.
  const secondFeasible = await request(
    "/feasibility",
    "POST",
    d.cookie,
    details,
  );
  assert.equal(secondFeasible.status, 201);
  checks++;
  const secondRequest = ((await secondFeasible.json()) as any).request;
  assert.equal(
    (await uploadDocument(origin, d.cookie, secondRequest.id, pdf)).status,
    201,
  );
  checks++;
  // Prompt J Run 2 follow-up, Task 3 (C1) — the 20-document cap was
  // raceable: the old count-then-insert let concurrent uploads all pass
  // the check. Prove the reservation holds: seed 19 AVAILABLE documents,
  // empty the burst bucket (so only the count cap can refuse), then fire
  // 10 uploads at once — exactly 1 succeeds and the request ends at 20
  // AVAILABLE documents, with exactly 1 more Blob object written. Under
  // the old code the 10 would all have read 19 and inserted, ending
  // above 20.
  const raceFeasible = await request(
    "/feasibility",
    "POST",
    d.cookie,
    details,
  );
  assert.equal(raceFeasible.status, 201);
  checks++;
  const raceRequest = ((await raceFeasible.json()) as any).request;
  for (let i = 1; i <= 19; i++) {
    assert.equal(
      (await uploadDocument(origin, d.cookie, raceRequest.id, pdf)).status,
      201,
      `race seed document upload ${i} of 19`,
    );
    checks++;
  }
  await db
    .delete(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, "FEASIBILITY_DOCUMENT"),
        eq(
          authRateLimits.subjectHash,
          authRateLimitSubject("feasibility-request", raceRequest.id),
        ),
      ),
    );
  const racePutCallsBefore = putCalls.length;
  const raceResults = await Promise.all(
    Array.from({ length: 10 }, () =>
      uploadDocument(origin, d.cookie, raceRequest.id, pdf),
    ),
  );
  assert.deepEqual(
    raceResults.map((row) => row.status).sort(),
    [201, 429, 429, 429, 429, 429, 429, 429, 429, 429],
    "exactly one of 10 concurrent uploads past 19 documents succeeds",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityDocuments)
        .where(
          and(
            eq(feasibilityDocuments.requestId, raceRequest.id),
            eq(feasibilityDocuments.status, "AVAILABLE"),
          ),
        )
    ).length,
    20,
    "concurrent uploads never leave more than 20 AVAILABLE documents",
  );
  checks++;
  assert.equal(
    putCalls.length,
    racePutCallsBefore + 1,
    "refused concurrent uploads write no Blob object",
  );
  checks++;
  // Prompt J Run 2 follow-up, Task 11 (C4) — feasibility creation has a
  // rate but no cap. Society q already holds 5 open DRAFTs from the L
  // test above, so with a fresh creation bucket the next create must
  // still be refused — by the open-request cap, not the rate — and must
  // write no row.
  async function clearFeasibilityCreateBucket() {
    await db
      .delete(authRateLimits)
      .where(
        and(
          eq(authRateLimits.action, "FEASIBILITY_CREATE"),
          eq(
            authRateLimits.subjectHash,
            authRateLimitSubject("organization", q.org.id),
          ),
        ),
      );
  }
  await clearFeasibilityCreateBucket();
  assert.equal(
    (await request("/feasibility", "POST", q.cookie, details)).status,
    429,
    "a 6th open feasibility request is refused by the cap, not the rate",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityRequests)
        .where(eq(feasibilityRequests.societyId, qSociety.id))
    ).length,
    5,
    "a cap-refused feasibility create writes no row",
  );
  checks++;
  // Stale DRAFTs close automatically: backdate one of q's drafts 31 days
  // (past the 30-day window) and run the close — exactly that draft
  // closes, with closedAt set and a history row; the recent drafts stay.
  const [staleCandidate] = await db
    .select()
    .from(feasibilityRequests)
    .where(eq(feasibilityRequests.societyId, qSociety.id))
    .limit(1);
  const staleAt = new Date(Date.now() - 31 * 24 * 60 * 60 * 1000);
  await db
    .update(feasibilityRequests)
    .set({ updatedAt: staleAt, createdAt: staleAt })
    .where(eq(feasibilityRequests.id, staleCandidate.id));
  const closedStale = await closeStaleDraftFeasibilityRequests({
    changedByUserId: admin.id,
  });
  assert.equal(closedStale.length, 1, "exactly the stale draft closes");
  checks++;
  assert.equal(closedStale[0].id, staleCandidate.id);
  checks++;
  const [closedRequest] = await db
    .select()
    .from(feasibilityRequests)
    .where(eq(feasibilityRequests.id, staleCandidate.id));
  assert.equal(closedRequest.status, "CLOSED");
  checks++;
  assert.ok(closedRequest.closedAt);
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityStatusHistory)
        .where(
          and(
            eq(feasibilityStatusHistory.requestId, staleCandidate.id),
            eq(feasibilityStatusHistory.toStatus, "CLOSED"),
          ),
        )
    ).length,
    1,
    "the auto-close is recorded in the status history",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityRequests)
        .where(
          and(
            eq(feasibilityRequests.societyId, qSociety.id),
            eq(feasibilityRequests.status, "DRAFT"),
          ),
        )
    ).length,
    4,
    "recent drafts are not auto-closed",
  );
  checks++;
  // The manual trigger is ADMIN-only and reports nothing left to close.
  assert.equal(
    (
      await request(
        "/admin/feasibility/close-stale-drafts",
        "POST",
        q.cookie,
        {},
      )
    ).status,
    403,
    "a society cannot trigger the stale-draft close",
  );
  checks++;
  const closeTrigger = await request(
    "/admin/feasibility/close-stale-drafts",
    "POST",
    adminCookie,
    {},
  );
  assert.equal(closeTrigger.status, 200);
  checks++;
  assert.equal(((await closeTrigger.json()) as any).closedCount, 0);
  checks++;
  // The closed draft freed a slot: with a fresh bucket, creating again
  // succeeds and the society is back at 5 open requests.
  await clearFeasibilityCreateBucket();
  assert.equal(
    (await request("/feasibility", "POST", q.cookie, details)).status,
    201,
    "closing a request frees an open-request slot",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(feasibilityRequests)
        .where(
          and(
            eq(feasibilityRequests.societyId, qSociety.id),
            eq(feasibilityRequests.status, "DRAFT"),
          ),
        )
    ).length,
    5,
    "the society is back at 5 open requests after the freed slot is reused",
  );
  checks++;
  // Task 1 — the standard tier, on the mini-app (production router
  // composition, trust proxy on). Each test uses its own TEST-NET-3 client
  // IP so the per-IP buckets never leak between tests.
  const reg = await account("SOCIETY", 92);
  const standardIp = "203.0.113.10";
  // Regression happy path: login, create a feasibility request, upload a
  // document — all succeed under the new limits.
  const miniLogin = await miniRequest(
    "/auth/login",
    "POST",
    "",
    { email: reg.user.email, password: "old-password-test" },
    standardIp,
  );
  assert.equal(miniLogin.status, 200);
  checks++;
  const miniCookie = miniLogin.headers.get("set-cookie")!.split(";")[0];
  const miniFeasible = await miniRequest(
    "/feasibility",
    "POST",
    miniCookie,
    details,
    standardIp,
  );
  assert.equal(miniFeasible.status, 201);
  checks++;
  const miniRequestId = ((await miniFeasible.json()) as any).request.id;
  assert.equal(
    (
      await uploadDocument(
        miniOrigin,
        miniCookie,
        miniRequestId,
        pdf,
        "application/pdf",
        standardIp,
      )
    ).status,
    201,
  );
  checks++;
  // Per-IP cap: seed the IP bucket to 99 for this minute and the next, so
  // the next request is the 100th (allowed) and the one after is refused.
  // Prompt J Run 2 follow-up, Task 8 (B4): the mini-app sign-in above
  // revoked reg.cookie (login revokes prior sessions), so these checks
  // use miniCookie — the live session — not the revoked one.
  const cappedIp = "203.0.113.11";
  await seedRateLimitBucket(
    "STANDARD_REQUEST",
    authRateLimitSubject(cappedIp, "*"),
    99,
  );
  assert.equal(
    (await miniRequest("/auth/me", "GET", miniCookie, undefined, cappedIp))
      .status,
    200,
  );
  checks++;
  assert.equal(
    (await miniRequest("/auth/me", "GET", miniCookie, undefined, cappedIp))
      .status,
    429,
    "the 101st request from one IP in a minute is refused",
  );
  checks++;
  // A different IP is unaffected by the first IP's cap.
  assert.equal(
    (
      await miniRequest(
        "/auth/me",
        "GET",
        miniCookie,
        undefined,
        "203.0.113.12",
      )
    ).status,
    200,
  );
  checks++;
  // Reset-password limit: the same wrong token 6 times — the first five are
  // refused as invalid tokens (400), the sixth hits the per-token bucket.
  const resetIp = "203.0.113.31";
  const wrongToken = "0".repeat(64);
  for (let i = 1; i <= 5; i++) {
    assert.equal(
      (
        await miniRequest(
          "/auth/reset-password",
          "POST",
          "",
          { token: wrongToken, password: "new-password-test" },
          resetIp,
        )
      ).status,
      400,
      `wrong reset token attempt ${i} of 5`,
    );
    checks++;
  }
  assert.equal(
    (
      await miniRequest(
        "/auth/reset-password",
        "POST",
        "",
        { token: wrongToken, password: "new-password-test" },
        resetIp,
      )
    ).status,
    429,
    "the 6th reset attempt for one token is refused",
  );
  checks++;
  // Per-IP bucket: 51 distinct wrong tokens — the 51st hits the per-IP cap.
  const resetFloodIp = "203.0.113.32";
  // Tokens start at 1, not 0: String(0).padStart(64, "0") is the all-zeros
  // token the per-token test above already exhausted (5 uses + 1 refusal),
  // so reusing it here would trip the per-token bucket instead of proving
  // the per-IP bucket. Tokens 1..50 are all distinct from it.
  for (let i = 0; i < 50; i++) {
    assert.equal(
      (
        await miniRequest(
          "/auth/reset-password",
          "POST",
          "",
          {
            token: String(i + 1).padStart(64, "0"),
            password: "new-password-test",
          },
          resetFloodIp,
        )
      ).status,
      400,
      `distinct wrong reset token ${i + 1} of 50`,
    );
    checks++;
  }
  assert.equal(
    (
      await miniRequest(
        "/auth/reset-password",
        "POST",
        "",
        { token: "9".repeat(64), password: "new-password-test" },
        resetFloodIp,
      )
    ).status,
    429,
    "the 51st reset attempt from one IP is refused",
  );
  checks++;
  // Logout is deliberately NOT rate-limited (clearSession only deletes the
  // presented session): three logouts in a row all succeed. Uses a fresh
  // account's cookie: miniCookie must stay live for the global-cap check
  // below, and a further sign-in for reg's user would revoke it
  // (Prompt J Run 2 follow-up, Task 8 (B4) — login revokes prior
  // sessions), so the logout test gets its own user.
  const logoutAccount = await account("SOCIETY", 93);
  const logoutIp = "203.0.113.33";
  for (let i = 1; i <= 3; i++) {
    assert.equal(
      (
        await miniRequest(
          "/auth/logout",
          "POST",
          logoutAccount.cookie,
          {},
          logoutIp,
        )
      ).status,
      204,
      `logout ${i} of 3`,
    );
    checks++;
  }
  // Prompt J Run 4 (H3-4): a JSON session cookie (j:{...}) used to throw
  // inside hashToken, so /auth/me and /auth/logout 500d — logout failing
  // with the session and the cookie alive. A non-string cookie is now
  // treated as no session: 401 for authed reads, and logout still
  // succeeds (204) and clears the cookie. There is no bypass here — the
  // throw used to happen before any DB lookup.
  const jsonCookie = "renova_session=j:{}";
  assert.equal(
    (await request("/auth/me", "GET", jsonCookie)).status,
    401,
    "a JSON session cookie reads as no session, not a 500",
  );
  checks++;
  assert.equal(
    (await request("/auth/sessions", "GET", jsonCookie)).status,
    401,
    "a JSON session cookie lists no sessions, not a 500",
  );
  checks++;
  const jsonLogout = await request("/auth/logout", "POST", jsonCookie, {});
  assert.equal(
    jsonLogout.status,
    204,
    "logout with a JSON session cookie still succeeds",
  );
  checks++;
  assert.match(
    jsonLogout.headers.get("set-cookie") ?? "",
    /renova_session=/,
    "logout with a JSON session cookie still clears the cookie",
  );
  checks++;
  // Global cap, LAST (H4): the global bucket caps ANONYMOUS traffic
  // only, so an anonymous flood cannot lock out signed-in users.
  // Seeded to 999: authenticated requests from rotating IPs still pass
  // (they never charge the global bucket); anonymous requests charge
  // it — the 1000th is allowed through the limiter (401 from the
  // route), the 1001st is refused 429. After this the global bucket
  // is full, so no further mini-app request may follow.
  await seedRateLimitBucket(
    "STANDARD_REQUEST_GLOBAL",
    authRateLimitSubject("global", "standard"),
    999,
  );
  assert.equal(
    (
      await miniRequest(
        "/auth/me",
        "GET",
        miniCookie,
        undefined,
        "203.0.113.13",
      )
    ).status,
    200,
  );
  checks++;
  assert.equal(
    (
      await miniRequest(
        "/auth/me",
        "GET",
        miniCookie,
        undefined,
        "203.0.113.14",
      )
    ).status,
    200,
    "authenticated IP rotation is not locked out by the global cap (H4)",
  );
  checks++;
  assert.equal(
    (await miniRequest("/auth/me", "GET", "", undefined, "203.0.113.15"))
      .status,
    401,
  );
  checks++;
  const capped = await miniRequest(
    "/auth/me",
    "GET",
    "",
    undefined,
    "203.0.113.16",
  );
  assert.equal(
    capped.status,
    429,
    "anonymous IP rotation does not beat the global cap",
  );
  assert.ok(
    Number(capped.headers.get("retry-after")) >= 1,
    "429 carries Retry-After",
  );
  checks++;
  if (previousBlobToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
  else process.env.BLOB_READ_WRITE_TOKEN = previousBlobToken;
  checks += await testAuthDelivery(origin);
  const concurrentEnquiries = await Promise.all(
    Array.from({ length: 8 }, () =>
      request("/enquiries", "POST", "", {
        name: "TEST ONLY concurrent enquiry",
        organizationName: "TEST ONLY society",
        email: "concurrent-enquiry@example.invalid",
        phone: "9000000000",
        city: "Mumbai",
        actorType: "Housing Society",
        message: "TEST ONLY rate-limit regression",
        consent: true,
      }),
    ),
  );
  assert.equal(
    concurrentEnquiries.filter((row) => row.status === 201).length,
    5,
    "concurrent enquiries must not exceed five submissions per fingerprint/hour",
  );
  checks++;
  assert.equal(
    concurrentEnquiries.filter((row) => row.status === 429).length,
    3,
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(enquiries)
        .where(eq(enquiries.email, "concurrent-enquiry@example.invalid"))
    ).length,
    5,
  );
  checks++;
  // Prompt H, Task 5 (F5): the global enquiry rate limit. 21 submissions
  // with rotating emails from one forwarded IP (TEST-NET-3 documentation
  // address, never a real client): the fingerprint cap (5/hour per
  // IP+email) never fires because every email is different; the per-IP
  // bucket (20/hour) fires on the 21st. The global bucket is proven by
  // counting — it must grow by exactly 21 across these submissions. The
  // 429 body is masked by this suite's test error handler by design; the
  // production handler returns "Too many requests. Please try again later."
  const forwardedIp = "203.0.113.99";
  const windowStartedAt = rateLimitWindowStart(new Date(), 60 * 60 * 1000);
  const globalSubject = authRateLimitSubject("global", "enquiries");
  const globalCount = async () => {
    const [row] = await db
      .select({ value: authRateLimits.requestCount })
      .from(authRateLimits)
      .where(
        and(
          eq(authRateLimits.action, "ENQUIRY_SUBMIT_GLOBAL"),
          eq(authRateLimits.subjectHash, globalSubject),
          eq(authRateLimits.windowStartedAt, windowStartedAt),
        ),
      );
    return row?.value ?? 0;
  };
  const globalBefore = await globalCount();
  const rateLimitStatuses: number[] = [];
  for (let index = 0; index < 21; index += 1) {
    const submitted = await fetch(origin + "/api/enquiries", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": forwardedIp,
      },
      body: JSON.stringify({
        name: "TEST ONLY rate limit",
        organizationName: "TEST ONLY society",
        email: `rate-limit-${index}@example.invalid`,
        phone: "9000000000",
        city: "Mumbai",
        actorType: "Housing Society",
        message: "TEST ONLY global rate limit check",
        consent: true,
      }),
    });
    rateLimitStatuses.push(submitted.status);
  }
  assert.equal(
    rateLimitStatuses.filter((status) => status === 201).length,
    20,
  );
  checks++;
  assert.equal(
    rateLimitStatuses.filter((status) => status === 429).length,
    1,
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(enquiries)
        .where(
          ilike(enquiries.email, "rate-limit-%@example.invalid"),
        )
    ).length,
    20,
    "the 21st submission must not create an enquiry",
  );
  checks++;
  // The global bucket grows by 20, not 21: the 21st submission is rejected
  // by the per-IP bucket first and never reaches the global bucket — by
  // design, so one abusive IP cannot consume the shared global budget with
  // requests that create no enquiry and no email.
  assert.equal(await globalCount(), globalBefore + 20);
  checks++;
  // Prompt J Run 2 follow-up, Task 10 (C3): the rate-limit table is pruned.
  // An expired bucket (window started 8 days ago — older than the longest
  // window, the 7-day PRIVACY_STATUS window from B7) is deleted; a live
  // bucket (window started in the current hour) is kept. The prune never
  // deletes a live bucket.
  const pruneExpiredSubject = authRateLimitSubject(
    "203.0.113.200",
    "prune-expired@example.invalid",
  );
  const pruneLiveSubject = authRateLimitSubject(
    "203.0.113.201",
    "prune-live@example.invalid",
  );
  await db.insert(authRateLimits).values([
    {
      action: "LOGIN",
      subjectHash: pruneExpiredSubject,
      windowStartedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      requestCount: 3,
    },
    {
      action: "LOGIN",
      subjectHash: pruneLiveSubject,
      windowStartedAt: rateLimitWindowStart(new Date(), 60 * 60 * 1000),
      requestCount: 2,
    },
  ]);
  const pruned = await pruneExpiredRateLimitBuckets(db);
  assert.equal(pruned.deleted, 1, "the prune deletes only the expired bucket");
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(authRateLimits)
        .where(eq(authRateLimits.subjectHash, pruneExpiredSubject))
    ).length,
    0,
    "the expired bucket is gone",
  );
  checks++;
  assert.equal(
    (
      await db
        .select()
        .from(authRateLimits)
        .where(eq(authRateLimits.subjectHash, pruneLiveSubject))
    ).length,
    1,
    "the live bucket is kept",
  );
  checks++;
  // Prompt J Run 4 (C3 residual + N5 + N1): the scheduled prune trigger
  // Vercel Cron can actually call — GET /admin/rate-limits/prune-cron,
  // cron-secret-guarded (Cron invokes GET only and cannot hold an Admin
  // session, so the old POST-to-an-admin-endpoint path could never run).
  // One daily run now prunes all three growth paths: expired rate-limit
  // buckets, expired auth sessions/tokens, and unverified accounts older
  // than 72h. The endpoint lives on the production router composition
  // (routes/index.ts), so it is exercised through the mini app.
  const previousCronSecret = process.env.RENOVA_CRON_SECRET;
  const previousVercelCronSecret = process.env.CRON_SECRET;
  process.env.RENOVA_CRON_SECRET = "TEST-ONLY-cron-secret-0123456789abcdef";
  delete process.env.CRON_SECRET;
  try {
    const cronIp = "203.0.113.210";
    const cronFetch = (secret?: string) =>
      fetch(miniOrigin + "/api/admin/rate-limits/prune-cron", {
        method: "GET",
        headers: {
          ...(secret ? { "x-renova-cron-secret": secret } : {}),
          "x-forwarded-for": cronIp,
        },
      });
    // No secret and a wrong secret answer alike: 503, no oracle about
    // which is missing.
    assert.equal(
      (await cronFetch()).status,
      503,
      "the prune cron without a secret is refused",
    );
    checks++;
    assert.equal(
      (await cronFetch("wrong-secret")).status,
      503,
      "the prune cron with a wrong secret is refused",
    );
    checks++;
    // One seeded row per prune path.
    const pruneCronSubject = authRateLimitSubject(
      "203.0.113.211",
      "prune-cron-expired@example.invalid",
    );
    await db.insert(authRateLimits).values({
      action: "LOGIN",
      subjectHash: pruneCronSubject,
      windowStartedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000),
      requestCount: 3,
    });
    const [staleUser] = await db
      .insert(users)
      .values({
        email: "prune-stale@example.invalid",
        displayName: "TEST ONLY stale unverified",
        role: "SOCIETY",
        passwordHash: hashPassword("test-only-stale"),
        emailVerifiedAt: null,
        isActive: false,
        createdAt: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000),
      })
      .returning();
    await db.insert(authSessions).values({
      userId: a.user.id,
      tokenHash: "TEST-ONLY-expired-session-hash",
      expiresAt: new Date(Date.now() - 1000),
    });
    await db.insert(authTokens).values({
      userId: a.user.id,
      purpose: "PASSWORD_RESET",
      tokenHash: "TEST-ONLY-expired-token-hash",
      expiresAt: new Date(Date.now() - 1000),
    });
    const cronRun = await cronFetch("TEST-ONLY-cron-secret-0123456789abcdef");
    assert.equal(cronRun.status, 200);
    checks++;
    const cronBody = (await cronRun.json()) as any;
    assert.ok(
      cronBody.deletedRateLimitBuckets >= 1,
      "the cron run prunes expired rate-limit buckets",
    );
    checks++;
    assert.ok(
      cronBody.deletedExpiredSessions >= 1,
      "the cron run prunes expired auth sessions",
    );
    checks++;
    assert.ok(
      cronBody.deletedExpiredTokens >= 1,
      "the cron run prunes expired auth tokens",
    );
    checks++;
    assert.ok(
      cronBody.deletedUnverifiedAccounts >= 1,
      "the cron run prunes unverified accounts older than 72h",
    );
    checks++;
    assert.equal(
      (
        await db
          .select()
          .from(authRateLimits)
          .where(eq(authRateLimits.subjectHash, pruneCronSubject))
      ).length,
      0,
      "the seeded expired bucket is gone",
    );
    checks++;
    assert.equal(
      (
        await db
          .select()
          .from(authSessions)
          .where(eq(authSessions.tokenHash, "TEST-ONLY-expired-session-hash"))
      ).length,
      0,
      "the seeded expired session is gone",
    );
    checks++;
    assert.equal(
      (
        await db
          .select()
          .from(authTokens)
          .where(eq(authTokens.tokenHash, "TEST-ONLY-expired-token-hash"))
      ).length,
      0,
      "the seeded expired token is gone",
    );
    checks++;
    assert.equal(
      (await db.select().from(users).where(eq(users.id, staleUser.id)))
        .length,
      0,
      "the seeded stale unverified account is gone",
    );
    checks++;
    // The admin POST endpoint runs the same three prunes: a second run
    // immediately after finds nothing left to delete.
    const manualPrune = await miniRequest(
      "/admin/rate-limits/prune",
      "POST",
      adminCookie,
      {},
      cronIp,
    );
    assert.equal(manualPrune.status, 200);
    checks++;
    const manualBody = (await manualPrune.json()) as any;
    assert.equal(manualBody.deletedRateLimitBuckets, 0);
    checks++;
    assert.equal(manualBody.deletedExpiredSessions, 0);
    checks++;
    assert.equal(manualBody.deletedExpiredTokens, 0);
    checks++;
    assert.equal(manualBody.deletedUnverifiedAccounts, 0);
    checks++;
  } finally {
    if (previousCronSecret === undefined)
      delete process.env.RENOVA_CRON_SECRET;
    else process.env.RENOVA_CRON_SECRET = previousCronSecret;
    if (previousVercelCronSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previousVercelCronSecret;
  }
  checks += await testSandboxAndEmail(
    origin,
    a.cookie,
    b.cookie,
    pmc.cookie,
    adminCookie,
  );
  assert.equal((await request("/auth/me", "GET", pmc.cookie)).status, 200);
  checks++;
  await db
    .update(authSessions)
    .set({ expiresAt: new Date(Date.now() - 1000) })
    .where(eq(authSessions.userId, pmc.user.id));
  assert.equal((await request("/auth/me", "GET", pmc.cookie)).status, 401);
  checks++;
  assert.equal((await request("/auth/me", "GET", a.cookie)).status, 200);
  checks++;
  assert.equal(
    (await request("/auth/logout", "POST", a.cookie, {})).status,
    204,
  );
  checks++;
  assert.equal((await request("/auth/me", "GET", a.cookie)).status, 401);
  checks++;
  // Prompt J Run 2 follow-up, Tasks 7+8 (B1/B4) — per-account failure
  // counting, OTP / reset-token survival, session rotation.
  // Each scenario uses its own TEST-NET-3 client IP (X-Forwarded-For;
  // the app trusts one proxy hop) so the per-IP buckets never leak
  // between scenarios or into the shared 127.0.0.1 bucket the rest of
  // the suite uses.
  async function requestAs(
    path: string,
    method: string,
    cookie: string,
    body: unknown,
    ip: string,
  ) {
    return fetch(origin + "/api" + path, {
      method,
      headers: {
        "content-type": "application/json",
        cookie,
        "x-forwarded-for": ip,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }
  function cookieOf(response: {
    headers: { get(name: string): string | null };
  }): string {
    const header = response.headers.get("set-cookie");
    assert.ok(header, "sign-in must set a session cookie");
    return header.split(";")[0];
  }
  async function verifiedUser(email: string, password: string) {
    const [user] = await db
      .insert(users)
      .values({
        email,
        displayName: `TEST ONLY ${email}`,
        role: "SOCIETY",
        passwordHash: hashPassword(password),
        emailVerifiedAt: new Date(),
      })
      .returning();
    return user;
  }
  async function unverifiedUserWithOtp(email: string) {
    const [user] = await db
      .insert(users)
      .values({
        email,
        displayName: `TEST ONLY ${email}`,
        role: "SOCIETY",
        passwordHash: hashPassword("victim-password-test"),
        isActive: false,
      })
      .returning();
    const issued = issueEmailOtp(user.id);
    await db.insert(authTokens).values({
      userId: user.id,
      purpose: "EMAIL_VERIFICATION",
      tokenHash: issued.tokenHash,
      expiresAt: issued.expiresAt,
    });
    return { user, otp: issued.otp };
  }
  async function seedAccountBucket(
    action: string,
    email: string,
    count: number,
    windowMs: number,
  ) {
    // Seed the current window and the next, so the test survives a
    // window-boundary rollover between seeding and requesting.
    const now = new Date();
    for (const offset of [0, windowMs]) {
      await db
        .insert(authRateLimits)
        .values({
          action,
          subjectHash: authRateLimitSubject("account", email),
          windowStartedAt: rateLimitWindowStart(
            new Date(now.getTime() + offset),
            windowMs,
          ),
          requestCount: count,
        })
        .onConflictDoUpdate({
          target: [
            authRateLimits.action,
            authRateLimits.subjectHash,
            authRateLimits.windowStartedAt,
          ],
          set: { requestCount: count },
        });
    }
  }
  // H1 — login: the per-account bucket is charged before the password
  // check; after 10 bad logins the budget is spent and even the
  // correct password is refused (429) until the window passes (the
  // bucket is cleared directly here to simulate that).
  const v1 = await verifiedUser(
    "b1-victim-login@example.invalid",
    "victim-password-test",
  );
  const loginAttackerIp = "203.0.113.51";
  const loginVictimIp = "203.0.113.52";
  for (let i = 1; i <= 10; i++) {
    assert.equal(
      (
        await requestAs(
          "/auth/login",
          "POST",
          "",
          { email: v1.email, password: "wrong-password" },
          loginAttackerIp,
        )
      ).status,
      401,
      `bad login ${i} of 10 against the victim's email`,
    );
    checks++;
  }
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: v1.email, password: "wrong-password" },
        loginAttackerIp,
      )
    ).status,
    429,
    "the 11th bad login is refused",
  );
  checks++;
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: v1.email, password: "victim-password-test" },
        loginVictimIp,
      )
    ).status,
    429,
    "the correct password is refused once the budget is spent",
  );
  checks++;
  await db
    .delete(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, "LOGIN"),
        eq(
          authRateLimits.subjectHash,
          authRateLimitSubject("account", v1.email),
        ),
      ),
    );
  const v1Login = await requestAs(
    "/auth/login",
    "POST",
    "",
    { email: v1.email, password: "victim-password-test" },
    loginVictimIp,
  );
  assert.equal(v1Login.status, 200, "sign-in works after the window");
  checks++;
  const v1Cookie = cookieOf(v1Login);
  assert.equal((await request("/auth/me", "GET", v1Cookie)).status, 200);
  checks++;
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: v1.email, password: "wrong-password" },
        loginAttackerIp,
      )
    ).status,
    401,
    "a bad login after sign-in is a 401 again (success cleared the bucket)",
  );
  checks++;
  // B1 — a bad login against an UNKNOWN email charges no per-account
  // bucket: there is no credential to fail against.
  const unknownEmail = "b1-unknown@example.invalid";
  for (let i = 1; i <= 10; i++) {
    assert.equal(
      (
        await requestAs(
          "/auth/login",
          "POST",
          "",
          { email: unknownEmail, password: "wrong-password" },
          loginAttackerIp,
        )
      ).status,
      401,
      `bad login ${i} of 10 against an unknown email`,
    );
    checks++;
  }
  assert.equal(
    (
      await db
        .select()
        .from(authRateLimits)
        .where(
          and(
            eq(authRateLimits.action, "LOGIN"),
            eq(
              authRateLimits.subjectHash,
              authRateLimitSubject("account", unknownEmail),
            ),
          ),
        )
    ).length,
    0,
    "unknown emails leave no per-account failure bucket",
  );
  checks++;
  // B1 — CAPTCHA hook: with the flag on, the 5th failure (the threshold)
  // is refused with 429 instead of 401; with the flag off again the
  // victim signs in with the right password.
  const v2 = await verifiedUser(
    "b1-victim-challenge@example.invalid",
    "victim-password-test",
  );
  const challengeIp = "203.0.113.53";
  const previousChallengeEnabled = process.env.RENOVA_AUTH_CHALLENGE_ENABLED;
  process.env.RENOVA_AUTH_CHALLENGE_ENABLED = "true";
  try {
    for (let i = 1; i <= 4; i++) {
      assert.equal(
        (
          await requestAs(
            "/auth/login",
            "POST",
            "",
            { email: v2.email, password: "wrong-password" },
            challengeIp,
          )
        ).status,
        401,
        `bad login ${i} of 4 below the challenge threshold`,
      );
      checks++;
    }
    assert.equal(
      (
        await requestAs(
          "/auth/login",
          "POST",
          "",
          { email: v2.email, password: "wrong-password" },
          challengeIp,
        )
      ).status,
      429,
      "the 5th bad login requires a challenge",
    );
    checks++;
  } finally {
    if (previousChallengeEnabled === undefined)
      delete process.env.RENOVA_AUTH_CHALLENGE_ENABLED;
    else process.env.RENOVA_AUTH_CHALLENGE_ENABLED = previousChallengeEnabled;
  }
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: v2.email, password: "victim-password-test" },
        "203.0.113.54",
      )
    ).status,
    200,
    "the victim signs in once the challenge flag is off again",
  );
  checks++;
  // B1 — resend / forgot scenarios need the email provider on. Intercept
  // Resend the same way testAuthDelivery does: the provider is switched
  // on with a test-only key and fetch is stubbed for api.resend.com, so
  // no test email ever leaves the process.
  const emailEnvKeys = [
    "RENOVA_EMAIL_PROVIDER",
    "RESEND_API_KEY",
    "RENOVA_APP_URL",
    "RENOVA_EMAIL_FROM",
  ] as const;
  const previousEmailEnv = Object.fromEntries(
    emailEnvKeys.map((key) => [key, process.env[key]]),
  );
  process.env.RENOVA_EMAIL_PROVIDER = "resend";
  process.env.RESEND_API_KEY = "TEST-ONLY-no-real-provider-key";
  process.env.RENOVA_APP_URL = "https://qa.example.invalid";
  process.env.RENOVA_EMAIL_FROM = "TEST ONLY <no-mail@example.invalid>";
  const nativeFetchB1 = globalThis.fetch;
  const sentMail: Array<{ to: string[]; text: string }> = [];
  globalThis.fetch = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url === "https://api.resend.com/emails") {
      sentMail.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "TEST-ONLY-delivery" });
    }
    return nativeFetchB1(input, init);
  };
  try {
    const emailedCode = (email: string): string => {
      const message = [...sentMail]
        .reverse()
        .find(
          (row) =>
            row.to.includes(email) &&
            /verification code is \d{6}/.test(row.text),
        );
      assert.ok(message, `a verification email must reach ${email}`);
      return message.text.match(/verification code is (\d{6})/)![1];
    };
    const emailedResetToken = (email: string): string => {
      const message = [...sentMail]
        .reverse()
        .find(
          (row) => row.to.includes(email) && row.text.includes("#reset="),
        );
      assert.ok(message, `a reset email must reach ${email}`);
      const link = message.text.match(/https:\/\/\S+/)?.[0];
      assert.ok(link);
      return decodeURIComponent(
        new URL(link).hash.slice("#reset=".length),
      );
    };
    // H1 — OTP: 5 wrong codes invalidate the issued code; a resend
    // rotates a fresh code (the capped one is not re-sent).
    const v3 = await unverifiedUserWithOtp("b1-victim-otp@example.invalid");
    const otpAttackerIp = "203.0.113.61";
    const wrongOtp = v3.otp === "000000" ? "000001" : "000000";
    for (let i = 1; i <= 5; i++) {
      assert.equal(
        (
          await requestAs(
            "/auth/verify-email",
            "POST",
            "",
            { email: v3.user.email, otp: wrongOtp },
            otpAttackerIp,
          )
        ).status,
        400,
        `wrong code ${i} of 5 against the first code`,
      );
      checks++;
    }
    // The capped code is dead, so a resend rotates (the 60 s cooldown
    // is backdated past, as in the delivery suite).
    await db
      .update(authTokens)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(eq(authTokens.userId, v3.user.id));
    sentMail.length = 0;
    assert.equal(
      (
        await requestAs(
          "/auth/resend-verification",
          "POST",
          "",
          { email: v3.user.email },
          "203.0.113.62",
        )
      ).status,
      202,
    );
    checks++;
    assert.equal(sentMail.length, 1);
    checks++;
    const secondCode = emailedCode(v3.user.email);
    assert.equal(
      (
        await db
          .select()
          .from(authTokens)
          .where(eq(authTokens.userId, v3.user.id))
      ).every((row) => row.failedAttempts === 0 || row.usedAt !== null),
      true,
      "a resend after the cap rotates to a fresh token",
    );
    checks++;
    const secondWrongOtp = secondCode === "000000" ? "000001" : "000000";
    for (let i = 1; i <= 5; i++) {
      assert.equal(
        (
          await requestAs(
            "/auth/verify-email",
            "POST",
            "",
            { email: v3.user.email, otp: secondWrongOtp },
            otpAttackerIp,
          )
        ).status,
        400,
        `wrong code ${i} of 5 against the second code`,
      );
      checks++;
    }
    await db
      .update(authTokens)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(eq(authTokens.userId, v3.user.id));
    sentMail.length = 0;
    assert.equal(
      (
        await requestAs(
          "/auth/resend-verification",
          "POST",
          "",
          { email: v3.user.email },
          "203.0.113.62",
        )
      ).status,
      202,
    );
    checks++;
    const thirdCode = emailedCode(v3.user.email);
    // 10 charged attempts spent the per-account budget; simulate the
    // window passing, then the rotated code verifies.
    await db
      .delete(authRateLimits)
      .where(
        and(
          eq(authRateLimits.action, "VERIFY_EMAIL"),
          eq(
            authRateLimits.subjectHash,
            authRateLimitSubject("account", v3.user.email),
          ),
        ),
      );
    assert.equal(
      (
        await requestAs(
          "/auth/verify-email",
          "POST",
          "",
          { email: v3.user.email, otp: thirdCode },
          "203.0.113.63",
        )
      ).status,
      200,
      "the victim verifies with the rotated code",
    );
    checks++;
    // H1 — seeded-bucket proof for OTP: with the per-account bucket
    // already at its limit, both wrong and right codes are refused
    // (429) before any comparison.
    const v3b = await unverifiedUserWithOtp("b1-victim-seed@example.invalid");
    await seedAccountBucket(
      "VERIFY_EMAIL",
      v3b.user.email,
      10,
      10 * 60 * 1000,
    );
    const v3bWrongOtp = v3b.otp === "000000" ? "000001" : "000000";
    assert.equal(
      (
        await requestAs(
          "/auth/verify-email",
          "POST",
          "",
          { email: v3b.user.email, otp: v3bWrongOtp },
          "203.0.113.64",
        )
      ).status,
      429,
      "a wrong code past a full failure bucket is refused",
    );
    checks++;
    assert.equal(
      (
        await requestAs(
          "/auth/verify-email",
          "POST",
          "",
          { email: v3b.user.email, otp: v3b.otp },
          "203.0.113.65",
        )
      ).status,
      429,
      "the right code is refused while the budget is spent",
    );
    await db
      .delete(authRateLimits)
      .where(
        and(
          eq(authRateLimits.action, "VERIFY_EMAIL"),
          eq(
            authRateLimits.subjectHash,
            authRateLimitSubject("account", v3b.user.email),
          ),
        ),
      );
    assert.equal(
      (
        await requestAs(
          "/auth/verify-email",
          "POST",
          "",
          { email: v3b.user.email, otp: v3b.otp },
          "203.0.113.65",
        )
      ).status,
      200,
      "the right code verifies after the window",
    );
    checks++;
    checks++;
    // B1 — resend reuse: a resend of a still-live code re-sends the
    // SAME code, keeps exactly one live token, and the code from the
    // first email still verifies.
    const v4 = await unverifiedUserWithOtp("b1-victim-resend@example.invalid");
    await db
      .update(authTokens)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(eq(authTokens.userId, v4.user.id));
    sentMail.length = 0;
    assert.equal(
      (
        await requestAs(
          "/auth/resend-verification",
          "POST",
          "",
          { email: v4.user.email },
          "203.0.113.66",
        )
      ).status,
      202,
    );
    checks++;
    assert.equal(sentMail.length, 1);
    checks++;
    assert.equal(
      emailedCode(v4.user.email),
      v4.otp,
      "a resend re-sends the same code",
    );
    checks++;
    assert.equal(
      (
        await db
          .select()
          .from(authTokens)
          .where(
            and(
              eq(authTokens.userId, v4.user.id),
              eq(authTokens.purpose, "EMAIL_VERIFICATION"),
              isNull(authTokens.usedAt),
            ),
          )
      ).length,
      1,
      "a resend of a live code keeps exactly one live token",
    );
    checks++;
    assert.equal(
      (
        await requestAs(
          "/auth/verify-email",
          "POST",
          "",
          { email: v4.user.email, otp: v4.otp },
          "203.0.113.67",
        )
      ).status,
      200,
      "the code from the first email still verifies after a resend",
    );
    checks++;
    // B1 — forgot-password: a second forgot issues a second link but
    // the FIRST link still resets the password; using it consumes every
    // live reset link for the user.
    const r = await verifiedUser(
      "b1-victim-reset@example.invalid",
      "victim-password-test",
    );
    sentMail.length = 0;
    assert.equal(
      (
        await requestAs(
          "/auth/forgot-password",
          "POST",
          "",
          { email: r.email },
          "203.0.113.68",
        )
      ).status,
      202,
    );
    checks++;
    assert.equal(sentMail.length, 1);
    checks++;
    const resetToken1 = emailedResetToken(r.email);
    await db
      .update(authTokens)
      .set({ createdAt: new Date(Date.now() - 61_000) })
      .where(
        and(
          eq(authTokens.userId, r.id),
          eq(authTokens.purpose, "PASSWORD_RESET"),
        ),
      );
    sentMail.length = 0;
    assert.equal(
      (
        await requestAs(
          "/auth/forgot-password",
          "POST",
          "",
          { email: r.email },
          "203.0.113.69",
        )
      ).status,
      202,
    );
    checks++;
    const resetToken2 = emailedResetToken(r.email);
    assert.notEqual(resetToken2, resetToken1, "the second forgot issues a new link");
    checks++;
    assert.equal(
      (
        await db
          .select()
          .from(authTokens)
          .where(
            and(
              eq(authTokens.userId, r.id),
              eq(authTokens.purpose, "PASSWORD_RESET"),
              isNull(authTokens.usedAt),
            ),
          )
      ).length,
      2,
      "both reset links stay live after a second forgot",
    );
    checks++;
    assert.equal(
      (
        await requestAs(
          "/auth/reset-password",
          "POST",
          "",
          { token: resetToken1, password: "correct-horse-42" },
          "203.0.113.70",
        )
      ).status,
      200,
      "the first reset link still works after a second forgot",
    );
    checks++;
    assert.equal(
      (
        await requestAs(
          "/auth/reset-password",
          "POST",
          "",
          { token: resetToken2, password: "another-password-test" },
          "203.0.113.70",
        )
      ).status,
      400,
      "using one reset link consumes the other",
    );
    checks++;
    assert.equal(
      (
        await requestAs(
          "/auth/login",
          "POST",
          "",
          { email: r.email, password: "correct-horse-42" },
          "203.0.113.70",
        )
      ).status,
      200,
      "the reset password signs in",
    );
    checks++;
  } finally {
    globalThis.fetch = nativeFetchB1;
    for (const key of emailEnvKeys) {
      if (previousEmailEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEmailEnv[key];
    }
  }
  // B4 — session rotation: signing in again invalidates the earlier
  // session, and the session list shows only the new one.
  const s = await verifiedUser(
    "b4-victim-login@example.invalid",
    "victim-password-test",
  );
  const firstLogin = await requestAs(
    "/auth/login",
    "POST",
    "",
    { email: s.email, password: "victim-password-test" },
    "203.0.113.71",
  );
  assert.equal(firstLogin.status, 200);
  checks++;
  const cookie1 = cookieOf(firstLogin);
  assert.equal((await request("/auth/me", "GET", cookie1)).status, 200);
  checks++;
  const list1 = await request("/auth/sessions", "GET", cookie1);
  assert.equal(list1.status, 200);
  checks++;
  const sessions1 = ((await list1.json()) as any).sessions;
  assert.equal(sessions1.length, 1, "one live session after the first sign-in");
  checks++;
  assert.equal(sessions1[0].current, true);
  checks++;
  assert.equal(
    "tokenHash" in sessions1[0],
    false,
    "the session list never exposes token hashes",
  );
  checks++;
  const secondLogin = await requestAs(
    "/auth/login",
    "POST",
    "",
    { email: s.email, password: "victim-password-test" },
    "203.0.113.72",
  );
  assert.equal(secondLogin.status, 200);
  checks++;
  const cookie2 = cookieOf(secondLogin);
  assert.equal(
    (await request("/auth/me", "GET", cookie1)).status,
    401,
    "the first session is dead after a second sign-in",
  );
  checks++;
  assert.equal((await request("/auth/me", "GET", cookie2)).status, 200);
  checks++;
  assert.equal(
    ((await (await request("/auth/sessions", "GET", cookie2)).json()) as any)
      .sessions.length,
    1,
    "only the new session survives a second sign-in",
  );
  checks++;
  // B4 — log out everywhere: the calling session dies too, and a fresh
  // sign-in still works afterwards.
  assert.equal(
    (await request("/auth/sessions/revoke-all", "POST", cookie2, {})).status,
    200,
  );
  checks++;
  assert.equal(
    (await request("/auth/me", "GET", cookie2)).status,
    401,
    "revoke-all kills the session that called it",
  );
  checks++;
  assert.equal(
    (await request("/auth/sessions", "GET", cookie2)).status,
    401,
  );
  checks++;
  assert.equal(
    (await request("/auth/sessions/revoke-all", "POST", "", {})).status,
    401,
    "revoke-all without a session is refused",
  );
  checks++;
  const thirdLogin = await requestAs(
    "/auth/login",
    "POST",
    "",
    { email: s.email, password: "victim-password-test" },
    "203.0.113.73",
  );
  assert.equal(thirdLogin.status, 200);
  checks++;
  const cookie3 = cookieOf(thirdLogin);
  // B4/H1 — logged-in password change: a wrong current password is
  // refused (and does not sign the user out); 10 wrong attempts spend
  // the budget and further attempts (even correct) are refused until
  // the window passes; then the change revokes the calling session.
  assert.equal(
    (
      await request(
        "/auth/change-password",
        "POST",
        cookie3,
        { currentPassword: "wrong-password", password: "new-password-test" },
      )
    ).status,
    401,
    "a wrong current password is refused",
  );
  checks++;
  assert.equal(
    (await request("/auth/me", "GET", cookie3)).status,
    200,
    "a wrong current password does not sign the user out",
  );
  checks++;
  for (let i = 2; i <= 10; i++) {
    assert.equal(
      (
        await request(
          "/auth/change-password",
          "POST",
          cookie3,
          { currentPassword: "wrong-password", password: "new-password-test" },
        )
      ).status,
      401,
      `wrong current password ${i} of 10`,
    );
    checks++;
  }
  assert.equal(
    (
      await request(
        "/auth/change-password",
        "POST",
        cookie3,
        { currentPassword: "wrong-password", password: "new-password-test" },
      )
    ).status,
    429,
    "the 11th wrong current password is refused",
  );
  checks++;
  assert.equal(
    (
      await request(
        "/auth/change-password",
        "POST",
        cookie3,
        {
          currentPassword: "victim-password-test",
          password: "new-password-test",
        },
      )
    ).status,
    429,
    "the right current password is refused while the budget is spent",
  );
  checks++;
  await db
    .delete(authRateLimits)
    .where(
      and(
        eq(authRateLimits.action, "CHANGE_PASSWORD"),
        eq(
          authRateLimits.subjectHash,
          authRateLimitSubject("account", s.email),
        ),
      ),
    );
  assert.equal(
    (
      await request(
        "/auth/change-password",
        "POST",
        cookie3,
        {
          currentPassword: "victim-password-test",
          password: "new-password-test",
        },
      )
    ).status,
    200,
    "the right current password changes it after the window",
  );
  checks++;
  assert.equal(
    (await request("/auth/me", "GET", cookie3)).status,
    401,
    "a password change revokes the session that made it",
  );
  checks++;
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: s.email, password: "victim-password-test" },
        "203.0.113.74",
      )
    ).status,
    401,
    "the old password no longer signs in",
  );
  checks++;
  assert.equal(
    (
      await requestAs(
        "/auth/login",
        "POST",
        "",
        { email: s.email, password: "new-password-test" },
        "203.0.113.74",
      )
    ).status,
    200,
    "the new password signs in",
  );
  checks++;
  console.log(
    `PASS: ${checks} database-backed auth/draft/authorization assertions (isolated PostgreSQL/PGlite).`,
  );
} finally {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await new Promise<void>((resolve) => miniServer.close(() => resolve()));
  await engine.close();
  if (previousOtpSecret === undefined)
    delete process.env.RENOVA_AUTH_TOKEN_SECRET;
  else process.env.RENOVA_AUTH_TOKEN_SECRET = previousOtpSecret;
}
