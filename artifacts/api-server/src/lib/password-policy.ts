// Server-side common-password rejection (Video 4 gap, 20 Dec 2026).
//
// The length floor is 12 (raised 2026-12-21 with owner authorisation,
// matching first-admin provisioning). What this adds is the
// missing half — passwords that are long enough but trivially guessable
// (common passwords, keyboard walks, sequences, repeats, and passwords
// built from the account's own email/name/organisation) are refused at
// every place a password is SET: registration, password reset and
// logged-in password change (all share passwordSchema in routes/auth.ts).
// Login is deliberately NOT checked: an existing password must keep
// working until its owner changes it.
//
// No external breached-password service is called (that would send a
// password-derived value off-box and needs an owner decision); this is a
// local, deterministic denylist + pattern check. It is a floor, not a
// strength meter: passing it does not mean a password is strong.

export const PASSWORD_POLICY_MESSAGE =
  "Choose a less common password — avoid common passwords, keyboard patterns, sequences, repeats, and your name, email or organisation name. A longer passphrase is better.";

const COMMON_PASSWORDS = new Set([
  "password",
  "passw0rd",
  "password123",
  "123456",
  "12345678",
  "123456789",
  "1234567890",
  "12345",
  "123123",
  "111111",
  "000000",
  "654321",
  "123321",
  "qwerty",
  "qwerty123",
  "qwertyuiop",
  "asdfghjkl",
  "zxcvbnm",
  "1qaz2wsx",
  "qazwsx",
  "abc123",
  "abcd1234",
  "letmein",
  "welcome",
  "welcome123",
  "admin",
  "admin123",
  "administrator",
  "login",
  "user",
  "guest",
  "test",
  "test1234",
  "changeme",
  "default",
  "secret",
  "sunshine",
  "iloveyou",
  "princess",
  "football",
  "baseball",
  "dragon",
  "monkey",
  "shadow",
  "master",
  "superman",
  "batman",
  "trustno1",
  "starwars",
  "whatever",
  "freedom",
  "hello123",
  "world123",
  "computer",
  "internet",
  "samsung",
  "google",
  "facebook",
  "instagram",
  "whatsapp",
  "india",
  "india123",
  "mumbai",
  "delhi",
  "bharat",
  "hindustan",
  "cricket",
  "bollywood",
  "nirmaq",
  "renova",
  "redevelopment",
  "society",
  "housing",
]);

const KEYBOARD_ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[@4]/g, "a")
    .replace(/0/g, "o")
    .replace(/[1!|]/g, "i")
    .replace(/3/g, "e")
    .replace(/[$5]/g, "s")
    .replace(/7/g, "t")
    .replace(/[^a-z0-9]/g, "");
}

// "Password123!" -> "password"; "sunshine2024" -> "sunshine".
function stripTrailingDigits(value: string): string {
  return value.replace(/\d+$/, "");
}

function isSequence(value: string): boolean {
  if (value.length < 6) return false;
  let ascending = true;
  let descending = true;
  for (let i = 1; i < value.length; i++) {
    const diff = value.charCodeAt(i) - value.charCodeAt(i - 1);
    if (diff !== 1) ascending = false;
    if (diff !== -1) descending = false;
  }
  return ascending || descending;
}

function containsKeyboardWalk(value: string): boolean {
  if (value.length < 6) return false;
  for (const row of KEYBOARD_ROWS) {
    const reversed = [...row].reverse().join("");
    for (let length = 6; length <= row.length; length++) {
      for (let start = 0; start + length <= row.length; start++) {
        if (value.includes(row.slice(start, start + length))) return true;
        if (value.includes(reversed.slice(start, start + length))) return true;
      }
    }
  }
  return false;
}

function isRepeat(value: string): boolean {
  if (value.length < 8) return false;
  for (let period = 1; period <= value.length / 2; period++) {
    if (value.length % period !== 0) continue;
    if (value.slice(0, period).repeat(value.length / period) === value)
      return true;
  }
  return false;
}

export type PasswordContext = {
  email?: string;
  displayName?: string;
  organizationName?: string;
};

// Generic words that appear in names/organisations but carry no
// account-specific guessability; without this, every fixture password
// containing "test" (and any real password containing "society") is
// refused for the wrong reason.
const CONTEXT_STOPWORDS = new Set([
  "test",
  "only",
  "society",
  "housing",
  "developer",
  "professional",
  "example",
  "invalid",
  "user",
  "admin",
  "account",
  "cooperative",
  "limited",
  "private",
  "company",
]);

function contextTokens(context?: PasswordContext): string[] {
  if (!context) return [];
  const raw = [
    context.email?.split("@")[0] ?? "",
    context.displayName ?? "",
    context.organizationName ?? "",
  ];
  const tokens = new Set<string>();
  for (const value of raw) {
    for (const part of value.toLowerCase().split(/[^a-z0-9]+/)) {
      const token = normalize(part);
      if (token.length >= 4 && !CONTEXT_STOPWORDS.has(token))
        tokens.add(token);
    }
    const whole = normalize(value);
    if (whole.length >= 4 && !CONTEXT_STOPWORDS.has(whole))
      tokens.add(whole);
  }
  return [...tokens];
}

export function isCommonOrPatternedPassword(
  password: string,
  context?: PasswordContext,
): boolean {
  const normalized = normalize(password);
  if (!normalized) return true;
  // Check both the leet-decoded form ("P@ssw0rd" -> "password") and the
  // plain form ("Password123!" -> "password123"): leet decoding turns a
  // digit tail into letters, so either form alone misses a variant.
  const plain = password.toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const candidate of [normalized, plain]) {
    if (COMMON_PASSWORDS.has(candidate)) return true;
    if (COMMON_PASSWORDS.has(stripTrailingDigits(candidate))) return true;
    const alphaCore = candidate.replace(/\d/g, "");
    if (alphaCore.length >= 4 && COMMON_PASSWORDS.has(alphaCore)) return true;
  }
  // All digits (a PIN, a date, a phone fragment) or all one character.
  if (/^\d+$/.test(password.trim())) return true;
  if (isRepeat(normalized)) return true;
  if (isSequence(normalized)) return true;
  if (containsKeyboardWalk(normalized)) return true;
  for (const token of contextTokens(context)) {
    if (normalized.includes(token)) return true;
  }
  return false;
}
