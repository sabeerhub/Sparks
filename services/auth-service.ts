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
 * a public key placeholder for future E2E support, and creates the
 * profiles row together with the date of birth in the owner-only
 * profile_private table (migration 0012, T3) — in ONE transaction,
 * through the create_own_profile() RPC (migration 0063, N8), which
 * refuses when the birth date is missing or under 13. Cleanup runs
 * if the RPC fails, so a half-created account can't silently block
 * the username/email from ever being used again.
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

  // N8 (migration 0063): the profiles row AND the profile_private
  // (date of birth) row are created together, in ONE transaction,
  // by the create_own_profile() RPC — which refuses when the birth
  // date is missing or under 13. The old flow inserted the profiles
  // row first and the private row second, in two separate requests,
  // so a direct auth.signUp + profiles insert with no private row
  // made an account with no DOB at all; and the direct client INSERT
  // policy on profiles is dropped, so this RPC is now the only way
  // a profiles row comes into being. The RPC inserts the row for
  // auth.uid() itself — no user id is ever sent from here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: profileError } = await (supabase as any).rpc("create_own_profile", {
    p_username: username,
    p_full_name: input.fullName.trim(),
    p_public_key: JSON.stringify(publicJwk),
    p_date_of_birth: input.dateOfBirth,
  });

  if (profileError) await failSignup(profileError);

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
 * T11 (Wave H), F12 (0062): best-effort logging of failed sign-in
 * attempts through the server-side route POST /api/auth/log-login-
 * failed, which writes through log_security_event with the
 * service-role key. Fire-and-forget: it never blocks or delays the
 * login error, and a failure to log is swallowed.
 * It logs ONLY the method ('email' | 'username') — never the
 * identifier, never the password, never the error text. A tampered
 * client simply won't log; the reliable record is the server-side
 * logging in the RPCs. Note the user_id on these rows is NULL: a
 * failed sign-in has no session yet, so auth.uid() is NULL.
 * The browser used to call log_security_event() directly (migration
 * 0019); that RPC's anon grant was revoked in 0062 because anyone
 * on the internet could call it and flood the audit log.
 */
function logFailedSignIn(method: "email" | "username"): void {
  try {
    void fetch("/api/auth/log-login-failed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method }),
    }).then(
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
