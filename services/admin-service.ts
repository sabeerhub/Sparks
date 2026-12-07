/**
 * services/admin-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — admin role checks from the browser (Phase 1, migration
 * 0032). Every check goes through the SECURITY DEFINER helpers is_admin()
 * / admin_role(), which read admin_roles — the table has no client
 * policies, so a direct table read would return zero rows. The dashboard
 * and every admin RPC read admin_roles, never profiles.is_admin (0020
 * stays only as a bootstrap until a later migration drops it).
 *
 * These are read-only role checks. Granting and revoking roles is an
 * owner-only RPC (grant_admin_role / revoke_admin_role); no UI calls it
 * in Phase 1 — the grant surface arrives with the Users screen (Phase 2).
 */
import { createClient } from "@/lib/supabase";
import type { AdminRoleName } from "@/types";

const supabase = createClient();

/** True when the signed-in user holds an unrevoked admin_roles row. */
export async function isCurrentUserAdmin(): Promise<boolean> {
  // 2026-12-07 — pass user.id explicitly (see middleware note: the
  // RPC's auth.uid() default can be null on a fresh sign-in).
  // (supabase as any): arg-bearing RPCs use the repo's established cast.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return false;
  const { data, error } = await (supabase as any).rpc("is_admin", { p_user: user.id });
  if (error) {
    console.error("is_admin check failed", error);
    return false;
  }
  return data === true;
}

/** The signed-in user's admin role, or null when they hold none. */
export async function getCurrentUserAdminRole(): Promise<AdminRoleName | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await (supabase as any).rpc("admin_role", { p_user: user.id });
  if (error) {
    console.error("admin_role check failed", error);
    return null;
  }
  if (
    data === "owner" ||
    data === "security_admin" ||
    data === "moderator" ||
    data === "support"
  ) {
    return data;
  }
  return null;
}

/**
 * Re-authenticate the admin with their password, for sensitive admin
 * actions (plan §4.2: resolve with suspend/ban, decide an appeal
 * that reverses a ban/suspension). Same pattern as the T8 re-auth in
 * services/account-service.ts: signInWithPassword() with the user's
 * own email (from getUser(), never from client input) refreshes
 * auth_time in the JWT, and the RPC then checks it is within 10
 * minutes. A wrong password throws a generic error. This is an
 * additional control on top of MFA, never a substitute for it.
 */
export async function reauthenticateAdmin(currentPassword: string): Promise<void> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !user.email) throw new Error("Not authenticated");

  // Only block when the provider list is known and has no email
  // provider; if Supabase ever omits the list, fall through to the
  // sign-in attempt below instead of locking the admin out.
  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  if (providers.length > 0 && !providers.includes("email")) {
    throw new Error(
      "Your account signs in with Google and has no password yet. Use “Forgot password” on the login screen to set one first, then try again."
    );
  }

  if (!currentPassword) throw new Error("Enter your current password.");
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (error) throw new Error("Current password is incorrect.");
}
