import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  COMING_SOON_HEADLINE,
  COMING_SOON_SUPPORTING_HEADLINE,
  isAdminWorkspacePath,
  resolveSiteMode,
  shouldShowComingSoon,
} from "../src/site-mode.ts";
import {
  checkAdminPreviewAccess,
  hasAdminPreviewAccess,
} from "../src/admin-preview.ts";
import { getCanonicalUrl, getPageMeta } from "../src/experience/page-meta.ts";
import {
  comingSoonDiscoveryFiles,
  prerenderRoutes,
  substituteMetaHtml,
} from "../scripts/prerender-meta.mjs";

const read = (relative) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

test("site mode: only explicit LIVE opens the full public website", () => {
  assert.equal(resolveSiteMode("LIVE"), "LIVE");
  assert.equal(resolveSiteMode(" live "), "LIVE");
  assert.equal(resolveSiteMode("COMING_SOON"), "COMING_SOON");
  assert.equal(resolveSiteMode(undefined), "COMING_SOON");
  assert.equal(resolveSiteMode(""), "COMING_SOON");
  assert.equal(resolveSiteMode("typo"), "COMING_SOON");
});

test("site mode: Coming Soon restricts public routes but keeps admin workspace", () => {
  for (const route of [
    "/",
    "/about",
    "/societies",
    "/feasibility-check",
    "/ecosystem/some-profile",
    "/privacy",
    "/workspace",
    "/projects/current",
    "/no-such-page",
  ]) {
    assert.equal(shouldShowComingSoon(route, "COMING_SOON"), true, route);
    assert.equal(shouldShowComingSoon(route, "LIVE"), false, route);
  }

  assert.equal(isAdminWorkspacePath("/platform/live"), true);
  assert.equal(isAdminWorkspacePath("/platform/live/"), true);
  assert.equal(shouldShowComingSoon("/platform/live", "COMING_SOON"), false);
  assert.equal(shouldShowComingSoon("/platform/live/", "COMING_SOON"), false);
  assert.equal(shouldShowComingSoon("/platform/other", "COMING_SOON"), true);
});

test("site mode: exact owner-approved Coming Soon headlines", () => {
  assert.equal(COMING_SOON_HEADLINE, "REDEVELOPMENT, REIMAGINED.");
  assert.equal(
    COMING_SOON_SUPPORTING_HEADLINE,
    "Something New Is Taking Shape.",
  );

  const component = read("../src/experience/ComingSoon.tsx");
  assert.match(component, /COMING_SOON_HEADLINE/);
  assert.match(component, /COMING_SOON_SUPPORTING_HEADLINE/);
  assert.match(component, /nirmaq-logo-navy\.png/);
  assert.doesNotMatch(component, /RENOVA|Aziz Parihar|Founder/);
});

test("site mode: App gate runs before public routes and legacy redirects", () => {
  const app = read("../src/App.tsx");
  assert.match(app, /effectiveSiteMode === "LIVE" &&/);
  assert.match(
    app,
    /if \(shouldShowComingSoon\(pathname\) && !privatePreview\)/,
  );
  assert.match(app, /Public visitors get Coming Soon immediately/);
  assert.match(app, /return <ComingSoonPage \/>;/);
  assert.ok(
    app.indexOf("shouldShowComingSoon(pathname)") <
      app.indexOf('if (pathname === "/") return <MarketingHome />'),
  );
  assert.match(app, /if \(isAdminWorkspacePath\(pathname\)\)/);
  assert.match(app, /<LiveWorkspace \/>/);
});

test("admin preview: only a server-confirmed ADMIN role unlocks", async () => {
  assert.equal(hasAdminPreviewAccess({ user: { role: "ADMIN" } }), true);
  for (const payload of [
    { user: { role: "SOCIETY" } },
    { user: { role: "DEVELOPER" } },
    { user: { role: "PMC" } },
    { user: { role: "PROFESSIONAL" } },
    { user: {} },
    {},
    null,
    "ADMIN",
  ]) {
    assert.equal(hasAdminPreviewAccess(payload), false);
  }

  const calls = [];
  const allowed = await checkAdminPreviewAccess(async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      json: async () => ({ user: { role: "ADMIN" } }),
    };
  });
  assert.equal(allowed, true);
  assert.equal(calls[0].url, "/api/auth/me");
  assert.equal(calls[0].init.credentials, "same-origin");
  assert.equal(calls[0].init.cache, "no-store");

  assert.equal(
    await checkAdminPreviewAccess(async () => ({
      ok: false,
      json: async () => ({ error: "Unauthorized" }),
    })),
    false,
  );
  assert.equal(
    await checkAdminPreviewAccess(async () => {
      throw new Error("offline");
    }),
    false,
  );
});

test("admin preview: workspace exposes View website only to ADMIN", () => {
  const app = read("../src/App.tsx");
  const workspace = read("../src/platform/LiveWorkspace.tsx");
  assert.match(app, /Admin preview — public visitors see Coming Soon/);
  assert.match(app, /privatePreview \? "noindex, nofollow"/);
  assert.match(workspace, /account\.role === "ADMIN" && \(/);
  assert.match(workspace, /<Link href="\/">View website<\/Link>/);
  assert.match(workspace, /ADMIN_PREVIEW_RECHECK_EVENT/);
});

test("site mode: Coming Soon metadata does not advertise restricted pages", () => {
  const home = getPageMeta("/", "COMING_SOON");
  assert.equal(home.title, "NIRMAQ | Coming Soon");
  assert.equal(
    home.description,
    "REDEVELOPMENT, REIMAGINED. Something New Is Taking Shape.",
  );
  assert.equal(home.robots, "index, follow");
  assert.equal(getCanonicalUrl("/", "COMING_SOON"), "https://nirmaq.in/");

  const restricted = getPageMeta("/about", "COMING_SOON");
  assert.equal(restricted.title, "NIRMAQ | Coming Soon");
  assert.equal(restricted.robots, "noindex, follow");
  assert.equal(
    getCanonicalUrl("/about", "COMING_SOON"),
    "https://nirmaq.in/",
  );

  const live = getPageMeta("/about", "LIVE");
  assert.equal(live.title, "NIRMAQ | About");
  assert.equal(live.robots, "index, follow");
  assert.equal(getCanonicalUrl("/about", "LIVE"), "https://nirmaq.in/about");
});

test("site mode: prerender and discovery files follow the switch", () => {
  assert.deepEqual(prerenderRoutes("COMING_SOON", ["/ecosystem/example"]), [
    "/",
    "/platform/live",
  ]);
  const liveRoutes = prerenderRoutes("LIVE", ["/ecosystem/example"]);
  assert.ok(liveRoutes.includes("/"));
  assert.ok(liveRoutes.includes("/about"));
  assert.ok(liveRoutes.includes("/ecosystem/example"));

  const discovery = comingSoonDiscoveryFiles();
  assert.match(discovery["sitemap.xml"], /https:\/\/nirmaq\.in\/<\/loc>/);
  assert.doesNotMatch(discovery["sitemap.xml"], /\/about|\/societies/);
  assert.match(discovery["llms.txt"], /REDEVELOPMENT, REIMAGINED\./);
  assert.match(discovery["llms.txt"], /Something New Is Taking Shape\./);
  assert.doesNotMatch(discovery["llms.txt"], /Aziz Parihar|Founder/);

  const shell = read("../index.html");
  const html = substituteMetaHtml(shell, "/about", "COMING_SOON");
  assert.match(html, /<title>NIRMAQ \| Coming Soon<\/title>/);
  assert.match(html, /<meta name="robots" content="noindex, follow" \/>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/nirmaq\.in\/" \/>/);
});

test("public founder content is removed in both modes", () => {
  const publicSources = [
    read("../src/App.tsx"),
    read("../src/experience/Home.tsx"),
    read("../src/experience/page-meta.ts"),
    read("../public/llms.txt"),
  ].join("\n");

  assert.doesNotMatch(publicSources, /Aziz Parihar/);
  assert.doesNotMatch(publicSources, /Founder['’]s Thought/);
  assert.doesNotMatch(publicSources, /Founder['’]s Message/);
  assert.doesNotMatch(publicSources, /experience-founder/);
});
