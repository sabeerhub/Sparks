/**
 * lib/username.ts
 * ─────────────────────────────────────────────────────────────────────────
 * The ONE place username rules live. Every surface — signup, the live
 * availability check, the Settings → Account change, and the profile
 * edit path — uses these functions, so the rule can never drift between
 * two copies of a regex again (before this file, the rule lived in
 * utils/helpers as USERNAME_PATTERN and as a second regex in
 * services/chat-service.ts, and the database only checked length).
 *
 * Rules — Instagram-standard, owner-confirmed 2026-12-07:
 *   • 1–30 characters (Instagram's form-tested limit; some guides say
 *     3–30, but Instagram's own sign-up form accepts a 1-character
 *     name — the "at least one letter" rule below is what keeps a
 *     1-character name meaningful).
 *   • ONLY small letters a–z, numbers 0–9, dot `.`, underscore `_`.
 *     No hyphen, no capitals — input is lowercased before checking,
 *     so typing capitals just becomes small letters.
 *   • No dot at the start or end, and never two dots in a row.
 *   • Must contain at least one letter (so "123" is not a username).
 *   • Five names the platform itself needs are reserved and nobody
 *     can take them: sparks, admin, support, official, help.
 *   • Uniqueness is case-insensitive — the database enforces it with
 *     the unique index on lower(username) (migration 0004).
 *
 * What this file does NOT decide: how often a username may change.
 * That is the owner's 30-day rule, enforced server-side by the
 * guard trigger in migration 0048 — this file only checks the shape
 * of a name. The 14-day hold on an old name after a change is also
 * in 0048 (username_history + the same trigger).
 *
 * Every message is one plain sentence, no jargon.
 */

export const USERNAME_MIN_LENGTH = 1;
export const USERNAME_MAX_LENGTH = 30;

/** Names the platform itself needs — nobody can register them. */
export const RESERVED_USERNAMES = ["sparks", "admin", "support", "official", "help"] as const;

/** Trim + lowercase, the way every write path stores a username. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isReservedUsername(raw: string): boolean {
  return (RESERVED_USERNAMES as readonly string[]).includes(normalizeUsername(raw));
}

/**
 * Returns the plain-words reason a username cannot be used, or null
 * when it is fine. Checks run in the order a person would fix them:
 * length first, then characters, then the dot rules, then reserved.
 */
export function validateUsername(raw: string): string | null {
  const username = normalizeUsername(raw);
  if (!username) return "Choose a username.";
  if (username.length > USERNAME_MAX_LENGTH) return "Usernames can be at most 30 characters.";
  if (/[^a-z0-9._]/.test(username)) return "Usernames can only use small letters, numbers, dots and underscores.";
  if (!/[a-z]/.test(username)) return "Usernames must contain at least one letter.";
  if (username.startsWith(".") || username.endsWith(".")) return "Usernames can't start or end with a dot.";
  if (username.includes("..")) return "Usernames can't have two dots in a row.";
  if (isReservedUsername(username)) return "That username is reserved. Choose a different one.";
  return null;
}

/** True when the name passes every rule. Kept for callers that only need a yes/no. */
export function isValidUsername(raw: string): boolean {
  return validateUsername(raw) === null;
}
