/**
 * services/admin-safety-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — typed wrappers for the Safety + Reports admin RPCs
 * (Phase 4, migrations 0041–0042). Every call here runs as the admin
 * and is re-checked server-side by the RPC itself (is_admin +
 * rate limit, fail closed); these wrappers add no authorization of
 * their own. Sensitive calls (resolve with suspend/ban, decide an
 * appeal that reverses a ban/suspension) need a step-up first —
 * call reauthenticateAdminStepUp() (services/admin-mfa-service.ts)
 * with the admin's password AND authenticator code before the RPC,
 * or the RPC refuses (G12: password-only re-auth drops the session
 * to AAL1 and the RPCs refuse AAL1 since 0058/F1).
 *
 * What the admin never gets through these wrappers: chat history
 * (getReport returns the submitted evidence copy only), message
 * content beyond that copy, passwords, tokens, or another user's
 * private data.
 */
import { createClient } from "@/lib/supabase";
import type {
  AdminAppealRow,
  AdminReportDetail,
  AdminReportRow,
  AdminSecurityEventRow,
  AdminUserReports,
  AppealStatus,
  ReportPriority,
  ReportResolution,
  ReportStatus,
  SafetyCounts,
  SecurityEventSeverity,
  SecurityEventStatus,
  SecurityEventType,
  UserReportSummary,
} from "@/types";

const supabase = createClient();

function rpcMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return "Something went wrong. Try again in a moment.";
}

async function callRpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw new Error(rpcMessage(error));
  return data as T;
}

// ─── Safety ───────────────────────────────────────────────────────────────

export interface ListSecurityEventsFilters {
  type?: SecurityEventType | null;
  severity?: SecurityEventSeverity | null;
  status?: SecurityEventStatus | null;
  userId?: string | null;
  from?: string | null;
  to?: string | null;
}

/** Paged safety events, critical first then newest first. */
export async function listSecurityEvents(
  filters: ListSecurityEventsFilters,
  cursor?: string | null,
  limit = 50
): Promise<AdminSecurityEventRow[]> {
  const rows = await callRpc<AdminSecurityEventRow[]>("admin_list_security_events", {
    p_type: filters.type ?? null,
    p_severity: filters.severity ?? null,
    p_status: filters.status ?? null,
    p_user_id: filters.userId ?? null,
    p_from: filters.from ?? null,
    p_to: filters.to ?? null,
    p_cursor: cursor ?? null,
    p_limit: limit,
  });
  return rows ?? [];
}

/** Triage one event: investigating | resolved | false_positive, with what was done. */
export async function setEventStatus(
  eventId: string,
  status: "investigating" | "resolved" | "false_positive",
  actionTaken?: string
): Promise<string> {
  return callRpc<string>("admin_set_event_status", {
    p_event_id: eventId,
    p_status: status,
    p_action_taken: actionTaken?.trim() ? actionTaken.trim() : null,
  });
}

/** Dashboard counts: events today, open criticals, top types, counts by type/day. */
export async function securityCounts(days = 30): Promise<SafetyCounts> {
  return callRpc<SafetyCounts>("admin_security_counts", { p_days: days });
}

// ─── Reports ──────────────────────────────────────────────────────────────

export interface ListReportsFilters {
  status?: ReportStatus | null;
  priority?: ReportPriority | null;
}

/** The moderation queue: priority first, then oldest first. Usernames only — never evidence. */
export async function listReports(
  filters: ListReportsFilters,
  cursor?: string | null,
  limit = 25
): Promise<AdminReportRow[]> {
  const rows = await callRpc<AdminReportRow[]>("admin_list_reports", {
    p_status: filters.status ?? null,
    p_priority: filters.priority ?? null,
    p_cursor: cursor ?? null,
    p_limit: limit,
  });
  return rows ?? [];
}

/** One case: report + submitted evidence copy ONLY + target history + internal notes. */
export async function getReport(reportId: string): Promise<AdminReportDetail> {
  return callRpc<AdminReportDetail>("admin_get_report", { p_report_id: reportId });
}

/**
 * Resolve a report: dismissed | warned | suspended | banned, with a
 * required reason. Suspend/ban need a step-up first — call
 * reauthenticateAdminStepUp() before this, or the RPC refuses.
 */
export async function resolveReport(
  reportId: string,
  resolution: ReportResolution,
  reason: string
): Promise<string> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error("A reason is required");
  return callRpc<string>("admin_resolve_report", {
    p_report_id: reportId,
    p_resolution: resolution,
    p_reason: trimmed,
  });
}

/** Append an internal case note (append-only; notes are never edited or deleted). */
export async function addCaseNote(reportId: string, note: string): Promise<string> {
  const trimmed = note.trim();
  if (!trimmed) throw new Error("Write the note first");
  return callRpc<string>("admin_add_case_note", {
    p_report_id: reportId,
    p_note: trimmed,
  });
}

// ─── Appeals ──────────────────────────────────────────────────────────────

export interface ListAppealsFilters {
  status?: AppealStatus | null;
}

/** The appeals queue, newest first, each appeal with its linked case summarised. */
export async function listAppeals(
  filters: ListAppealsFilters,
  cursor?: string | null,
  limit = 25
): Promise<AdminAppealRow[]> {
  const rows = await callRpc<AdminAppealRow[]>("admin_list_appeals", {
    p_status: filters.status ?? null,
    p_cursor: cursor ?? null,
    p_limit: limit,
  });
  return rows ?? [];
}

/**
 * Decide an appeal: upheld (action stands) or rejected (action
 * reversed). Reversing a ban/suspension needs a step-up first —
 * call reauthenticateAdminStepUp() before this, or the RPC refuses.
 */
export async function decideAppeal(
  appealId: string,
  decision: "upheld" | "rejected",
  reason: string
): Promise<string> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error("A reason is required");
  return callRpc<string>("admin_decide_appeal", {
    p_appeal_id: appealId,
    p_decision: decision,
    p_reason: trimmed,
  });
}

// ─── User report history (for the user detail page) ────────────────────────

/** A user's report history. The upheld count is counted from the rows (resolution warned/suspended/banned). */
export async function getUserReports(userId: string): Promise<AdminUserReports> {
  const rows = await callRpc<UserReportSummary[]>("admin_get_user_reports", {
    p_user_id: userId,
  });
  const list = rows ?? [];
  return {
    user_id: userId,
    upheld_reports_count: list.filter(
      (r) => r.resolution === "warned" || r.resolution === "suspended" || r.resolution === "banned"
    ).length,
    reports: list,
  };
}
