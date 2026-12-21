import assert from "node:assert/strict";
import test from "node:test";
import {
  INVESTOR_PREVIEW_COOKIE,
  hashInvestorPreviewToken,
  investorPreviewConfig,
  issueInvestorPreviewCookie,
} from "../lib/investor-preview";
import { SESSION_COOKIE } from "../lib/session";

// A forged session cookie must not bypass the investor-preview
// read-only guard: only a server-verified session may write.
test("investor preview guard is not bypassable by a fake session cookie", async () => {
  const token = "test-token-that-is-long-enough-1234567890";
  const savedHash = process.env.RENOVA_INVESTOR_PREVIEW_TOKEN_HASH;
  const savedExpiry = process.env.RENOVA_INVESTOR_PREVIEW_EXPIRES_AT;
  process.env.RENOVA_INVESTOR_PREVIEW_TOKEN_HASH =
    hashInvestorPreviewToken(token);
  process.env.RENOVA_INVESTOR_PREVIEW_EXPIRES_AT =
    "2999-01-01T00:00:00.000Z";
  try {
    const config = investorPreviewConfig();
    assert.ok(config);
    const preview = issueInvestorPreviewCookie(
      config,
      new Date(Date.now() + 60_000),
    );
    const { investorPreviewReadOnlyGuard } = await import(
      "./investor-preview"
    );
    let statusCode = 0;
    let nextCalled = false;
    const response = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json() {
        return this;
      },
    };
    await investorPreviewReadOnlyGuard(
      {
        method: "POST",
        path: "/enquiries",
        cookies: {
          [INVESTOR_PREVIEW_COOKIE]: preview,
          [SESSION_COOKIE]: "forged-session-token",
        },
      } as never,
      response as never,
      (() => {
        nextCalled = true;
      }) as never,
    );
    assert.equal(statusCode, 403);
    assert.equal(nextCalled, false);
  } finally {
    if (savedHash === undefined)
      delete process.env.RENOVA_INVESTOR_PREVIEW_TOKEN_HASH;
    else process.env.RENOVA_INVESTOR_PREVIEW_TOKEN_HASH = savedHash;
    if (savedExpiry === undefined)
      delete process.env.RENOVA_INVESTOR_PREVIEW_EXPIRES_AT;
    else process.env.RENOVA_INVESTOR_PREVIEW_EXPIRES_AT = savedExpiry;
  }
});
