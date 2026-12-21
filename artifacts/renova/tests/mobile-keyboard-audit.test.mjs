import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL("../src/experience/experience.css", import.meta.url),
  "utf8",
);
const header = readFileSync(
  new URL("../src/experience/Header.tsx", import.meta.url),
  "utf8",
);
const getStarted = readFileSync(
  new URL("../src/experience/GetStarted.tsx", import.meta.url),
  "utf8",
);

// Mobile 375/390 + keyboard audit, 21 Dec 2026. Four clear defects:
// 1. Skip-link label painted navy on navy by `.renova-experience a`.
// 2. /get-started eyebrow under the absolutely positioned home header.
// 3. Escape closing the mobile menu dropped keyboard focus to <body>.
// 4. Consent-banner buttons missed the site focus ring.
test("skip link label stays white on its navy background", () => {
  assert.match(
    css,
    /\.renova-experience \.experience-skip,[\s\S]*?\{[^}]*color:\s*white;/,
  );
});

test("get-started section clears the absolute header", () => {
  assert.match(getStarted, /experience-get-started/);
  const rule = css.match(
    /\.renova-home-reference \.experience-get-started \{([^}]*)\}/,
  );
  assert.ok(rule, "get-started padding rule exists");
  const padding = rule[1].match(/padding-top:\s*(\d+)px;/);
  assert.ok(padding && Number(padding[1]) >= 120, "clears 88px header");
});

test("Escape returns focus to the menu button", () => {
  assert.match(header, /menuButton\.current\?\.focus\(\)/);
  assert.match(header, /ref=\{menuButton\}/);
});

test("consent banner buttons get the site focus ring", () => {
  assert.match(
    css,
    /\.analytics-consent-banner :focus-visible \{[^}]*outline:\s*3px solid/,
  );
});
