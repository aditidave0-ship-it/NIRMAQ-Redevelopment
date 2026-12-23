import assert from "node:assert/strict";
import test from "node:test";
import {
  isAllowedRequestOrigin,
  rejectCrossSiteRequest,
  requestOrigin,
} from "./request-origin";

function fakeRequest(headers: Record<string, string>) {
  return { get: (name: string) => headers[name.toLowerCase()] };
}

test("origin comes from Origin, else Referer, else null", () => {
  assert.equal(
    requestOrigin(fakeRequest({ origin: "https://nirmaq.in" })),
    "https://nirmaq.in",
  );
  assert.equal(
    requestOrigin(
      fakeRequest({ referer: "https://nirmaq.in/feasibility-check" }),
    ),
    "https://nirmaq.in",
  );
  assert.equal(requestOrigin(fakeRequest({})), null);
});

test("allow-list is CORS_ORIGINS plus the app URL origin", () => {
  const env = {
    CORS_ORIGINS: "https://nirmaq.in, https://preview.example",
    RENOVA_APP_URL: "https://app.example/",
  } as NodeJS.ProcessEnv;
  assert.equal(isAllowedRequestOrigin("https://nirmaq.in", env), true);
  assert.equal(isAllowedRequestOrigin("https://preview.example", env), true);
  assert.equal(isAllowedRequestOrigin("https://app.example", env), true);
  assert.equal(isAllowedRequestOrigin("https://evil.example", env), false);
  assert.equal(isAllowedRequestOrigin("https://nirmaq.in", {}), false);
});

test("cross-site requests are refused, headerless ones pass", () => {
  const previous = process.env.CORS_ORIGINS;
  process.env.CORS_ORIGINS = "https://nirmaq.in";
  try {
    let refused: { status?: number; body?: unknown } = {};
    const response = {
      status(code: number) {
        refused.status = code;
        return {
          json(body: unknown) {
            refused.body = body;
          },
        };
      },
    };
    assert.equal(
      rejectCrossSiteRequest(
        fakeRequest({ origin: "https://evil.example" }),
        response,
      ),
      true,
    );
    assert.equal(refused.status, 403);
    refused = {};
    assert.equal(
      rejectCrossSiteRequest(
        fakeRequest({ origin: "https://nirmaq.in" }),
        response,
      ),
      false,
    );
    assert.equal(rejectCrossSiteRequest(fakeRequest({}), response), false);
  } finally {
    if (previous === undefined) delete process.env.CORS_ORIGINS;
    else process.env.CORS_ORIGINS = previous;
  }
});
