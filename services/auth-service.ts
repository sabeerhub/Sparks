/**
 * services/auth-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Pure Supabase Auth + profile calls — no React here, so this is testable
 * and reusable independent of hooks/useAuth.ts, which wraps these in state.
 *
 * V1 note: a public key is still generated and stored on profiles.public_key
 * at signup (harmless, world-readable) so a future version can introduce
 * true E2E encryption without a schema change. The private key is no
 * longer generated, persisted, or used anywhere client-side — see
 * services/message-service.ts header for the full reasoning.
 */

import { createClient } from "@/lib/supabase";
import { generateKeyPair, exportPublicKeyJwk } from "@/lib/crypto";
import type { OwnProfile, Profile } from "@/types";

const supabase = createClient();

// ─── Username availability ──────────────────────────────────────────────────

export async function checkUsernameAvailable(username: string): Promise<boolean> {
  if (!username) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).rpc("is_username_available", {
      p_username: username,
    });
    if (error) return false;
    return data === true;
  } catch {
    return false;
  }
}

/**
 * The change screen's check (migration 0048): same answer as
 * checkUsernameAvailable, except a name the CALLER gave up within
 * the last 14 days reads as available — it is theirs to take back.
 * Signup keeps the anonymous check above; only a signed-in user
 * changing their own name uses this one.
 */
export async function checkUsernameAvailableForMe(username: string): Promise<boolean> {
  if (!username) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data, error } = await (supabase as any).rpc("is_username_available_for_me", {
      p_username: username,
    });
    if (error) return false;
    return data === true;
  } catch {
    return false;
  }
}

// ─── Signup ──────────────────────────────────────────────────────────────────

export interface SignUpInput {
  fullName: string;
  username: string;
  email: string;
  password: string;
  /** v1.12.0 — ISO date (YYYY-MM-DD) from the signup DOB step. Stored in profile_private.date_of_birth (migration 0012, T3) — never in profiles. */
  dateOfBirth: string;
}

export interface SignUpResult {
  userId: string;
  emailConfirmationRequired: boolean;
}

/**
 * Full signup: creates the Supabase Auth user (email+password), generates
 * a public key placeholder for future E2E support, creates the profiles
 * row, and stores the date of birth in the owner-only profile_private
 * table (migration 0012, T3) — in that order, with cleanup if a later
 * step fails so a half-created account can't silently block the
 * username/email from ever being used again.
 */
export async function signUp(input: SignUpInput): Promise<SignUpResult> {
  const username = input.username.toLowerCase().trim();

  const { data: authData, error: authError } = await supabase.auth.signUp({
    email: input.email.trim(),
    password: input.password,
  });

  if (authError) throw authError;
  if (!authData.user) throw new Error("Sign up did not return a user");

  const userId = authData.user.id;
  const emailConfirmationRequired = authData.session === null;

  const keyPair = await generateKeyPair();
  const publicJwk = await exportPublicKeyJwk(keyPair.publicKey);

  const failSignup = async (err: unknown) => {
    // T4 (migration 0013): cleanup is bound to the account this request
    // just created — pass its own user id, so the call can only delete
    // this fresh account, never anyone else's. An attacker who knows
    // only the email cannot use it.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (supabase as any)
      .rpc("cleanup_failed_signup", { p_email: input.email.trim(), p_user_id: userId })
      .catch(() => {});
    throw err;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: profileError } = await (supabase.from("profiles") as any).insert({
    id: userId,
    username,
    full_name: input.fullName.trim(),
    bio: null,
    avatar_url: null,
    public_key: JSON.stringify(publicJwk),
  });

  if (profileError) await failSignup(profileError);

  // v1.12.0 — date of birth from the signup flow (migration 0012).
  // Owner-only table: if it does not exist yet (migration not run),
  // the insert fails visibly and signup stops — the DOB is never
  // silently dropped. Run 0012 before going live.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: privateError } = await (supabase.from("profile_private") as any).insert({
    user_id: userId,
    date_of_birth: input.dateOfBirth,
  });

  if (privateError) await failSignup(privateError);

  return { userId, emailConfirmationRequired };
}

export async function resendVerificationEmail(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: "signup",
    email: email.trim(),
  });
  if (error) throw error;
}

// ─── Login ───────────────────────────────────────────────────────────────────

/**
 * T11 (Wave H): best-effort logging of failed sign-in attempts through
 * log_security_event (migration 0019). Fire-and-forget: it never blocks
 * or delays the login error, and a failure to log is swallowed.
 * It logs ONLY the method ('email' | 'username') — never the
 * identifier, never the password, never the error text. A tampered
 * client simply won't log; the reliable record is the server-side
 * logging in the RPCs. Note the user_id on these rows is NULL: a
 * failed sign-in has no session yet, so auth.uid() is NULL.
 */
function logFailedSignIn(method: "email" | "username"): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("log_security_event", {
        p_event_type: "login_failed",
        p_details: { method },
      })
      .then(
        () => undefined,
        () => undefined
      );
  } catch {
    // Logging must never break login.
  }
}

/**
 * Username login goes through the `username-login` Edge Function (T4,
 * migration 0013): the username → email lookup happens server-side
 * with the service-role key, the function signs in there, and returns
 * only the session tokens — the email is never returned to an
 * anonymous caller. The old `email_for_username` RPC (granted to
 * `anon`) is dropped in 0013. The Edge Function must be deployed
 * before this code goes live; if it is not deployed yet, username
 * login fails with the generic error below — email login is unaffected.
 */
interface UsernameLoginResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  user: any;
}

export async function signInWithEmailOrUsername(
  identifier: string,
  password: string
) {
  const trimmed = identifier.trim();
  const isEmail = trimmed.includes("@");

  if (!isEmail) {
    const { data, error } = await supabase.functions.invoke("username-login", {
      body: { username: trimmed.toLowerCase(), password },
    });

    const sessionTokens = (data ?? {}) as Partial<UsernameLoginResponse>;
    if (
      error ||
      typeof sessionTokens.access_token !== "string" ||
      typeof sessionTokens.refresh_token !== "string"
    ) {
      logFailedSignIn("username");
      throw new Error("Invalid email/username or password.");
    }

    const { data: sessionData, error: sessionError } =
      await supabase.auth.setSession({
        access_token: sessionTokens.access_token,
        refresh_token: sessionTokens.refresh_token,
      });

    if (sessionError || !sessionData.session) {
      logFailedSignIn("username");
      throw new Error("Invalid email/username or password.");
    }

    return sessionData;
  }

  const { data: signInData, error: signInError } =
    await supabase.auth.signInWithPassword({ email: trimmed, password });

  if (signInError) {
    logFailedSignIn("email");
    throw new Error("Invalid email/username or password.");
  }

  return signInData;
}

// ─── Password reset ──────────────────────────────────────────────────────────

export async function requestPasswordReset(email: string): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${window.location.origin}/auth/callback?type=recovery`,
  });
  if (error) throw error;
}

export async function confirmPasswordReset(newPassword: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

// ─── Profile lookup ──────────────────────────────────────────────────────────

/**
 * The caller's OWN profile, including their date of birth from the
 * owner-only profile_private table (migration 0012, T3). The profiles
 * select here is the owner's own row only (eq their id); the DOB
 * merge reads the private table, which RLS restricts to the owner.
 * Never call this for another user — use PUBLIC_PROFILE_COLUMNS.
 */
export async function fetchOwnProfile(userId: string): Promise<OwnProfile | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [{ data }, { data: privateData }] = await Promise.all([
    (supabase.from("profiles") as any)
      .select("*")
      .eq("id", userId)
      .maybeSingle(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("profile_private") as any)
      .select("date_of_birth")
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  if (!data) return null;
  return {
    ...(data as Profile),
    date_of_birth: (privateData as { date_of_birth: string | null } | null)?.date_of_birth ?? null,
  };
}
