import assert from "node:assert/strict";
import test from "node:test";
import profilesRouter, { httpsUrl } from "./profiles";
import opportunitiesRouter from "./opportunities";

function routeMethods(router: unknown) {
  return (
    router as {
      stack: Array<{
        route?: { path: string; methods: Record<string, boolean> };
      }>;
    }
  ).stack
    .filter((layer) => layer.route)
    .map(
      (layer) =>
        `${Object.keys(layer.route!.methods)[0].toUpperCase()} ${layer.route!.path}`,
    );
}

test("profile ownership, preview, and marketplace routes are registered", () => {
  assert.deepEqual(routeMethods(profilesRouter), [
    "GET /profiles/me",
    "PUT /profiles/me",
    "GET /profiles/me/preview",
    "GET /marketplace/organizations/:id",
  ]);
});

test("opportunity detail, interest tracking, and society review routes are registered", () => {
  const routes = routeMethods(opportunitiesRouter);
  for (const route of [
    "GET /opportunities",
    "POST /opportunities",
    "GET /societies/me/opportunities",
    "PATCH /societies/me/opportunities/:id",
    "POST /societies/me/opportunities/:id/publish",
    "POST /societies/me/opportunities/:id/close",
    "GET /opportunities/:id",
    "POST /opportunities/:id/interests",
    "GET /organizations/me/interests",
    "DELETE /organizations/me/interests/:id",
    "GET /societies/me/interests",
    "PATCH /societies/me/interests/:id",
  ])
    assert.equal(routes.includes(route), true, `${route} should be registered`);
});

test("profile URLs must use https (no javascript:/data:/http: hrefs)", () => {
  const schema = httpsUrl(500);
  assert.equal(schema.safeParse("https://example.com").success, true);
  assert.equal(schema.safeParse(null).success, true);
  assert.equal(schema.safeParse(undefined).success, true);
  assert.equal(schema.safeParse("http://example.com").success, false);
  assert.equal(schema.safeParse("javascript:alert(1)").success, false);
  assert.equal(schema.safeParse("data:text/html,<script>1</script>").success, false);
  assert.equal(schema.safeParse("not a url").success, false);
});
