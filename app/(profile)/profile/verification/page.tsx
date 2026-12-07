"use client";

/**
 * app/(profile)/profile/verification/page.tsx — Request verification (Phase 3).
 *
 * BUSINESS-ONLY (0044, owner decision 2026-12-07): only business
 * accounts may request verification, with government documents
 * proving the business is real (CAC certificate / RC number). The
 * "Request verification" row on the profile shows only for business
 * accounts, and request_verification refuses personal accounts
 * server-side — a personal user who types this URL directly sees a
 * plain message and cannot submit. Personal accounts get the tick
 * from the company directly (admin direct grant, migration 0044).
 *
 * The screen shows the BUSINESS evidence list and the 7-day review
 * SLA from lib/verification-policy.ts. The personal D3 list is the
 * company's internal reference for direct grants and is never shown
 * here.
 *
 * The business writes a note (RC number, public business profile
 * link) and uploads evidence files. Files go to the private
 * 'verification-evidence' bucket at {user_id}/{request_id}/{file} —
 * never to chat-media, never public. One open request per badge: a
 * second attempt shows the existing open request instead of a new
 * form. A declined business sees the reason, may send a fresh
 * request after 30 days, and is told they can appeal once the appeal
 * flow exists (appeals are Phase 4's work, migration 0041).
 */
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { BadgeCheck, ChevronLeft, Clock, FileCheck } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { createClient } from "@/lib/supabase";
import {
  VERIFICATION_EVIDENCE_RETENTION_DAYS,
  VERIFICATION_POLICY_TEXT,
  VERIFICATION_REAPPLY_WAIT_DAYS,
  getBusinessVerificationPolicy,
  getBusinessVerificationPolicyFallback,
  type VerificationPolicy,
} from "@/lib/verification-policy";
import {
  MAX_EVIDENCE_FILES,
  MAX_EVIDENCE_FILE_BYTES,
  fetchMyVerificationRequests,
  requestVerification,
  uploadVerificationEvidence,
} from "@/services/admin-verification-service";
import type { Profile, VerificationRequest } from "@/types";

const supabase = createClient();

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
}

export default function RequestVerificationPage() {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [requests, setRequests] = useState<VerificationRequest[]>([]);
  // Business requests only (0044): the screen shows the business
  // evidence list (CAC/RC documents) and the 7-day SLA. The
  // personal D3 list is the company's internal reference for direct
  // grants and is never shown here.
  const [policy, setPolicy] = useState<VerificationPolicy>(() =>
    getBusinessVerificationPolicyFallback()
  );
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push("/login"); return; }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase.from("profiles") as any)
        .select("id, username, full_name, is_verified, account_category")
        .eq("id", user.id)
        .maybeSingle();
      setProfile(data as Profile | null);
      try {
        setRequests(await fetchMyVerificationRequests());
      } catch {
        setRequests([]);
      }
      // Business policy (constants for now — no settings key yet).
      setPolicy(await getBusinessVerificationPolicy());
      setLoading(false);
    })();
  }, [router]);

  const openRequest = requests.find((r) => r.status === "pending" || r.status === "more_evidence");
  const latestDeclined = requests.find((r) => r.status === "declined");
  const reapplyDate =
    latestDeclined?.decided_at != null
      ? new Date(new Date(latestDeclined.decided_at).getTime() + VERIFICATION_REAPPLY_WAIT_DAYS * 24 * 60 * 60 * 1000)
      : null;
  const canReapply = reapplyDate == null || Date.now() >= reapplyDate.getTime();

  async function handleSubmit() {
    setError(null);
    setMessage(null);
    if (!note.trim()) {
      setError("Write a short note first — include your RC number and the link to your public business profile (Instagram, LinkedIn or X).");
      return;
    }
    setSubmitting(true);
    try {
      const requestId = await requestVerification(note);
      let uploadNote = "";
      if (files.length > 0) {
        const { uploaded, failed } = await uploadVerificationEvidence(requestId, files);
        if (failed.length > 0) {
          uploadNote = ` ${failed.length} file${failed.length > 1 ? "s" : ""} could not be uploaded (${failed.map((f) => f.name).join(", ")}). Your request was still sent — you can add the files by sending a fresh note to support.`;
        } else {
          uploadNote = ` ${uploaded.length} evidence file${uploaded.length > 1 ? "s" : ""} attached.`;
        }
      }
      setMessage(`Request sent. We review within ${policy.reviewSlaDays} days and will let you know here.${uploadNote}`);
      setNote("");
      setFiles([]);
      setRequests(await fetchMyVerificationRequests());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send your request. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="app-surface h-full w-full flex flex-col overflow-hidden relative">
      <StatusBar />
      <div className="flex items-center justify-between px-4 pt-3 relative z-10 flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="glass pressable w-11 h-11 rounded-full flex items-center justify-center"
          aria-label="Back"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <span className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
          Request verification
        </span>
        <span className="w-11 h-11 flex-shrink-0" aria-hidden />
      </div>

      <div className="flex-1 overflow-y-auto relative z-10">
        <div className="w-full max-w-[640px] mx-auto px-4 pb-24 pt-4">
          {loading || !profile ? (
            <p className="text-body py-12 text-center" style={{ color: "var(--color-gray-1)" }}>Loading…</p>
          ) : (
            <>
              {/* The policy — the business evidence list and SLA, in plain words. */}
              <div className="glass-card rounded-[24px] p-5">
                <div className="flex items-center gap-2">
                  <BadgeCheck size={20} color="var(--color-blue)" strokeWidth={1.8} />
                  <h1 className="text-title font-bold" style={{ color: "var(--color-black)" }}>Blue Verified for business</h1>
                </div>
                <p className="text-body mt-2 leading-relaxed" style={{ color: "var(--color-black)" }}>
                  {VERIFICATION_POLICY_TEXT}
                </p>
                <p className="text-body mt-3 font-medium" style={{ color: "var(--color-black)" }}>
                  What we need from you:
                </p>
                <ul className="mt-2 space-y-1.5">
                  {policy.evidenceList.map((item) => (
                    <li key={item} className="flex items-start gap-2 text-body" style={{ color: "var(--color-black)" }}>
                      <FileCheck size={17} color="var(--color-blue)" strokeWidth={1.8} className="flex-shrink-0 mt-0.5" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-caption mt-3 flex items-start gap-1.5" style={{ color: "#6E6E73" }}>
                  <Clock size={14} strokeWidth={1.8} className="flex-shrink-0 mt-0.5" />
                  <span>
                    We review within {policy.reviewSlaDays} days. Your evidence stays private and is deleted {VERIFICATION_EVIDENCE_RETENTION_DAYS} days after the decision.
                  </span>
                </p>
              </div>

              {/* Personal accounts cannot request: the company grants
                  them the tick directly. The server refuses them too,
                  so this message is only the friendly face of it.
                  Verified users see their status first, whatever
                  their account type. */}
              {profile.is_verified ? (
                <div className="glass-card rounded-[24px] p-5 mt-4">
                  <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>You are already verified.</p>
                  <p className="text-body mt-1" style={{ color: "#6E6E73" }}>
                    Your profile already shows the Blue Verified badge. There is nothing more to request.
                  </p>
                </div>
              ) : profile.account_category !== "business" ? (
                <div className="glass-card rounded-[24px] p-5 mt-4">
                  <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>Verification requests are for business accounts.</p>
                  <p className="text-body mt-1" style={{ color: "#6E6E73" }}>
                    Your account is a personal account, so you cannot send a request here. Sparks gives the Blue Verified badge to people directly — there is nothing you need to do.
                  </p>
                </div>
              ) : openRequest ? (
                <div className="glass-card rounded-[24px] p-5 mt-4">
                  <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                    {openRequest.status === "more_evidence" ? "We need more evidence" : "Request under review"}
                  </p>
                  <p className="text-body mt-1" style={{ color: "#6E6E73" }}>
                    Sent {formatDate(openRequest.created_at)} — one open request at a time.
                    {openRequest.status === "more_evidence" && openRequest.decision_reason
                      ? ` What is missing: ${openRequest.decision_reason}`
                      : " We review within 7 days and will let you know here."}
                  </p>
                  {openRequest.evidence_note && (
                    <p className="text-body mt-2" style={{ color: "var(--color-black)" }}>
                      Your note: {openRequest.evidence_note}
                    </p>
                  )}
                </div>
              ) : (
                <>
                  {latestDeclined && (
                    <div className="glass-card rounded-[24px] p-5 mt-4">
                      <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>Your last request was declined</p>
                      <p className="text-body mt-1" style={{ color: "#6E6E73" }}>
                        {formatDate(latestDeclined.decided_at)}
                        {latestDeclined.decision_reason ? ` — ${latestDeclined.decision_reason}` : ""}
                      </p>
                      <p className="text-body mt-2" style={{ color: "var(--color-black)" }}>
                        {canReapply
                          ? "You can send a fresh request below. If you disagree with the decision, you will be able to appeal once the appeal flow is available."
                          : `You can send a fresh request after ${reapplyDate ? formatDate(reapplyDate.toISOString()) : "30 days"}. If you disagree with the decision, you will be able to appeal once the appeal flow is available.`}
                      </p>
                    </div>
                  )}

                  {(!latestDeclined || canReapply) && (
                    <div className="glass-card rounded-[24px] p-5 mt-4 space-y-4">
                      <div>
                        <label htmlFor="verification-note" className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                          Your note
                        </label>
                        <textarea
                          id="verification-note"
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          rows={4}
                          placeholder="Write your RC number and paste the link to your public business profile (Instagram, LinkedIn or X). Say briefly what your business does."
                          className="w-full mt-2 px-4 py-3 rounded-2xl text-body outline-none"
                          style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
                        />
                      </div>
                      <div>
                        <label htmlFor="verification-files" className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                          Evidence files (up to {MAX_EVIDENCE_FILES}, 10 MB each)
                        </label>
                        <input
                          id="verification-files"
                          type="file"
                          multiple
                          accept="image/*,.pdf"
                          onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, MAX_EVIDENCE_FILES))}
                          className="w-full mt-2 text-body"
                          style={{ color: "var(--color-black)" }}
                        />
                        {files.length > 0 && (
                          <ul className="mt-2 space-y-1">
                            {files.map((f) => (
                              <li key={f.name} className="text-caption" style={{ color: "#6E6E73" }}>
                                {f.name} — {(f.size / 1024).toFixed(0)} KB
                                {f.size > MAX_EVIDENCE_FILE_BYTES ? " (too large — over 10 MB, will be skipped)" : ""}
                              </li>
                            ))}
                          </ul>
                        )}
                        <p className="text-caption mt-2" style={{ color: "#6E6E73" }}>
                          CAC certificate or RC number document, or the government ID of the business owner (PDF or photo). Only the reviewer sees these files.
                        </p>
                      </div>
                      {error && (
                        <p className="text-body" style={{ color: "#FF3B30" }}>{error}</p>
                      )}
                      {message && (
                        <p className="text-body" style={{ color: "#34C759" }}>{message}</p>
                      )}
                      <button
                        onClick={handleSubmit}
                        disabled={submitting}
                        className="pressable w-full py-3.5 rounded-full text-body font-semibold text-white disabled:opacity-50"
                        style={{ background: "#007AFF" }}
                      >
                        {submitting ? "Sending…" : "Send verification request"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      <div className="md:hidden relative z-10">
        <BottomNav />
      </div>
    </div>
  );
}
