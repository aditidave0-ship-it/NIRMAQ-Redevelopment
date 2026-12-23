import assert from "node:assert/strict";
import test from "node:test";
import societyEnquiriesRouter from "./society-enquiries";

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

test("society enquiry routes are registered", () => {
  const routes = routeMethods(societyEnquiriesRouter);
  assert.equal(routes.includes("POST /society-enquiries"), true);
  assert.equal(
    routes.includes("PUT /society-enquiries/:reference/documents"),
    true,
  );
  assert.equal(
    routes.includes("GET /admin/society-enquiries/:reference"),
    true,
  );
  assert.equal(
    routes.includes(
      "GET /admin/society-enquiries/:reference/documents/:documentId/download",
    ),
    true,
  );
});
