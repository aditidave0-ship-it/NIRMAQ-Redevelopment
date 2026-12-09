/**
 * entry-server.tsx — build-time prerender entry (NOT shipped to browsers).
 *
 * `vite build --ssr src/entry-server.tsx` compiles this to
 * dist/server/entry-server.js, and scripts/prerender-meta.mjs then calls
 * render(pathname) for every public route and bakes the returned HTML
 * into that route's static file. That is what lets non-JavaScript
 * fetchers — ChatGPT link fetch, OAI-SearchBot, GPTBot, Google/Bing
 * crawlers, WhatsApp/LinkedIn previews — read the real page content
 * instead of an empty <div id="root"></div> shell.
 *
 * The client entry (src/main.tsx) is unchanged: it still uses
 * createRoot().render(), which replaces the prerendered markup with the
 * live app on load. Prerendering therefore cannot introduce hydration
 * mismatches, and interactive behaviour (intro video, forms, saved
 * dashboard state, consent banner) is exactly as before.
 *
 * Effects never run during renderToString, so browser-only code inside
 * useEffect/handlers is safe. Render-time browser access must stay
 * guarded (see ContactForm's ?subject= prefill).
 */

import { renderToString } from "react-dom/server";
import { Router } from "wouter";

import App from "./App";
import { ErrorBoundary } from "@/components/error-boundary";
import { organizations } from "@/data/organizations";

/**
 * Public ecosystem profile routes (/ecosystem/<slug>). These are static
 * directory entries from src/data/organizations.ts — real content, no
 * API fetch — so they prerender fully. They are indexable (see
 * page-meta.ts) but not listed in sitemap.xml, so the prerender script
 * takes them from here.
 */
export const ecosystemProfileRoutes: string[] = organizations.map(
  (organization) => `/ecosystem/${organization.slug}`,
);

/** Server-render one route's real React content to an HTML string. */
export function render(pathname: string): string {
  return renderToString(
    <Router ssrPath={pathname}>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </Router>,
  );
}
