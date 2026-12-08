import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  SITE_DESCRIPTION,
  SITE_TITLE,
  getCanonicalUrl,
  getPageMeta,
} from "../src/experience/page-meta.ts";

test("getPageMeta: the Get Started picker gets its own search title and description", () => {
  assert.equal(getPageMeta("/get-started").title, "NIRMAQ | Get Started");
  assert.match(
    getPageMeta("/get-started").description,
    /Start with your role/,
  );
  assert.equal(
    getCanonicalUrl("/get-started"),
    "https://nirmaq.in/get-started",
  );
});

test("getPageMeta: the privacy-request page gets its own search title and description", () => {
  assert.equal(
    getPageMeta("/privacy/request").title,
    "NIRMAQ | File a Privacy Request",
  );
  assert.match(
    getPageMeta("/privacy/request").description,
    /show, correct or delete/,
  );
  assert.equal(
    getCanonicalUrl("/privacy/request"),
    "https://nirmaq.in/privacy/request",
  );
});

test("getPageMeta: the feasibility family gets its own search title and description", () => {
  assert.equal(getPageMeta("/feasibility-check").title, "NIRMAQ | Feasibility Check");
  assert.match(
    getPageMeta("/feasibility-check").description,
    /first look at your building/,
  );
  assert.equal(
    getPageMeta("/societies/intake-form").title,
    "NIRMAQ | Society Intake Form",
  );
  assert.equal(
    getPageMeta("/societies/documents").title,
    "NIRMAQ | Feasibility Documents",
  );
  assert.match(
    getPageMeta("/societies/documents").description,
    /eight documents/,
  );
  assert.equal(
    getPageMeta("/knowledge-centre/dcpr-2034").title,
    "NIRMAQ | DCPR 2034 Guide",
  );
});

test("getPageMeta: the homepage and unknown routes get the site default, never an empty title", () => {
  // getPageMeta also fills ogImage / ogType defaults, so compare fields
  // rather than the whole object.
  const home = getPageMeta("/");
  assert.equal(home.title, SITE_TITLE);
  assert.equal(home.description, SITE_DESCRIPTION);
  assert.equal(home.ogImage, "https://nirmaq.in/renova-hero-tower-44.webp");
  assert.equal(home.ogType, "website");
  const unknown = getPageMeta("/some-future-page");
  assert.equal(unknown.title, SITE_TITLE);
  assert.equal(unknown.description, SITE_DESCRIPTION);
  assert.ok(unknown.title.length > 0);
});

test("getCanonicalUrl: one address per route, no trailing slash except the homepage", () => {
  assert.equal(getCanonicalUrl("/"), "https://nirmaq.in/");
  assert.equal(
    getCanonicalUrl("/societies/documents"),
    "https://nirmaq.in/societies/documents",
  );
  assert.equal(
    getCanonicalUrl("/feasibility-check"),
    "https://nirmaq.in/feasibility-check",
  );
});

const sitemap = readFileSync(new URL("../public/sitemap.xml", import.meta.url), "utf8");
const robots = readFileSync(new URL("../public/robots.txt", import.meta.url), "utf8");

test("sitemap.xml: a real sitemap, listing the public pages Google should index", () => {
  assert.ok(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(sitemap.includes("<urlset"));
  assert.ok(sitemap.trimEnd().endsWith("</urlset>"));
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.ok(locs.length >= 20, `expected 20+ urls, got ${locs.length}`);
  for (const loc of locs) {
    assert.ok(
      loc.startsWith("https://nirmaq.in/") || loc === "https://nirmaq.in",
      `sitemap loc must be a nirmaq.in URL: ${loc}`,
    );
  }
  for (const url of [
    "https://nirmaq.in/",
    "https://nirmaq.in/societies",
    "https://nirmaq.in/feasibility-check",
    "https://nirmaq.in/societies/intake-form",
    "https://nirmaq.in/societies/documents",
    "https://nirmaq.in/feasibility-dashboard",
    "https://nirmaq.in/get-started",
    "https://nirmaq.in/knowledge-centre/dcpr-2034",
    "https://nirmaq.in/about",
    "https://nirmaq.in/contact",
    "https://nirmaq.in/privacy/request",
  ]) {
    assert.ok(locs.includes(url), `sitemap is missing ${url}`);
  }
});

test("sitemap.xml: login-gated and redirecting pages are left out", () => {
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const loc of locs) {
    assert.ok(!loc.includes("/platform/"), `sitemap must not list the login-gated workspace: ${loc}`);
    assert.ok(!loc.includes("/projects"), `sitemap must not list pages that redirect to the workspace: ${loc}`);
    assert.ok(!loc.includes("/join"), `sitemap must not list pages that redirect to the workspace: ${loc}`);
    assert.ok(!loc.includes("/spike/"), `sitemap must not list the design record: ${loc}`);
  }
});

test("robots.txt: crawling stays open and points Google at the sitemap", () => {
  assert.match(robots, /User-agent: \*\s*\nAllow: \//);
  assert.ok(robots.includes("Sitemap: https://nirmaq.in/sitemap.xml"));
});

import { substituteMetaHtml } from "../scripts/prerender-meta.mjs";

const llms = readFileSync(new URL("../public/llms.txt", import.meta.url), "utf8");

test("robots.txt: AI-search crawlers are explicitly allowed", () => {
  assert.match(robots, /User-agent: OAI-SearchBot\s*\nAllow: \//);
  assert.match(robots, /User-agent: ChatGPT-User\s*\nAllow: \//);
});

test("llms.txt: exists, is factual, and lists every sitemap URL", () => {
  assert.ok(llms.startsWith("# NIRMAQ"));
  assert.match(llms, /> NIRMAQ connects Mumbai housing societies/);
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const loc of locs) {
    assert.ok(llms.includes(`(${loc})`), `llms.txt is missing ${loc}`);
  }
  for (const banned of ["FSI", "TDR", "₹"]) {
    assert.ok(!llms.includes(banned), `llms.txt must not contain ${banned}`);
  }
});

test("getPageMeta: every sitemap route has its own title, not the site default", () => {
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const loc of locs) {
    const pathname = new URL(loc).pathname;
    if (pathname === "/") continue;
    const meta = getPageMeta(pathname);
    assert.notEqual(meta.title, SITE_TITLE, `${pathname} falls back to the site title`);
    assert.ok(meta.description.length > 0, `${pathname} has an empty description`);
    assert.ok(
      (meta.ogImage ?? "").startsWith("https://nirmaq.in/"),
      `${pathname} has no OG image`,
    );
    assert.equal(meta.ogType ?? "website", "website");
  }
});

test("prerender substituteMetaHtml: per-route tags replace the shell tags, JSON-LD untouched", () => {
  const shell = [
    "<title>NIRMAQ | Redevelopment, Reimagined</title>",
    '<meta name="description" content="home description" />',
    '<meta name="robots" content="index, follow" />',
    '<link rel="canonical" href="https://nirmaq.in/" />',
    '<meta property="og:title" content="home" />',
    '<meta property="og:description" content="home" />',
    '<meta property="og:url" content="https://nirmaq.in/" />',
    '<meta property="og:type" content="website" />',
    '<meta property="og:image" content="https://nirmaq.in/renova-hero-tower-44.webp" />',
    '<meta name="twitter:title" content="home" />',
    '<meta name="twitter:description" content="home" />',
    '<meta name="twitter:image" content="https://nirmaq.in/renova-hero-tower-44.webp" />',
    '<script type="application/ld+json">{"@type":"Organization"}</script>',
  ].join("\n");
  const out = substituteMetaHtml(shell, "/societies");
  assert.match(out, /<title>NIRMAQ \| For Housing Societies<\/title>/);
  assert.match(out, /<link rel="canonical" href="https:\/\/nirmaq\.in\/societies" \/>/);
  assert.match(out, /<meta property="og:url" content="https:\/\/nirmaq\.in\/societies" \/>/);
  assert.ok(out.includes('{"@type":"Organization"}'), "prerender must not touch JSON-LD");
  assert.throws(() => substituteMetaHtml("<title>x</title>", "/societies"), /shell is missing/);
});

test("robots: legal drafts, workspace, spike and unknown routes are noindex", () => {
  for (const route of ["/privacy", "/terms", "/grievance", "/platform/live", "/spike/homepage-stage0", "/no-such-page"]) {
    assert.equal(getPageMeta(route).robots, "noindex, follow", route);
  }
  for (const route of ["/", "/societies", "/privacy/request", "/ecosystem/some-profile"]) {
    assert.equal(getPageMeta(route).robots, "index, follow", route);
  }
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  for (const route of ["/privacy", "/terms", "/grievance"]) {
    assert.ok(!locs.includes(`https://nirmaq.in${route}`), `sitemap must not list noindex draft ${route}`);
  }
  assert.ok(robots.includes("Disallow: /platform/"));
  assert.ok(robots.includes("Disallow: /spike/"));
});

test("descriptions: no stale claims, no duplicates among sitemap routes", () => {
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const seen = new Map();
  for (const loc of locs) {
    const { description } = getPageMeta(new URL(loc).pathname);
    assert.ok(description.length >= 50, `${loc} description too short`);
    assert.ok(!seen.has(description), `${loc} duplicates ${seen.get(description)}`);
    seen.set(description, loc);
  }
  assert.ok(!getPageMeta("/societies/intake-form").description.includes("fifteen"));
  assert.ok(!getPageMeta("/societies/documents").description.includes("verified"));
});
