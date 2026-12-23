// Frontend security fixes (2026-12-21 audit): Web3Forms validation and
// honeypot passthrough, strict Maps links, expiring local drafts,
// no pre-consent analytics identifier, reset-token fragment strip,
// privacy disclosure, and Vite dev-server hardening.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  sanitizeWeb3FormsEnquiry,
  submitWeb3FormsEnquiry,
} from "../src/lib/web3forms.ts";
import { isMapsLink } from "../src/lib/maps-link.ts";
import {
  DRAFT_TTL_MS,
  draftString,
  draftStringArray,
  unwrapDraft,
  wrapDraft,
} from "../src/lib/draft-storage.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFile(path.join(root, rel), "utf8");

const enquiry = {
  name: "Anita Desai",
  email: "Secretary@Society.in",
  phone: "98200 12345",
  organizationName: "Shanti Sagar CHS",
  city: "Mumbai",
  actorType: "Housing Society",
  subject: "Feasibility enquiry",
  message: "Please contact us.",
  source: "WEBSITE_CONTACT_FORM",
};

test("web3forms: CR/LF stripped from header-adjacent fields, email normalised", () => {
  const clean = sanitizeWeb3FormsEnquiry({
    ...enquiry,
    name: "Anita\r\nBcc: victim@example.com",
    email: " Secretary@Society.in\r\n",
    subject: "Hello\r\nX-Injected: 1",
  });
  assert.equal(clean.name, "Anita Bcc: victim@example.com");
  assert.equal(clean.email, "secretary@society.in");
  assert.equal(clean.subject, "Hello X-Injected: 1");
  assert.equal(clean.botcheck, false);
});

test("web3forms: caps and validation reject oversized or invalid fields", () => {
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, name: "x".repeat(161) }),
    /too long/,
  );
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, message: "x".repeat(20001) }),
    /too long/,
  );
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, email: "not-an-email" }),
    /valid email/,
  );
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, phone: "call me maybe" }),
    /valid phone/,
  );
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, experienceYears: Number.NaN }),
    /years of experience/,
  );
  assert.throws(
    () => sanitizeWeb3FormsEnquiry({ ...enquiry, name: "  \r\n " }),
    /enter your name/,
  );
});

test("web3forms: filled honeypot reaches the provider as botcheck=true", async () => {
  let body;
  await submitWeb3FormsEnquiry(
    { ...enquiry, website: "https://spam.example" },
    async (url, init) => {
      assert.equal(url, "https://api.web3forms.com/submit");
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ success: true }) };
    },
  );
  assert.equal(body.botcheck, true);
  assert.equal(body.replyto, "secretary@society.in");
});

test("maps links: exact https host allowlist only", () => {
  for (const ok of [
    "https://maps.app.goo.gl/abc123",
    "https://goo.gl/maps/abc123",
    "https://www.google.com/maps/place/Mumbai",
    "https://maps.google.com/?q=Mumbai",
    "https://google.co.in/maps",
    "https://www.google.co.in/maps/place/Mumbai",
  ])
    assert.equal(isMapsLink(ok), true, ok);
  for (const bad of [
    "http://maps.app.goo.gl/abc123",
    "https://maps.app.goo.gl.evil.example/abc",
    "https://www.google.com.evil.example/maps",
    "https://evil.example/?next=google.com/maps",
    "https://www.google.com/search?q=maps",
    "https://google.com/maps",
    "https://maps.google.co.in/@19,72",
    "https://www.google.com@evil.example/maps",
    "//maps.app.goo.gl/abc",
    "maps.app.goo.gl/abc",
    "",
    null,
    42,
  ])
    assert.equal(isMapsLink(bad), false, String(bad));
});

test("draft storage: 30-day expiry, legacy drafts load, types validated", () => {
  const now = Date.parse("2026-12-21T00:00:00Z");
  assert.deepEqual(unwrapDraft(wrapDraft({ a: 1 }, now), now), { a: 1 });
  assert.equal(
    unwrapDraft(wrapDraft({ a: 1 }, now - DRAFT_TTL_MS - 1), now),
    null,
  );
  // Legacy unwrapped format still loads once.
  assert.deepEqual(unwrapDraft(JSON.stringify({ a: 2 }), now), { a: 2 });
  assert.equal(unwrapDraft("{bad json", now), null);
  assert.equal(unwrapDraft(JSON.stringify({ savedAt: "soon", data: {} }), now), null);
  assert.equal(draftString(42), "");
  assert.equal(draftString("abcdef", 3), "abc");
  assert.deepEqual(draftStringArray(["a", 1, "b"]), ["a", "b"]);
  assert.deepEqual(draftStringArray("nope"), []);
});

test("analytics: no visitor id or server lookup before a choice", async () => {
  const store = new Map();
  globalThis.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, v),
    },
    crypto: globalThis.crypto,
  };
  let fetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    fetches += 1;
    return { ok: true, json: async () => ({ choice: null }) };
  };
  try {
    const analytics = await import("../src/lib/analytics.ts");
    assert.equal(analytics.getAnalyticsVisitorId(), null);
    assert.equal(await analytics.fetchServerAnalyticsConsent(), null);
    assert.equal(store.has("nirmaq-analytics-visitor"), false);
    assert.equal(fetches, 0);
    // Making a choice is what creates the id and records it.
    analytics.setAnalyticsConsent("denied");
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(store.get("nirmaq-analytics-visitor"));
    assert.equal(fetches, 1);
    // An existing id is reused for the server lookup.
    assert.equal(await analytics.fetchServerAnalyticsConsent(), null);
    assert.equal(fetches, 2);
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.window;
  }
});

test("every enquiry form carries a honeypot and its delivery disclosure", async () => {
  const forms = [
    "src/experience/ContactForm.tsx",
    "src/experience/FeasibilityDashboard.tsx",
    "src/experience/FeasibilityDocuments.tsx",
    "src/experience/IntakeForm.tsx",
    "src/App.tsx",
  ];
  for (const rel of forms) {
    const source = await read(rel);
    assert.match(source, /name="website"/, rel);
    assert.match(source, /Web3Forms, our enquiry delivery processor/, rel);
    assert.match(source, /system of record for enquiries/, rel);
  }
  // The society details form posts to the NIRMAQ API instead of
  // Web3Forms: honeypot plus authorised/18+/privacy consent, with
  // optional marketing updates kept separate.
  const societyForm = await read("src/experience/FeasibilityCheck.tsx");
  assert.match(societyForm, /name="website"/);
  assert.match(societyForm, /authorised to share these details/);
  assert.match(societyForm, /18 or older/);
  assert.match(societyForm, /Privacy Notice/);
  assert.match(societyForm, /separate from the consent above/);
  assert.doesNotMatch(societyForm, /Web3Forms/);
  const privacy = await read("src/experience/PrivacyPages.tsx");
  assert.match(privacy, /Web3Forms/);
  assert.match(privacy, /system of record for enquiries/);
  assert.match(privacy, /info@nirmaq\.in/);
});

test("password reset token is stripped from the fragment on mount", async () => {
  const source = await read("src/platform/LiveWorkspace.tsx");
  assert.match(source, /parameters\.get\("reset"\)/);
  // Mount effect replaces the URL without the hash; submit uses state.
  assert.match(
    source,
    /window\.location\.pathname \+ window\.location\.search/,
  );
  assert.match(source, /body: JSON\.stringify\(\{ token: resetToken, password \}\)/);
});

test("vite: overlay dev-only, localhost default, restricted hosts", async () => {
  const config = await read("vite.config.ts");
  assert.match(config, /command === 'serve'/);
  assert.doesNotMatch(config, /allowedHosts: true/);
  assert.match(config, /'127\.0\.0\.1'/);
  assert.match(config, /'\.vercel\.app'/);
  assert.match(config, /'\.replit\.dev'/);
});

test("feasibility drafts clear on submit and never restore consent", async () => {
  for (const rel of [
    "src/experience/FeasibilityDashboard.tsx",
    "src/experience/FeasibilityDocuments.tsx",
  ]) {
    const source = await read(rel);
    assert.match(source, /unwrapDraft/, rel);
    assert.match(source, /wrapDraft/, rel);
    assert.match(source, /localStorage\.removeItem\(STORAGE_KEY\)/, rel);
    assert.match(source, /consent: false/, rel);
  }
});
