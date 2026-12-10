// Static guard — video-22 checklist (skeleton while content loads).
// Workspace list panels must show skeleton placeholder rows, not bare
// "Loading…" text, and the skeleton must respect reduced-motion users.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspacePath = path.resolve(
  testDirectory,
  "../src/platform/LiveWorkspace.tsx",
);
const cssPath = path.resolve(
  testDirectory,
  "../src/platform/live-workspace.css",
);

test("workspace lists render skeleton rows while loading", async () => {
  const source = await readFile(workspacePath, "utf8");
  assert.match(source, /function SkeletonRows/);
  assert.match(source, /role="status"/);
  const uses = source.match(/<SkeletonRows label=/g) ?? [];
  assert.ok(uses.length >= 4, `expected >=4 skeleton uses, got ${uses.length}`);
  assert.doesNotMatch(source, />Loading…</);
  assert.doesNotMatch(source, />Loading enquiries…</);
});

test("skeleton CSS exists and honours prefers-reduced-motion", async () => {
  const css = await readFile(cssPath, "utf8");
  assert.match(css, /\.live-skeleton-row/);
  assert.match(css, /prefers-reduced-motion: reduce/);
});
