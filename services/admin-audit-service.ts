/**
 * services/admin-audit-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — Audit Log + legal holds (Phase 5, migration 0043).
 * Every call goes through a SECURITY DEFINER RPC that re-checks the
 * admin role server-side; the audit log has no edit/delete path
 * anywhere, in the RPCs or in this service.
 */
import { createClient } from "@/lib/supabase";

const supabase = createClient();

export interface AdminActionRow {
  id: string;
  admin_id: string;
  action: string;
  target_user_id: string | null;
  target_resource: string | null;
  reason: string | null;
  previous_state: unknown;
  new_state: unknown;
  created_at: string;
}

export interface AuditLogFilters {
  adminId?: string;
  action?: string;
  targetUserId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit?: number;
}

export interface LegalHoldRow {
  id: string;
  table_name: string;
  row_id: string;
  reason: string;
  set_by: string;
  set_at: string;
}

/** Paged, filtered read of the append-only audit log. Read-only. */
export async function listAuditLog(
  filters: AuditLogFilters = {}
): Promise<AdminActionRow[]> {
  const { data, error } = await (supabase as any).rpc("admin_list_audit_log", {
    p_admin_id: filters.adminId || null,
    p_action: filters.action || null,
    p_target_user_id: filters.targetUserId || null,
    p_from: filters.from || null,
    p_to: filters.to || null,
    p_cursor: filters.cursor || null,
    p_limit: filters.limit ?? 20,
  });
  if (error) throw error;
  return (data ?? []) as AdminActionRow[];
}

/** Lists the active (unreleased) legal holds. */
export async function listLegalHolds(): Promise<LegalHoldRow[]> {
  const { data, error } = await (supabase as any).rpc("admin_list_legal_holds");
  if (error) throw error;
  return (data ?? []) as LegalHoldRow[];
}

/** Sets a legal hold on one row. Pauses its retention clock. */
export async function setLegalHold(
  tableName: string,
  rowId: string,
  reason: string
): Promise<string> {
  const { data, error } = await (supabase as any).rpc("admin_set_legal_hold", {
    p_table_name: tableName,
    p_row_id: rowId,
    p_reason: reason,
  });
  if (error) throw error;
  return data as string;
}

/** Releases a legal hold. The original retention clock resumes. */
export async function releaseLegalHold(holdId: string): Promise<boolean> {
  const { data, error } = await (supabase as any).rpc("admin_release_legal_hold", {
    p_hold_id: holdId,
  });
  if (error) throw error;
  return data === true;
}
