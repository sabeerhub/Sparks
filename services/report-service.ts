/**
 * services/report-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — user-facing reports & appeals (Phase 4, migrations
 * 0041–0042). Everything here runs as the signed-in user, never as an
 * admin: submit_report() files the report (the database enforces the
 * duplicate rule and the priority), and the appeal RPCs file one
 * appeal per decision. No client code in this file can punish anyone
 * — punishment is an admin RPC, called only from the admin pages.
 *
 * Duplicate note: submit_report() returns the existing open case id
 * when the same reporter+target+category was already reported within
 * 7 days, but it does not say whether the id is new or existing.
 * The service pre-checks the reporter's own rows (RLS lets a user
 * read their own reports) so the UI can say "This report is already
 * open" — the RPC stays the authority (a race still resolves to the
 * existing case server-side; the message just degrades to the normal
 * thank-you in that instant).
 */
import { createClient } from "@/lib/supabase";
import type { ReportCategory } from "@/types";

const supabase = createClient();

export const REPORT_CATEGORIES: Array<{ value: ReportCategory; label: string }> = [
  { value: "spam", label: "Spam" },
  { value: "harassment", label: "Harassment" },
  { value: "impersonation", label: "Impersonation" },
  { value: "threat", label: "Threat" },
  { value: "scam", label: "Scam" },
  { value: "other", label: "Something else" },
];

export interface SubmitReportInput {
  targetUserId: string;
  /** The message being reported, when reporting from a chat. */
  targetMessageId?: string | null;
  category: ReportCategory;
  reason: string;
  /** Copy this message's text into the report as evidence. */
  attachMessage?: boolean;
}

export interface SubmitReportResult {
  reportId: string;
  /** True when an open case for this reporter+target+category already existed. */
  duplicate: boolean;
}

function rpcMessage(error: unknown): string {
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return "Something went wrong. Try again in a moment.";
}

/**
 * File a report. When reporting a message with attachMessage, only
 * THAT message's text is copied into the report as evidence — the
 * admin never sees the surrounding chat.
 */
export async function submitReport(input: SubmitReportInput): Promise<SubmitReportResult> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in");

  const reason = input.reason.trim();
  if (!reason) throw new Error("Please say what happened");

  // Pre-check for the duplicate message (see the file header). The
  // reporter's own rows are readable through RLS; this read only
  // decides the wording, never whether a report is filed.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: existing } = await (supabase.from("reports") as any)
    .select("id")
    .eq("reporter_id", user.id)
    .eq("target_user_id", input.targetUserId)
    .eq("category", input.category)
    .in("status", ["open", "investigating"])
    .gt("created_at", new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existing && typeof (existing as { id: string }).id === "string") {
    return { reportId: (existing as { id: string }).id, duplicate: true };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("submit_report", {
    p_target_user_id: input.targetUserId,
    p_target_message_id: input.targetMessageId ?? null,
    p_category: input.category,
    p_reason: reason,
    p_attach_message: input.attachMessage ?? false,
  });
  if (error) throw new Error(rpcMessage(error));
  if (typeof data !== "string" || !data) {
    throw new Error("The report was not filed. Try again in a moment.");
  }
  return { reportId: data, duplicate: false };
}

/** Appeal a report decision made against the caller (one appeal per decision). */
export async function appealReportDecision(reportId: string, reason: string): Promise<string> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error("Please say why you are appealing");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("appeal_report_decision", {
    p_report_id: reportId,
    p_reason: trimmed,
  });
  if (error) throw new Error(rpcMessage(error));
  if (typeof data !== "string" || !data) {
    throw new Error("The appeal was not sent. Try again in a moment.");
  }
  return data;
}

/** Appeal a declined verification request (one appeal per decision). */
export async function appealVerification(requestId: string, reason: string): Promise<string> {
  const trimmed = reason.trim();
  if (!trimmed) throw new Error("Please say why you are appealing");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("appeal_verification", {
    p_request_id: requestId,
    p_reason: trimmed,
  });
  if (error) throw new Error(rpcMessage(error));
  if (typeof data !== "string" || !data) {
    throw new Error("The appeal was not sent. Try again in a moment.");
  }
  return data;
}
