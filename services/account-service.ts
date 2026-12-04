/**
 * services/account-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Account-level actions from Settings → Account: name/username/email/
 * password changes, data export, and account deletion.
 */

import { createClient } from "@/lib/supabase";
import { checkUsernameAvailable } from "@/services/auth-service";

const supabase = createClient();

export async function updateFullName(newName: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const trimmed = newName.trim();
  if (!trimmed) throw new Error("Name can't be empty");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("profiles") as any)
    .update({ full_name: trimmed })
    .eq("id", user.id);
  if (error) throw error;
}

export async function updateUsername(newUsername: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const cleaned = newUsername.trim().toLowerCase();
  if (!cleaned) throw new Error("Username can't be empty");

  const available = await checkUsernameAvailable(cleaned);
  if (!available) throw new Error("That username is already taken");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("profiles") as any)
    .update({ username: cleaned })
    .eq("id", user.id);
  if (error) throw error;
}

/**
 * T8 — Re-authentication before a password or email change.
 *
 * updateUser() alone trusts only the current session, so a stolen
 * session used to become a permanent account takeover in one call:
 * change the password and the real owner is locked out. Both
 * updatePassword() and requestEmailChange() now re-authenticate first
 * with signInWithPassword() using the user's own email (from getUser(),
 * never from client input) + the current password the user types —
 * the same signInWithPassword pattern services/auth-service.ts uses
 * for login. A wrong current password throws a generic error that does
 * not leak whether the email exists (the email is the caller's own,
 * read server-side from their session).
 *
 * Google-only accounts: an account that signs in with Google has no
 * password, so there is nothing to re-authenticate with. Rather than
 * silently skipping the check for those accounts, re-authentication
 * refuses with a clear message telling the user to set a password
 * first via "Forgot password" on the login screen — after that, the
 * email provider is present and this check works. Google OAuth is
 * "kept for future use" in app/auth/callback/route.ts, so this path
 * may never be hit today; it is here so a future OAuth account is
 * never silently exempt from re-auth.
 */
async function reauthenticateWithCurrentPassword(currentPassword: string): Promise<string> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) throw new Error("Not authenticated");

  // Only block when the provider list is known and has no email
  // provider; if Supabase ever omits the list, fall through to the
  // sign-in attempt below instead of locking the user out.
  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  if (providers.length > 0 && !providers.includes("email")) {
    throw new Error("Your account signs in with Google and has no password yet. Use “Forgot password” on the login screen to set one first, then change it here.");
  }

  if (!currentPassword) throw new Error("Enter your current password.");
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (error) throw new Error("Current password is incorrect.");
  return user.email;
}

/**
 * Requests an email change. Supabase sends a confirmation link to the new
 * address; the email doesn't actually change until that link is clicked.
 * T8: the current password is required first (see above).
 *
 * Old-address notice is a dashboard setting, not code: by default
 * Supabase sends the confirmation link to BOTH the current and the new
 * address ("Secure email change", on by default — Supabase docs,
 * auth.update). The owner must verify in the dashboard that it has not
 * been turned off: Authentication → Providers → Email → "Secure email
 * change" ON. Separately, the "Email changed" security notification
 * (Authentication → Emails) is only sent if enabled at project level.
 */
export async function requestEmailChange(newEmail: string, currentPassword: string): Promise<void> {
  const cleaned = newEmail.trim();
  if (!cleaned || !cleaned.includes("@")) throw new Error("Enter a valid email address.");

  const currentEmail = await reauthenticateWithCurrentPassword(currentPassword);
  if (cleaned.toLowerCase() === currentEmail.toLowerCase()) {
    throw new Error("That is already your email address.");
  }

  const { error } = await supabase.auth.updateUser({ email: cleaned });
  if (error) throw error;
}

export async function updatePassword(newPassword: string, currentPassword: string): Promise<void> {
  if (newPassword.length < 8) throw new Error("Password must be at least 8 characters.");
  await reauthenticateWithCurrentPassword(currentPassword);
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

/**
 * Asks to delete the current user's account — the 90-DAY GRACE PERIOD
 * (owner decision 2026-12-04, migration 0027). This does NOT delete
 * anything yet: it calls the `request_account_deletion` RPC, which
 * closes the account immediately (sets `deletion_requested_at`) and
 * returns the date it will be permanently deleted (requested_at +
 * 90 days). The permanent step runs later, from the cron job, through
 * the `delete-account` Edge Function. The user can cancel inside the
 * 90 days by signing in again (see handleClosedAccountOnSignIn).
 *
 * The old path called the `delete_own_account` RPC directly, but the
 * 0014 version of that RPC deleted `storage.objects` rows from SQL —
 * which Supabase forbids, so the whole delete failed live on
 * 2026-12-04 (HTTP 403). Files are now deleted by the Edge Function
 * through the Storage API at the permanent step. Irreversible after
 * the 90 days. Returns the permanent-deletion date (ISO string).
 */
export async function deleteOwnAccount(): Promise<string> {
  const { data, error } = await supabase.rpc("request_account_deletion");
  if (error) throw error;
  if (typeof data !== "string" || !data) {
    throw new Error("Couldn't delete account. Please try again.");
  }
  return data;
}

/**
 * Cancels a pending deletion (restores the account). Only works
 * inside the 90 days — after that the request has expired and the
 * account is due for permanent deletion. Returns true when the
 * account was restored, false when there was nothing to cancel or
 * the window already expired.
 */
export async function cancelAccountDeletion(): Promise<boolean> {
  const { data, error } = await supabase.rpc("cancel_account_deletion");
  if (error) throw error;
  return data === true;
}

/**
 * Runs right after sign-in (useAuth.signIn). A user who closed their
 * account can come back inside the 90 days by signing in again — this
 * restores the account on the spot. After the 90 days the grace
 * period is over: the sign-in is refused, the session is signed out,
 * and the account stays closed for the cron job to erase.
 *
 * Fail-open: if the flag cannot be read (the migration has not run
 * yet, or the row is missing), the account is treated as active —
 * a missing column must never lock a user out.
 */
export async function handleClosedAccountOnSignIn(): Promise<"active" | "restored"> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return "active";

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("profiles") as any)
    .select("deletion_requested_at")
    .eq("id", user.id)
    .maybeSingle();
  if (error || !data) return "active";

  const requested = (data as { deletion_requested_at?: string | null }).deletion_requested_at;
  if (!requested) return "active";

  const expiresAt = new Date(requested).getTime() + 90 * 24 * 60 * 60 * 1000;
  if (Date.now() >= expiresAt) {
    // Grace period over — the account cannot come back. Sign out so
    // the closed session cannot be used, and say so plainly.
    await supabase.auth.signOut();
    throw new Error("Your account was closed and is being permanently deleted.");
  }

  const restored = await cancelAccountDeletion();
  return restored ? "restored" : "active";
}

/**
 * Gathers the user's own data (profile, sent messages, Spark connections,
 * Spark point history) into a single JSON export, triggering a browser
 * download. Scoped to data the user themselves generated/owns — not other
 * people's messages in shared chats, out of respect for their privacy too.
 */
export async function exportAccountData(): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [{ data: profile }, { data: privateData }, { data: messages }, { data: sparkRequests }, { data: sparkTransactions }] = await Promise.all([
    (supabase.from("profiles") as any).select("*").eq("id", user.id).maybeSingle(),
    // Owner-only table (migration 0012, T3): the export is the owner's
    // own data, so their birth date belongs in it — read it from
    // profile_private, where RLS restricts it to the owner. A missing
    // row (pre-0008 or OAuth account) exports as null, as before.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("profile_private") as any).select("date_of_birth").eq("user_id", user.id).maybeSingle(),
    (supabase.from("messages") as any).select("id, chat_id, content, content_type, created_at, edited_at, deleted_at").eq("sender_id", user.id),
    (supabase.from("spark_requests") as any).select("*").or(`sender_id.eq.${user.id},receiver_id.eq.${user.id}`),
    (supabase.from("spark_transactions") as any).select("*").eq("user_id", user.id),
  ]);

  const exportData = {
    exported_at: new Date().toISOString(),
    profile: profile
      ? { ...profile, date_of_birth: (privateData as { date_of_birth: string | null } | null)?.date_of_birth ?? null }
      : profile,
    messages_sent: messages ?? [],
    spark_requests: sparkRequests ?? [],
    spark_transactions: sparkTransactions ?? [],
  };

  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sparks-account-data-${new Date().toISOString().split("T")[0]}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
