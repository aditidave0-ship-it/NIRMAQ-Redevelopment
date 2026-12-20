import test from "node:test";
import assert from "node:assert/strict";
import {
  hashInvestorPreviewToken,
  investorPreviewConfig,
  investorPreviewCookieValid,
  investorPreviewTokenMatches,
  issueInvestorPreviewCookie,
} from "./investor-preview";

const TOKEN = "test-token-that-is-long-enough-1234567890";
const config = investorPreviewConfig({
  RENOVA_INVESTOR_PREVIEW_TOKEN_HASH: hashInvestorPreviewToken(TOKEN),
  RENOVA_INVESTOR_PREVIEW_EXPIRES_AT: "2027-01-01T00:00:00.000Z",
} as NodeJS.ProcessEnv);

test("investor preview config fails closed when unconfigured", () => {
  assert.equal(investorPreviewConfig({} as NodeJS.ProcessEnv), null);
  assert.equal(
    investorPreviewConfig({
      RENOVA_INVESTOR_PREVIEW_TOKEN_HASH: "not-a-hash",
      RENOVA_INVESTOR_PREVIEW_EXPIRES_AT: "2027-01-01T00:00:00.000Z",
    } as NodeJS.ProcessEnv),
    null,
  );
});

test("investor preview token match is exact and length-guarded", () => {
  assert.ok(config);
  assert.equal(investorPreviewTokenMatches(TOKEN, config), true);
  assert.equal(investorPreviewTokenMatches(`${TOKEN}x`, config), false);
  assert.equal(investorPreviewTokenMatches("short", config), false);
  assert.equal(investorPreviewTokenMatches(undefined, config), false);
});

test("investor preview cookie verifies, expires, and revokes on rotation", () => {
  assert.ok(config);
  const expiresAt = new Date("2026-12-21T00:00:00.000Z");
  const cookie = issueInvestorPreviewCookie(config, expiresAt);
  assert.equal(
    investorPreviewCookieValid(cookie, config, new Date("2026-12-20T12:00:00Z")),
    true,
  );
  assert.equal(
    investorPreviewCookieValid(cookie, config, new Date("2026-12-21T00:00:01Z")),
    false,
  );
  const rotated = investorPreviewConfig({
    RENOVA_INVESTOR_PREVIEW_TOKEN_HASH: hashInvestorPreviewToken(
      "a-different-long-enough-token-0987654321",
    ),
    RENOVA_INVESTOR_PREVIEW_EXPIRES_AT: "2027-01-01T00:00:00.000Z",
  } as NodeJS.ProcessEnv);
  assert.equal(
    investorPreviewCookieValid(cookie, rotated, new Date("2026-12-20T12:00:00Z")),
    false,
  );
  assert.equal(investorPreviewCookieValid("v1.123.forged", config), false);
  assert.equal(investorPreviewCookieValid(undefined, config), false);
  assert.equal(investorPreviewCookieValid(cookie, null), false);
});
