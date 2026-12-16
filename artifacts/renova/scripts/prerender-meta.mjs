/**
 * prerender-meta.mjs — build-time per-route metadata for the NIRMAQ SPA.
 *
 * The site is a single-page app: vite build emits one dist/public/index.html
 * shell. Crawlers that do not run JavaScript (ChatGPT link fetch,
 * OAI-SearchBot, GPTBot, Google/Bing indexers, WhatsApp, LinkedIn) see
 * only that shell — title/meta tags and an empty <div id="root"></div>,
 * no page content at all. That is why ChatGPT could fetch nirmaq.in
 * links yet "not catch" them (owner report, 10 Dec 2026).
 * This script runs AFTER `vite build` and the SSR build
 * (`vite build --ssr src/entry-server.tsx`) and writes one static HTML
 * file per public route — dist/public/<route>/index.html — with that
 * route's title, description, canonical URL, and Open Graph / Twitter
 * tags substituted into the shell AND the route's real React content
 * server-rendered into #root. Vercel serves a matching static file
 * before the /(.*) -> /index.html rewrite, so /societies serves the
 * societies tags and body. The client entry still uses
 * createRoot().render(), which replaces the prerendered markup with the
 * live app — no hydration, so no mismatch risk.
 *
 * No new dependencies. Route list comes from public/sitemap.xml (the same
 * list Google is given); metadata comes from src/experience/page-meta.ts
 * (the same table the app uses on navigation), imported the same way the
 * existing node:test suite already imports it — which relies on Node's
 * TypeScript type-stripping. VERIFY `node --version` supports it before
 * running (see the pack's §7); if it does not, the build fails here
 * rather than silently shipping the shell.
 *
 * 404: dist/public/404.html is written with a noindex shell. HONEST LIMIT —
 * it does NOT fix soft 404s on its own: while vercel.json keeps the
 * /(.*) -> /index.html rewrite, unknown paths still serve the shell with
 * HTTP 200. The real 404 status is Prompt I Task 1's job; this file only
 * makes sure a proper 404 page exists the day that rewrite changes.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  SITE_DESCRIPTION,
  SITE_OG_IMAGE,
  SITE_TITLE,
  getCanonicalUrl,
  getPageMeta,
} from "../src/experience/page-meta.ts";
import {
  COMING_SOON_HEADLINE,
  COMING_SOON_SUPPORTING_HEADLINE,
  resolveSiteMode,
} from "../src/site-mode.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distDir = join(root, "dist", "public");
const shellPath = join(distDir, "index.html");

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace a tag's content attribute, or fail loudly if the tag is absent. */
function replaceMeta(html, attribute, key, content) {
  const pattern = new RegExp(
    `(<meta\\s+${attribute}="${escapeRegExp(key)}"\\s+content=")[^"]*(")`,
  );
  if (!pattern.test(html)) {
    throw new Error(`prerender: shell is missing <meta ${attribute}="${key}">`);
  }
  return html.replace(pattern, `$1${content}$2`);
}

function replaceTitle(html, title) {
  if (!/<title>[^<]*<\/title>/.test(html)) {
    throw new Error("prerender: shell is missing <title>");
  }
  return html.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);
}

function replaceCanonical(html, href) {
  const pattern = /(<link\s+rel="canonical"\s+href=")[^"]*(")/;
  if (!pattern.test(html)) {
    throw new Error('prerender: shell is missing <link rel="canonical">');
  }
  return html.replace(pattern, `$1${href}$2`);
}

/**
 * Return the shell HTML with one route's metadata substituted in.
 * Exported so tests/page-meta.test.mjs can assert the substitutions
 * without running a build.
 */
export function substituteMetaHtml(shell, pathname, mode = "LIVE") {
  const meta = getPageMeta(pathname, mode);
  const canonical = getCanonicalUrl(pathname, mode);
  const ogImage = meta.ogImage ?? SITE_OG_IMAGE;
  const ogType = meta.ogType ?? "website";
  let html = shell;
  html = replaceTitle(html, meta.title);
  html = replaceMeta(html, "name", "description", meta.description);
  html = replaceMeta(html, "name", "robots", meta.robots ?? "index, follow");
  html = replaceCanonical(html, canonical);
  html = replaceMeta(html, "property", "og:title", meta.title);
  html = replaceMeta(html, "property", "og:description", meta.description);
  html = replaceMeta(html, "property", "og:url", canonical);
  html = replaceMeta(html, "property", "og:type", ogType);
  html = replaceMeta(html, "property", "og:image", ogImage);
  html = replaceMeta(html, "name", "twitter:title", meta.title);
  html = replaceMeta(html, "name", "twitter:description", meta.description);
  html = replaceMeta(html, "name", "twitter:image", ogImage);
  return html;
}

/**
 * Bake server-rendered body HTML into the shell's #root.
 * Exported for tests. Fails loudly if the shell's empty root div is
 * absent or the rendered body is empty — shipping a shell-only page
 * silently is exactly the bug this prerender exists to fix.
 */
export function injectBodyHtml(shell, bodyHtml, pathname) {
  if (!bodyHtml || bodyHtml.trim().length === 0) {
    throw new Error(`prerender: empty rendered body for ${pathname}`);
  }
  if (!shell.includes('<div id="root"></div>')) {
    throw new Error('prerender: shell is missing <div id="root"></div>');
  }
  return shell.replace(
    '<div id="root"></div>',
    `<div id="root">${bodyHtml}</div>`,
  );
}

/** Route pathnames from public/sitemap.xml — the same list Google is given. */
export function sitemapRoutes() {
  const sitemap = readFileSync(join(root, "public", "sitemap.xml"), "utf8");
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  if (locs.length === 0) throw new Error("prerender: sitemap has no <loc> URLs");
  return locs.map((loc) => new URL(loc).pathname);
}


/**
 * Routes to bake for the selected public-site mode. LIVE preserves the full
 * existing prerender. COMING_SOON bakes the homepage and the authorised
 * workspace shell; Vercel's SPA fallback serves the Coming Soon shell for
 * restricted public routes, while /platform/live remains available.
 */
export function prerenderRoutes(mode, ecosystemProfileRoutes = []) {
  if (mode === "COMING_SOON") return ["/", "/platform/live"];
  return [
    ...new Set([
      ...sitemapRoutes(),
      "/privacy",
      "/terms",
      "/grievance",
      ...ecosystemProfileRoutes,
    ]),
  ];
}

/**
 * Discovery files for COMING_SOON mode. The full sitemap/llms files in
 * public/ remain untouched for LIVE mode; the build overwrites only the
 * copies in dist/public so crawlers are not handed the restricted route
 * list while the public site is temporarily closed.
 */
export function comingSoonDiscoveryFiles() {
  return {
    "sitemap.xml": `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://nirmaq.in/</loc><priority>1.0</priority></url>
</urlset>
`,
    "llms.txt": `# NIRMAQ

> ${COMING_SOON_HEADLINE} ${COMING_SOON_SUPPORTING_HEADLINE}
> Contact: info@nirmaq.in.

- [NIRMAQ](https://nirmaq.in/)
`,
  };
}

async function main() {
  const shell = readFileSync(shellPath, "utf8");
  // The SSR bundle is imported dynamically so the test suite can import
  // this module (for substituteMetaHtml / injectBodyHtml) before any
  // build exists.
  const serverEntryPath = join(root, "dist", "server", "entry-server.js");
  let serverEntry;
  try {
    serverEntry = await import(serverEntryPath);
  } catch (error) {
    throw new Error(
      `prerender: cannot load ${serverEntryPath} — run the SSR build first ` +
        `(vite build --ssr src/entry-server.tsx --outDir dist/server). ` +
        `Original error: ${error.message}`,
    );
  }
  const { render, ecosystemProfileRoutes } = serverEntry;
  const mode = resolveSiteMode(process.env.VITE_NIRMAQ_SITE_MODE);
  // In LIVE mode, noindex legal drafts are out of the sitemap but still
  // prerendered, so crawlers see their own tags (and the noindex) without
  // JavaScript. Ecosystem profiles are indexable static directory entries
  // that are not in the sitemap; they prerender from the same static data
  // the directory page uses — no API fetch, no stale/fake data.
  // In COMING_SOON mode only the homepage and workspace shell are baked.
  const routes = prerenderRoutes(mode, ecosystemProfileRoutes);
  for (const route of routes) {
    const outDir = route === "/" ? distDir : join(distDir, route.slice(1));
    mkdirSync(outDir, { recursive: true });
    const html = injectBodyHtml(
      substituteMetaHtml(shell, route, mode),
      render(route),
      route,
    );
    writeFileSync(join(outDir, "index.html"), html);
  }
  // 404 page: noindex, homepage canonical, real not-found body. See the
  // header note: this file alone does not change the HTTP status of
  // unknown paths while the SPA rewrite stands.
  let notFound = substituteMetaHtml(shell, "/", mode);
  if (mode === "LIVE") {
    notFound = replaceTitle(notFound, "NIRMAQ | Page Not Found");
    notFound = replaceMeta(notFound, "name", "description", SITE_DESCRIPTION);
  }
  if (!/<meta\s+name="robots"/.test(notFound)) {
    throw new Error('prerender: shell is missing <meta name="robots">');
  }
  notFound = replaceMeta(notFound, "name", "robots", "noindex, follow");
  notFound = injectBodyHtml(notFound, render("/404"), "/404");
  writeFileSync(join(distDir, "404.html"), notFound);
  if (mode === "COMING_SOON") {
    for (const [filename, contents] of Object.entries(
      comingSoonDiscoveryFiles(),
    )) {
      writeFileSync(join(distDir, filename), contents);
    }
  }
  // eslint-disable-next-line no-console
  console.log(
    `prerender-meta: mode=${mode}; wrote ${routes.length} route pages + 404.html ` +
      `(meta + prerendered body) into ${distDir}`,
  );
}

// Run only when executed directly (e.g. `node scripts/prerender-meta.mjs`
// from the build script). Importing this module from the test suite must NOT
// run main(): there is no dist/ yet at test time, and the tests only need
// substituteMetaHtml / injectBodyHtml / sitemapRoutes.
if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
