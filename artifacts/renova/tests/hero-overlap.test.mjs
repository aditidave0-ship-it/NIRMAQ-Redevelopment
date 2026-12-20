import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL("../src/experience/experience.css", import.meta.url),
  "utf8",
);

// Regression guard (20 Dec 2026 screenshot): the dark stakeholder bar is
// absolutely positioned at the hero's bottom. A fixed hero height made the
// copy overflow underneath it on short viewports, covering the
// "Discover How It Works" control. The hero must be free to grow, with
// bottom padding reserving room for the bar plus a clear gap.
test("hero: no fixed height, bottom room reserved for stakeholder bar", () => {
  const heroRule = css.match(
    /\.renova-home-reference \.experience-hero \{([^}]*)\}/,
  );
  assert.ok(heroRule, "reference hero rule exists");
  const body = heroRule[1].replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(body, /(^|\s)height\s*:/, "hero height must not be fixed");
  const padding = body.match(/padding:\s*130px\s+[^;]*?\s(\d+)px\s*;/);
  assert.ok(padding, "hero padding declared");
  assert.ok(
    Number(padding[1]) >= 130,
    `bottom padding ${padding[1]}px must reserve bar (34px offset + ~68px) plus gap`,
  );
});
