/**
 * services/admin-settings-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — Platform Configuration + admin roles (Phase 5,
 * migration 0043). Every setting change goes through admin_set_setting,
 * which validates the value server-side, requires a fresh sign-in
 * (within 10 minutes), and writes an audit row with previous/new state.
 * Granting and revoking roles uses the EXISTING 0032 RPCs
 * (grant_admin_role / revoke_admin_role) — they are not recreated here.
 */
import { createClient } from "@/lib/supabase";

const supabase = createClient();

export interface AdminListEntry {
  user_id: string;
  role: string;
  granted_at: string;
}

/** Reads one platform setting. Owner only. */
export async function getSetting(key: string): Promise<unknown> {
  const { data, error } = await (supabase as any).rpc("admin_get_setting", {
    p_key: key,
  });
  if (error) throw error;
  return data ?? null;
}

/** Writes one platform setting (validated + audited server-side).
 * Callers step up first with reauthenticateAdminStepUp()
 * (services/admin-mfa-service.ts) — password + authenticator code.
 * A password-only re-auth used to live here; it was removed in the
 * G12 fix (migration 0065) because it drops the session to AAL1 and
 * the RPCs refuse AAL1 since 0058/F1. Do not bring a password-only
 * step-up back. */
export async function setSetting(key: string, value: unknown): Promise<unknown> {
  const { data, error } = await (supabase as any).rpc("admin_set_setting", {
    p_key: key,
    p_value: value,
  });
  if (error) throw error;
  return data ?? null;
}

/** Lists the current (unrevoked) admins. Owner only. */
export async function listAdmins(): Promise<AdminListEntry[]> {
  const { data, error } = await (supabase as any).rpc("admin_list_admins");
  if (error) throw error;
  return (data ?? []) as AdminListEntry[];
}

/**
 * Grants an admin role (0032 RPC). v1 refuses every role except
 * 'owner'. Returns the RPC result string ('granted', 'not_owner',
 * 'role_not_active', 'no_such_user').
 */
export async function grantAdminRole(userId: string, role: string): Promise<string> {
  const { data, error } = await (supabase as any).rpc("grant_admin_role", {
    p_user_id: userId,
    p_role: role,
  });
  if (error) throw error;
  return data as string;
}

/**
 * Revokes an admin role (0032 RPC). The owner cannot revoke their own
 * role — the RPC refuses it ('cannot_revoke_self'). Returns the RPC
 * result string ('revoked', 'not_owner', 'cannot_revoke_self',
 * 'not_an_admin').
 */
export async function revokeAdminRole(userId: string): Promise<string> {
  const { data, error } = await (supabase as any).rpc("revoke_admin_role", {
    p_user_id: userId,
  });
  if (error) throw error;
  return data as string;
}
