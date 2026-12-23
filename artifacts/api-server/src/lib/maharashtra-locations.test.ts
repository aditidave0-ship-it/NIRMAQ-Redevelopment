import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAHARASHTRA_DISTRICTS } from "./maharashtra-locations";

// Validates the generated LGD snapshot (see the header in
// maharashtra-locations.ts for source, licence and update procedure).
// Taluka parentage is implicit in the nesting: every taluka appears
// exactly once, under exactly one district.

test("Maharashtra snapshot has 36 districts and 358 talukas", () => {
  assert.equal(MAHARASHTRA_DISTRICTS.length, 36);
  const talukaCount = MAHARASHTRA_DISTRICTS.reduce(
    (sum, district) => sum + district.talukas.length,
    0,
  );
  assert.equal(talukaCount, 358);
});

test("district and taluka codes are unique and names are non-empty", () => {
  const districtCodes = MAHARASHTRA_DISTRICTS.map((district) => district.code);
  assert.equal(new Set(districtCodes).size, districtCodes.length);

  const talukaCodes = MAHARASHTRA_DISTRICTS.flatMap((district) =>
    district.talukas.map((taluka) => taluka.code),
  );
  assert.equal(new Set(talukaCodes).size, talukaCodes.length);

  for (const district of MAHARASHTRA_DISTRICTS) {
    assert.match(district.code, /^\d+$/);
    assert.ok(district.name.trim().length > 0);
    for (const taluka of district.talukas) {
      assert.match(taluka.code, /^\d+$/);
      assert.ok(taluka.name.trim().length > 0);
    }
  }
});

test("districts and talukas are sorted by name", () => {
  const districtNames = MAHARASHTRA_DISTRICTS.map((district) => district.name);
  assert.deepEqual(districtNames, [...districtNames].sort());
  for (const district of MAHARASHTRA_DISTRICTS) {
    const talukaNames = district.talukas.map((taluka) => taluka.name);
    assert.deepEqual(talukaNames, [...talukaNames].sort());
  }
});

test("Mumbai City district (LGD code 482, listed as \"Mumbai\") has 0 talukas", () => {
  const mumbaiCity = MAHARASHTRA_DISTRICTS.find(
    (district) => district.code === "482",
  );
  assert.ok(mumbaiCity);
  assert.equal(mumbaiCity.name, "Mumbai");
  assert.equal(mumbaiCity.talukas.length, 0);
  // It is the only district with no talukas.
  assert.equal(
    MAHARASHTRA_DISTRICTS.filter((district) => district.talukas.length === 0)
      .length,
    1,
  );
});

test("renova and api-server copies are byte-identical", () => {
  const apiServerCopy = readFileSync(
    new URL("./maharashtra-locations.ts", import.meta.url),
  );
  const renovaCopy = readFileSync(
    new URL(
      "../../../renova/src/data/maharashtra-locations.ts",
      import.meta.url,
    ),
  );
  assert.ok(apiServerCopy.equals(renovaCopy));
});
