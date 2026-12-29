import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  FREQUENTLY_ASKED_QUESTIONS,
  faqPageJsonLd,
} from "../src/experience/faqs.ts";

const appSource = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");

test("FAQPage schema matches the visible FAQ text exactly", () => {
  const schema = faqPageJsonLd();
  assert.equal(schema["@context"], "https://schema.org");
  assert.equal(schema["@type"], "FAQPage");
  assert.equal(schema.mainEntity.length, FREQUENTLY_ASKED_QUESTIONS.length);
  schema.mainEntity.forEach((entity, index) => {
    const [question, answer] = FREQUENTLY_ASKED_QUESTIONS[index];
    assert.equal(entity["@type"], "Question");
    assert.equal(entity.name, question);
    assert.equal(entity.acceptedAnswer["@type"], "Answer");
    assert.equal(entity.acceptedAnswer.text, answer);
  });
});

test("FAQ page renders the shared list, the schema, and every answer in the DOM", () => {
  assert.match(appSource, /FREQUENTLY_ASKED_QUESTIONS\.filter/);
  assert.match(appSource, /application\/ld\+json/);
  assert.match(appSource, /JSON\.stringify\(faqPageJsonLd\(\)\)/);
  // Collapsed answers stay in the prerendered DOM (hidden), so direct-answer
  // crawlers see the same text a visitor can expand — schema never promises
  // content the page does not contain.
  assert.match(appSource, /<p hidden=\{openIndex !== index\}>\{answer\}<\/p>/);
  // No second, drifting copy of the questions in App.tsx.
  assert.doesNotMatch(appSource, /const frequentlyAskedQuestions/);
});

test("FAQ content invents no fees, reviews, address or phone", () => {
  const text = FREQUENTLY_ASKED_QUESTIONS.flat().join(" ");
  assert.doesNotMatch(text, /₹|Rs\.?\s?\d|%|ratings|reviews|testimonials/i);
  assert.doesNotMatch(text, /\b\d{10}\b/);
});
