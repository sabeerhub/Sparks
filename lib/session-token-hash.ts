/**
 * lib/session-token-hash.ts
 * ─────────────────────────────────────────────────────────────────────────
 * One-way fingerprint for a Supabase refresh token (T2).
 *
 * The app must never store a full refresh token — it is a bearer
 * credential that signs in as the user. user_sessions holds only the
 * SHA-256 hex hash of the token, which identifies "this device" for
 * recordSession / touchSession / listSessions / revokeAllOtherSessions
 * and for the middleware revoke check, without yielding a usable
 * token to anyone who reads the database. Refresh tokens are long
 * random strings, so the unsalted hash is not brute-forceable in
 * practice; the hash is a fingerprint, not a secret to protect.
 *
 * Pure Web Crypto — runs in the browser, in Node, and in the Edge
 * runtime (middleware), so the client and the middleware share the
 * exact same fingerprint. Returns null when Web Crypto is
 * unavailable or the input is empty; callers must treat null as
 * "cannot identify this session" and never fall back to the raw
 * token.
 */
export async function hashRefreshToken(token: string | null | undefined): Promise<string | null> {
  if (!token) return null;
  try {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(token)
    );
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return null;
  }
}
