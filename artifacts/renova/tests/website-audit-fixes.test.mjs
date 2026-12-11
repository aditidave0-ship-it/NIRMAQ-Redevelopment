import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getPageMeta } from "../src/experience/page-meta.ts";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const app = read("../src/App.tsx");
const header = read("../src/experience/Header.tsx");
const home = read("../src/experience/Home.tsx");

test("audit fixes: no public CTA points at the legacy /assessment redirect", () => {
  assert.ok(!app.includes('ctaHref: "/assessment"'));
  assert.ok(!app.includes('<Link href="/assessment"'));
});

test("audit fixes: join pages render interim public pages, not the login workspace", () => {
  assert.ok(!app.includes('pathname.startsWith("/join/")'));
  for (const route of ["/join", "/join/developer", "/join/pmc", "/join/architect"]) {
    const meta = getPageMeta(route);
    assert.match(meta.title, /Registration|Join NIRMAQ/);
    assert.equal(meta.robots, "noindex, follow");
  }
});

test("audit fixes: header contact matches footer contact and logo has alt text", () => {
  assert.ok(header.includes('<Link href="/contact">Contact</Link>'));
  assert.ok(!header.includes('href="/#contact"'));
  assert.ok(header.includes('alt="NIRMAQ logo"'));
});

test("audit fixes: home keeps the approved one Get Started journey", () => {
  // Phase 1 direction (PR #66): audience cards go to the /get-started
  // picker; the stakeholder bar above already links each role page.
  assert.ok(home.includes('href="/get-started"'));
  assert.ok(home.includes('href="/societies"'));
});

test("audit fixes: developer filter claim is honest while registration is closed", () => {
  assert.ok(!app.includes('"Filter society requirements by location, scale, stage and need."'));
  assert.match(app, /Registration is currently closed/);
});
