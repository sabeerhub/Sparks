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
 * Sensitive admin actions (plan §4.2: resolve with suspend/ban, decide
 * an appeal that reverses a ban/suspension) step up with
 * reauthenticateAdminStepUp() (services/admin-mfa-service.ts) —
 * password re-auth for the fresh 10-minute check, then an
 * authenticator code to get back to AAL2. A password-only re-auth
 * used to live here; it was removed in the G12 fix (migration 0065)
 * because it drops the session to AAL1 and the RPCs refuse AAL1
 * since 0058/F1. Do not bring a password-only step-up back.
 */
