import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Guards from the 10 Dec 2026 vibe-coding security checklist mapping:
// "disable debug mode", "remove unused code", "exposed source maps".
// These read source so a future edit cannot silently re-ship the design
// spike or production source maps.

const appSource = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
const viteConfig = readFileSync(
  new URL("../vite.config.ts", import.meta.url),
  "utf8",
);

test("production hygiene: the design spike is dev-only, never in the prod bundle", () => {
  assert.match(
    appSource,
    /const Stage0Spike = import\.meta\.env\.DEV\s*\?\s*lazy\(\(\) => import\("\.\/spike\/Stage0Spike"\)\)\s*:\s*null;/,
    "spike lazy import must be gated on import.meta.env.DEV",
  );
  assert.match(
    appSource,
    /if \(import\.meta\.env\.DEV && Stage0Spike && pathname === "\/spike\/homepage-stage0"\)/,
    "spike route must require import.meta.env.DEV",
  );
});

test("production hygiene: build source maps are explicitly off", () => {
  assert.match(
    viteConfig,
    /sourcemap:\s*false/,
    "vite build must keep sourcemap: false so original source is not exposed",
  );
  assert.doesNotMatch(
    viteConfig,
    /sourcemap:\s*(true|"inline"|'inline'|"hidden"|'hidden')/,
    "vite build must not enable source maps in any form",
  );
});
