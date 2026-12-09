/**
 * services/admin-verification-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — verification & badges, client wrappers (Phase 3,
 * migration 0040; plan §2.3, §6.2, §7.4).
 *
 * Two sides in one file, kept apart:
 *   • The USER side: requestVerification() + uploadVerificationEvidence()
 *     — the profile request screen. The user writes a note, the RPC
 *     creates the request, then each file is uploaded through POST
 *     /api/evidence/upload (F18, migration 0063): the server route
 *     sniffs the real file type (images + PDF only), enforces the
 *     10 MB cap, stores it in the private 'verification-evidence'
 *     bucket at {user_id}/{request_id}/{file} with the service-role
 *     key, and registers it through add_verification_evidence().
 *     The client never uploads to the bucket directly any more —
 *     the bucket's client INSERT/UPDATE policies are dropped in
 *     0063, so a direct upload from a user session is refused.
 *   • The ADMIN side: listVerificationRequests(), decideVerification(),
 *     revokeBadge(), getVerificationEvidenceUrl() — the queue page.
 *     Evidence is opened only through a short-expiry signed URL
 *     (5 minutes); there is no public URL for evidence, ever.
 *
 * Sensitive-action re-auth: decide and revoke require a fresh sign-in
 * within 10 minutes, enforced server-side in the RPC. The UI signs
 * in again with the admin's own password first (the
 * services/account-service.ts pattern: signInWithPassword with the
 * email from getUser(), never from client input) so the fresh
 * sign-in refreshes the JWT's auth_time the RPC checks. This is a
 * step-up password check, NOT a substitute for MFA (plan §0.5.14).
 *
 * Reports against a requester come from admin_get_user_reports —
 * Phase 4's RPC (migration 0041, not built yet). Until it lands,
 * getUserReportsForVerification() returns null and the queue says
 * so plainly instead of failing the page.
 *
 * Premium Diamond has no path here: no request, no decide, no
 * revoke — it is never granted manually (approved decision 7).
 */

import { createClient } from "@/lib/supabase";
import { VERIFICATION_EVIDENCE_BUCKET } from "@/lib/verification-policy";
import type {
  AdminVerificationQueueItem,
  UserReportSummary,
  VerificationDecision,
  VerificationRequest,
} from "@/types";

const supabase = createClient();

/** Evidence links live 5 minutes — long enough to open, short enough to share safely. */
const EVIDENCE_URL_EXPIRY_SECONDS = 300;

/** Max evidence files per request, and the per-file size cap (10 MB). */
export const MAX_EVIDENCE_FILES = 5;
export const MAX_EVIDENCE_FILE_BYTES = 10 * 1024 * 1024;

/** The RPC's refusal codes, in plain words for the screen. */
function verificationErrorMessage(code: string): string {
  switch (code) {
    case "premium_diamond_not_requestable":
      return "Premium Diamond is never granted by request — it only comes with a real subscription, which does not exist yet.";
    case "personal_accounts_cannot_request":
      return "Verification requests are for business accounts. Personal accounts get the Blue Verified badge directly from Sparks — there is nothing you need to do.";
    case "unknown_badge":
      return "That badge does not exist.";
    case "badge_already_held":
      return "You already hold this badge.";
    case "pending_request_exists":
      return "You already have an open request for this badge. Wait for the review before sending another.";
    case "declined_recently_wait_30_days":
      return `Your last request was declined less than 30 days ago. You can send a fresh request after 30 days.`;
    case "not_your_request":
      return "That request is not yours.";
    case "request_not_open":
      return "That request is already decided — send a fresh request instead.";
    case "request_not_found":
      return "That request could not be found.";
    case "bad_storage_path":
      return "That file could not be attached to your request. Try uploading it again.";
    case "not_admin":
      return "Only the owner can do that.";
    case "rate_limited":
      return "Too many admin actions — wait a little and try again.";
    case "reauth_required":
      return "Sign in again with your password first, then try again.";
    case "invalid_decision":
      return "That decision is not valid.";
    case "reason_required":
      return "A reason is required — the user must be told why.";
    case "not_pending":
      return "That request is already decided.";
    case "not_found":
      return "That request could not be found.";
    case "invalid_badge":
      return "That badge cannot be decided here.";
    case "premium_diamond_never_granted":
      return "Premium Diamond is never granted, so there is nothing to revoke.";
    case "badge_not_held":
      return "That user does not hold this badge.";
    case "no_such_user":
      return "That user could not be found.";
    default:
      return "Something went wrong. Please try again.";
  }
}

/** Turns an RPC refusal (Postgres exception or returned code) into a plain-words error. */
function throwPlain(error: { message?: string } | null, fallbackCode?: string | null): never {
  const code = (error?.message ?? fallbackCode ?? "").trim();
  const mapped = verificationErrorMessage(code);
  // A code with no plain-words mapping is shown as-is — an unknown
  // server message is more useful than a generic one.
  throw new Error(mapped === "Something went wrong. Please try again." && code ? code : mapped);
}

// ─── User side ───────────────────────────────────────────────────────────────

/**
 * The signed-in user's own verification requests, newest first.
 * Reads the table directly — RLS allows only their own rows.
 */
export async function fetchMyVerificationRequests(): Promise<VerificationRequest[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("verification_requests") as any)
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data ?? []) as VerificationRequest[];
}

/**
 * Asks for the Blue Verified badge. The note is where the user puts
 * the public profile link and anything that makes them notable.
 * Returns the request id. Refuses a second open request, a request
 * within 30 days of a decline, and any request for Premium Diamond.
 */
export async function requestVerification(note: string): Promise<string> {
  const { data, error } = await (supabase as any).rpc("request_verification", {
    p_badge_id: "blue_verified",
    p_note: note.trim() || null,
  });
  if (error) throwPlain(error);
  if (typeof data !== "string" || !data) {
    throw new Error("Could not send your request. Please try again.");
  }
  return data;
}

/**
 * Uploads evidence files for an open request. Each file goes through
 * POST /api/evidence/upload (F18, migration 0063) — the server route
 * sniffs the real file type from the magic bytes (images + PDF only),
 * enforces the 10 MB cap, checks the request is the caller's own open
 * one, stores the file with the service-role key, and registers it.
 * The client NEVER uploads to the bucket directly any more: the
 * bucket's client INSERT/UPDATE policies are dropped in 0063, so a
 * direct upload from a user session is refused. A file that fails is
 * reported per file and never fails the files that already went
 * through. Returns the storage paths that were registered.
 */
export async function uploadVerificationEvidence(
  requestId: string,
  files: File[],
): Promise<{ uploaded: string[]; failed: { name: string; error: string }[] }> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const uploaded: string[] = [];
  const failed: { name: string; error: string }[] = [];

  for (const file of files.slice(0, MAX_EVIDENCE_FILES)) {
    if (file.size > MAX_EVIDENCE_FILE_BYTES) {
      failed.push({ name: file.name, error: "That file is over 10 MB." });
      continue;
    }
    const form = new FormData();
    form.append("requestId", requestId);
    form.append("file", file);
    let body: { path?: string; error?: string } | null = null;
    try {
      const res = await fetch("/api/evidence/upload", { method: "POST", body: form });
      body = (await res.json().catch(() => null)) as { path?: string; error?: string } | null;
      if (!res.ok || !body?.path) {
        failed.push({ name: file.name, error: body?.error ?? "Couldn't store the file. Please try again." });
        continue;
      }
    } catch {
      failed.push({ name: file.name, error: "Couldn't store the file. Please try again." });
      continue;
    }
    uploaded.push(body.path);
  }
  return { uploaded, failed };
}

// ─── Admin side ──────────────────────────────────────────────────────────────

/** The admin queue, paged (limit clamped to 1–50 server-side). */
export async function listVerificationRequests(
  status: string | null,
  cursor: string | null,
  limit = 20,
): Promise<AdminVerificationQueueItem[]> {
  const { data, error } = await (supabase as any).rpc("admin_list_verification_requests", {
    p_status: status,
    p_cursor: cursor,
    p_limit: limit,
  });
  if (error) throwPlain(error);
  return (data ?? []) as AdminVerificationQueueItem[];
}

/**
 * Re-authenticates the admin with their own password (account-service
 * pattern) so the JWT's auth_time is fresh for the RPC's 10-minute
 * check. A Google-only account has no password: it is refused with a
 * plain message instead of silently skipping the check.
 */
async function reauthenticateAdmin(currentPassword: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) throw new Error("Not authenticated");
  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  if (providers.length > 0 && !providers.includes("email")) {
    throw new Error("Your account signs in with Google and has no password yet. Use “Forgot password” on the login screen to set one first, then decide here.");
  }
  if (!currentPassword) throw new Error("Enter your current password.");
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (error) throw new Error("Current password is incorrect.");
}

/**
 * Approve / decline / ask for more evidence. Re-authenticates with
 * the password first, then calls the RPC. Returns the decision the
 * server recorded ('approved' | 'declined' | 'more_evidence').
 */
export async function decideVerification(
  requestId: string,
  decision: VerificationDecision,
  reason: string,
  currentPassword: string,
): Promise<VerificationDecision> {
  await reauthenticateAdmin(currentPassword);
  const { data, error } = await (supabase as any).rpc("admin_decide_verification", {
    p_request_id: requestId,
    p_decision: decision,
    p_reason: reason.trim() || null,
  });
  if (error) throwPlain(error);
  if (data === "reauth_required") {
    throw new Error("Your sign-in is older than 10 minutes. Sign in again and try once more.");
  }
  if (data !== "approved" && data !== "declined" && data !== "more_evidence") {
    throwPlain(null, typeof data === "string" ? data : null);
  }
  return data as VerificationDecision;
}

/**
 * Revokes a badge from a user. Re-authenticates with the password
 * first, then calls the RPC. Refuses Premium Diamond: it is never
 * granted, so there is nothing to revoke.
 */
export async function revokeBadge(
  userId: string,
  badgeId: string,
  reason: string,
  currentPassword: string,
): Promise<void> {
  await reauthenticateAdmin(currentPassword);
  const { data, error } = await (supabase as any).rpc("admin_revoke_badge", {
    p_user_id: userId,
    p_badge_id: badgeId,
    p_reason: reason.trim(),
  });
  if (error) throwPlain(error);
  if (data === "reauth_required") {
    throw new Error("Your sign-in is older than 10 minutes. Sign in again and try once more.");
  }
  if (data !== "revoked") {
    throwPlain(null, typeof data === "string" ? data : null);
  }
}

/**
 * A short-expiry signed URL for one evidence file (admin only — the
 * bucket has no public read). The link lives 5 minutes.
 */
export async function getVerificationEvidenceUrl(storagePath: string): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from(VERIFICATION_EVIDENCE_BUCKET)
    .createSignedUrl(storagePath, EVIDENCE_URL_EXPIRY_SECONDS);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

/**
 * Reports filed against a user, for the queue's context column.
 * Phase 4's RPC (migration 0041) — not built yet. Until it lands
 * this returns null and the queue says reports are unavailable,
 * instead of failing the whole page. Never throws.
 */
export async function getUserReportsForVerification(
  userId: string,
): Promise<UserReportSummary[] | null> {
  try {
    const { data, error } = await (supabase as any).rpc("admin_get_user_reports", {
      p_user_id: userId,
    });
    if (error || !Array.isArray(data)) return null;
    return data as UserReportSummary[];
  } catch {
    return null;
  }
}
