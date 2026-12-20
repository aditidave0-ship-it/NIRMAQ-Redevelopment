import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  checkInvestorPreviewAccess,
  exchangeInvestorPreviewToken,
  investorPreviewTokenFromPath,
} from "../src/investor-preview.ts";
import { getPageMeta } from "../src/experience/page-meta.ts";

const read = (relative) =>
  readFileSync(new URL(relative, import.meta.url), "utf8");

test("investor preview token is read only from /preview/<token>", () => {
  assert.equal(
    investorPreviewTokenFromPath("/preview/abc123"),
    "abc123",
  );
  assert.equal(investorPreviewTokenFromPath("/preview/"), null);
  assert.equal(investorPreviewTokenFromPath("/preview/a/b"), null);
  assert.equal(investorPreviewTokenFromPath("/societies"), null);
});

test("investor preview exchange and check fail closed", async () => {
  const ok = async () => ({
    ok: true,
    json: async () => ({ allowed: true }),
  });
  const denied = async () => ({
    ok: false,
    json: async () => ({ error: "Not found" }),
  });
  const boom = async () => {
    throw new Error("offline");
  };
  assert.equal(await exchangeInvestorPreviewToken("x".repeat(40), ok), true);
  assert.equal(await exchangeInvestorPreviewToken("x".repeat(40), denied), false);
  assert.equal(await checkInvestorPreviewAccess(boom), false);
});

test("investor preview routes are noindex and Coming Soon described", () => {
  const meta = getPageMeta("/preview/some-token", "COMING_SOON");
  assert.equal(meta.robots, "noindex, nofollow");
  assert.equal(meta.title, "NIRMAQ | Coming Soon");
  assert.ok(meta.ogImage);
  const robots = read("../public/robots.txt");
  assert.match(robots, /Disallow: \/preview\//);
});

test("coming soon og tags exist for WhatsApp preview", () => {
  const meta = getPageMeta("/", "COMING_SOON");
  assert.equal(meta.title, "NIRMAQ | Coming Soon");
  assert.match(meta.description, /REDEVELOPMENT, REIMAGINED\./);
  assert.ok(meta.ogImage.startsWith("https://nirmaq.in/"));
});
