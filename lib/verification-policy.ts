/**
 * lib/verification-policy.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — verification policy (Phase 3, migration 0040).
 *
 * D3 — DECIDED AND APPROVED by the owner on 2026-12-07: the evidence
 * list and the review SLA below are FINAL, not provisional. They live
 * in this ONE file so Phase 5 can swap the source to platform_settings
 * ('verification_evidence_list' and 'verification_review_sla_days')
 * in a single edit: replace these constants with a settings read and
 * nothing else changes — the user request screen and the admin queue
 * both read from here.
 *
 * The policy in plain words: verification is a human decision on
 * evidence. It is never payment, follower count, account age, or a
 * profile photo alone. Private users are never forced to expose
 * their real identities publicly. Evidence is private and deleted
 * 30 days after the decision.
 */

/** The evidence a verification request must show (D3, approved). */
export const VERIFICATION_EVIDENCE_LIST: string[] = [
  "Government ID photo",
  "A public profile link (Instagram, LinkedIn or X) showing the same name",
  "An organizational document (for companies and organizations)",
];

/** Days within which a verification request is reviewed (D3, approved). */
export const VERIFICATION_REVIEW_SLA_DAYS = 7;

/**
 * The verification policy in plain words, shown on the request
 * screen and on the admin queue. Evidence is private: it is seen
 * only by the reviewer, never published, and deleted 30 days after
 * the decision.
 */
export const VERIFICATION_POLICY_TEXT =
  "Verification is decided by a person who reviews your evidence. It is never payment, follower count, account age, or a profile photo alone. Your evidence stays private — only the reviewer sees it — and it is deleted 30 days after the decision. You are never forced to show your real identity publicly.";

/** Days after a decision when the uploaded evidence is deleted. */
export const VERIFICATION_EVIDENCE_RETENTION_DAYS = 30;

/** Days a declined user must wait before a fresh request. */
export const VERIFICATION_REAPPLY_WAIT_DAYS = 30;

/** The private Storage bucket that holds verification evidence. */
export const VERIFICATION_EVIDENCE_BUCKET = "verification-evidence";

// ─── Phase 5 wiring (migration 0043) ────────────────────────────────────────
// The constants above stay as the FALLBACK. The live values are the
// platform_settings rows 'verification_evidence_list' and
// 'verification_review_sla_days' (seeded by 0043 with exactly these
// D3 values). The request screen reads them at runtime through the
// public-safe get_verification_policy() RPC, which returns ONLY those
// two keys — nothing else. When the RPC is unavailable (migration not
// applied yet, network error), the screen shows the constants above,
// so the values users see always match the seeded settings exactly.

import { createClient } from "@/lib/supabase";

export interface VerificationPolicy {
  evidenceList: string[];
  reviewSlaDays: number;
}

/** The D3 values, as a policy object. Used when the RPC is unavailable. */
export function getVerificationPolicyFallback(): VerificationPolicy {
  return {
    evidenceList: [...VERIFICATION_EVIDENCE_LIST],
    reviewSlaDays: VERIFICATION_REVIEW_SLA_DAYS,
  };
}

type VerificationPolicyRpcRow = {
  evidence_list?: unknown;
  review_sla_days?: unknown;
};

/**
 * Reads the live verification policy from the server (migration 0043
 * get_verification_policy()). Falls back to the hardcoded D3 values
 * when the RPC is unavailable or returns something unusable — the
 * screen never blocks on this read.
 */
export async function getVerificationPolicy(): Promise<VerificationPolicy> {
  const fallback = getVerificationPolicyFallback();
  try {
    const supabase = createClient();
    const { data, error } = await (supabase as any).rpc("get_verification_policy");
    if (error || !data) return fallback;
    const row = data as VerificationPolicyRpcRow;
    const list = Array.isArray(row.evidence_list)
      ? (row.evidence_list as unknown[]).filter(
          (item): item is string => typeof item === "string" && item.trim().length > 0
        )
      : [];
    const sla =
      typeof row.review_sla_days === "number" &&
      Number.isInteger(row.review_sla_days) &&
      row.review_sla_days >= 1 &&
      row.review_sla_days <= 30
        ? row.review_sla_days
        : VERIFICATION_REVIEW_SLA_DAYS;
    return {
      evidenceList: list.length > 0 ? list : fallback.evidenceList,
      reviewSlaDays: sla,
    };
  } catch {
    return fallback;
  }
}
