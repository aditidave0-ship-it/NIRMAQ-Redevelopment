import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  injectBodyHtml,
  sitemapRoutes,
  substituteMetaHtml,
} from "../scripts/prerender-meta.mjs";

// Regression guard for the 10 Dec 2026 "ChatGPT is not catching our
// links" report: served HTML was a shell with an empty #root, so
// non-JavaScript fetchers saw no page content. The build now
// server-renders each public route into #root; these tests pin the
// injection behaviour and the build wiring that produces it.

const shell =
  '<html><head><title>x</title></head><body><div id="root"></div>' +
  '<script type="module" src="/assets/index.js"></script></body></html>';

test("injectBodyHtml bakes rendered body into #root", () => {
  const html = injectBodyHtml(shell, "<main><h1>About NIRMAQ</h1></main>", "/about");
  assert.match(html, /<div id="root"><main><h1>About NIRMAQ<\/h1><\/main><\/div>/);
  // Client entry script is preserved so the live app still loads.
  assert.match(html, /<script type="module" src="\/assets\/index\.js"><\/script>/);
});

test("injectBodyHtml fails loudly on empty body or missing root", () => {
  assert.throws(() => injectBodyHtml(shell, "", "/about"), /empty rendered body/);
  assert.throws(() => injectBodyHtml(shell, "   ", "/about"), /empty rendered body/);
  assert.throws(
    () => injectBodyHtml("<html><body></body></html>", "<p>x</p>", "/about"),
    /missing <div id="root">/,
  );
});

test("meta substitution and body injection compose per route", () => {
  const fullShell = readFileSync(
    new URL("../index.html", import.meta.url),
    "utf8",
  ).replace(
    '<script type="module" src="/src/main.tsx"></script>',
    '<script type="module" src="/assets/index.js"></script>',
  );
  const html = injectBodyHtml(
    substituteMetaHtml(fullShell, "/get-started"),
    "<main><h1>Start with your role</h1></main>",
    "/get-started",
  );
  assert.match(html, /<title>NIRMAQ \| Get Started<\/title>/);
  assert.match(html, /<h1>Start with your role<\/h1>/);
  assert.doesNotMatch(html, /<div id="root"><\/div>/);
});

test("build wiring: SSR entry is built before prerender runs", () => {
  const pkg = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  assert.match(pkg.scripts.build, /--ssr src\/entry-server\.tsx/);
  assert.match(pkg.scripts.build, /scripts\/prerender-meta\.mjs/);
  assert.ok(
    pkg.scripts.build.indexOf("--ssr") <
      pkg.scripts.build.indexOf("prerender-meta"),
    "SSR build must run before the prerender script",
  );
});

test("sitemap routes are the public routes that get prerendered", () => {
  const routes = sitemapRoutes();
  assert.ok(routes.includes("/"));
  assert.ok(routes.includes("/about"));
  assert.ok(routes.includes("/get-started"));
  // Workspace/spike/legal drafts stay out of the sitemap.
  assert.ok(!routes.some((route) => route.startsWith("/platform")));
  assert.ok(!routes.some((route) => route.startsWith("/spike")));
  assert.ok(!routes.includes("/privacy"));
});
