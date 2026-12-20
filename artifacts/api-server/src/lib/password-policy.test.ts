import assert from "node:assert/strict";
import test from "node:test";
import { isCommonOrPatternedPassword } from "./password-policy";

test("common passwords are rejected, including leet and digit-tail variants", () => {
  for (const password of [
    "password",
    "Password123!",
    "P@ssw0rd",
    "sunshine2024",
    "letmein123",
    "welcome123",
    "admin1234",
    "india1234",
    "nirmaq123",
    "iloveyou2",
  ]) {
    assert.equal(isCommonOrPatternedPassword(password), true, password);
  }
});

test("sequences, keyboard walks, repeats and all-digit passwords are rejected", () => {
  for (const password of [
    "12345678",
    "87654321",
    "abcdefgh",
    "qwertyui",
    "asdfghjk",
    "zxcvbnm1",
    "aaaaaaaa",
    "abcabcabc",
    "12121212",
    "9876543210",
    "05121990",
  ]) {
    assert.equal(isCommonOrPatternedPassword(password), true, password);
  }
});

test("passwords built from the account's own details are rejected", () => {
  const context = {
    email: "priya.sharma@example.com",
    displayName: "Priya Sharma",
    organizationName: "Sea Breeze Society",
  };
  assert.equal(
    isCommonOrPatternedPassword("priya@2026x", context),
    true,
  );
  assert.equal(
    isCommonOrPatternedPassword("Sharma!home9", context),
    true,
  );
  assert.equal(
    isCommonOrPatternedPassword("seabreeze#42", context),
    true,
  );
  // Without context the same string is not pattern-rejected: the check
  // is about guessability from known account details, not the word.
  assert.equal(isCommonOrPatternedPassword("Sharma!home9"), false);
});

test("ordinary passphrases and existing test-fixture shapes still pass", () => {
  for (const password of [
    "correct horse battery staple",
    "test-password-valid",
    "new-password-test",
    "victim-password-test",
    "monsoon balcony jasmine 42",
    "Tr4in-window-ledger!",
  ]) {
    assert.equal(isCommonOrPatternedPassword(password), false, password);
  }
});
