import assert from "node:assert/strict";
import test from "node:test";
import { parseAdminListPagination, parseListPagination } from "./pagination";

// Video-22 checklist (paginate long lists): admin queues page beyond the
// newest 250 rows instead of silently truncating, with the old response
// preserved by default for existing clients.

test("admin pagination defaults preserve the historical 250-row response", () => {
  assert.deepEqual(parseAdminListPagination({}), { limit: 250, offset: 0 });
  assert.deepEqual(parseAdminListPagination(undefined), {
    limit: 250,
    offset: 0,
  });
});

test("admin pagination accepts explicit limit and offset as strings", () => {
  assert.deepEqual(parseAdminListPagination({ limit: "50", offset: "250" }), {
    limit: 50,
    offset: 250,
  });
});

test("admin pagination rejects limits above the 250 cap and bad offsets", () => {
  assert.throws(() => parseAdminListPagination({ limit: 251 }));
  assert.throws(() => parseAdminListPagination({ limit: 0 }));
  assert.throws(() => parseAdminListPagination({ offset: -1 }));
});

test("public list pagination is unchanged (100 cap)", () => {
  assert.deepEqual(parseListPagination({}), { limit: 100, offset: 0 });
  assert.throws(() => parseListPagination({ limit: 101 }));
});

// Security audit 2026-12-21: offset cap, digit-strings only, unknown
// query params rejected.
test("pagination caps offset and rejects coercion tricks", () => {
  assert.deepEqual(parseListPagination({ limit: "10", offset: "1000000" }), {
    limit: 10,
    offset: 1000000,
  });
  assert.throws(() => parseListPagination({ offset: "1000001" }));
  assert.throws(() => parseListPagination({ limit: "1e2" }));
  assert.throws(() => parseListPagination({ limit: "" }));
  assert.throws(() => parseListPagination({ limit: true }));
  assert.throws(() => parseListPagination({ limit: ["10", "20"] }));
  assert.throws(() => parseListPagination({ debug: "1" }));
  assert.throws(() => parseAdminListPagination({ offset: 1000001 }));
});
