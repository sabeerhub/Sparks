/**
 * app/tgqqwxsuw6ymonp9/verification/page.tsx — Verification queue (Phase 3).
 *
 * The owner reviews Blue Verified requests: requester public info,
 * evidence (opened only through a short-expiry signed URL — there is
 * no public URL for evidence), join date, prior decisions, and
 * reports against the requester. Actions: Approve / Decline (reason
 * required) / Request more evidence / Revoke badge — each behind a
 * confirmation step with the admin's password AND authenticator code
 * (the RPC also enforces a fresh sign-in within 10 minutes at AAL2
 * server-side — a password alone is not enough since 0058/F1, G12),
 * and each writes an audit row server-side.
 *
 * Join date is shown for context ONLY — account age is never proof
 * (approved decision 4). The evidence list and the 7-day SLA shown
 * here are read from platform_settings at runtime (Phase 5,
 * get_verification_policy()); the D3 constants in
 * lib/verification-policy.ts are the fallback when the RPC is
 * unavailable.
 *
 * NOTE (Phase 2, parallel work): the shared components StatCard /
 * AdminTable / ConfirmDialog / ChartBars / FilterBar do not exist in
 * the repo yet, so this page uses plain table/button markup and a
 * small inline confirmation box. When ConfirmDialog lands, the
 * inline box should be swapped for it — the action flow (confirm,
 * then password + authenticator code, then RPC) stays the same. Reports against a
 * requester come from Phase 4's admin_get_user_reports (migration
 * 0041, not built yet); until it lands the page says so plainly.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import {
  VERIFICATION_POLICY_TEXT,
  getBusinessVerificationPolicy,
  getBusinessVerificationPolicyFallback,
  type VerificationPolicy,
} from "@/lib/verification-policy";
import {
  decideVerification,
  getUserReportsForVerification,
  getVerificationEvidenceUrl,
  listVerificationRequests,
  revokeBadge,
} from "@/services/admin-verification-service";
import type {
  AdminVerificationQueueItem,
  UserReportSummary,
  VerificationDecision,
} from "@/types";

type StatusFilter = "" | "pending" | "more_evidence" | "approved" | "declined";

type ConfirmAction = VerificationDecision | "revoke";

const FILTERS: { value: StatusFilter; label: string }[] = [
  { value: "", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "more_evidence", label: "More evidence" },
  { value: "approved", label: "Approved" },
  { value: "declined", label: "Declined" },
];

function badgeLabel(badgeId: string): string {
  if (badgeId === "blue_verified") return "Blue Verified";
  if (badgeId === "official_spark") return "Official Spark";
  if (badgeId === "premium_diamond") return "Premium Diamond";
  return badgeId;
}

/** One status colour everywhere in Control: green ok, amber waiting, red no, blue info. */
const STATUS_COLORS: Record<string, string> = {
  pending: "#FF9500",
  more_evidence: "#007AFF",
  approved: "#34C759",
  declined: "#FF3B30",
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

export default function ControlVerificationPage() {
  const [filter, setFilter] = useState<StatusFilter>("");
  const [items, setItems] = useState<AdminVerificationQueueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reportsByUser, setReportsByUser] = useState<Record<string, UserReportSummary[] | null>>({});
  const [reportsLoading, setReportsLoading] = useState<string | null>(null);
  const [evidenceBusy, setEvidenceBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{
    item: AdminVerificationQueueItem;
    action: ConfirmAction;
    reason: string;
    password: string;
    totpCode: string;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  // Phase 5: the evidence list + SLA are read from the server at
  // runtime (platform_settings via get_verification_policy()); the
  // D3 constants are the initial state and the fallback when the RPC
  // is unavailable, so the queue never shows nothing.
  // 0044: requests are business-only, so the queue shows the
  // BUSINESS evidence list (CAC/RC documents), not the personal D3
  // list. The personal list is the company's internal reference for
  // direct grants.
  const [policy, setPolicy] = useState<VerificationPolicy>(() =>
    getBusinessVerificationPolicyFallback()
  );

  const load = useCallback(async (status: StatusFilter, cursor: string | null, append: boolean) => {
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError(null);
    try {
      const rows = await listVerificationRequests(status || null, cursor, 20);
      setItems((prev) => (append ? [...prev, ...rows] : rows));
      setHasMore(rows.length === 20);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the queue.");
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, []);

  useEffect(() => {
    setExpandedId(null);
    void load(filter, null, false);
  }, [filter, load]);

  useEffect(() => {
    // Business policy (constants for now — no settings key yet).
    void getBusinessVerificationPolicy().then(setPolicy);
  }, []);

  async function expand(item: AdminVerificationQueueItem) {
    if (expandedId === item.request_id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(item.request_id);
    if (!(item.user_id in reportsByUser)) {
      setReportsLoading(item.user_id);
      const reports = await getUserReportsForVerification(item.user_id);
      setReportsByUser((prev) => ({ ...prev, [item.user_id]: reports }));
      setReportsLoading(null);
    }
  }

  async function viewEvidence(path: string) {
    setEvidenceBusy(path);
    const url = await getVerificationEvidenceUrl(path);
    setEvidenceBusy(null);
    if (!url) {
      setError("Could not open that file. The link may have expired — try again.");
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  }

  function startConfirm(item: AdminVerificationQueueItem, action: ConfirmAction) {
    setConfirm({ item, action, reason: "", password: "", totpCode: "" });
    setConfirmError(null);
    setNotice(null);
  }

  async function runConfirm() {
    if (!confirm) return;
    const { item, action, reason, password, totpCode } = confirm;
    if ((action === "declined" || action === "more_evidence" || action === "revoke") && !reason.trim()) {
      setConfirmError("A reason is required — the user must be told why.");
      return;
    }
    if (!password) {
      setConfirmError("Enter your current password.");
      return;
    }
    if (!totpCode.trim()) {
      setConfirmError("Enter the code from your authenticator app.");
      return;
    }
    setConfirmBusy(true);
    setConfirmError(null);
    try {
      if (action === "revoke") {
        await revokeBadge(item.user_id, item.badge_id, reason, password, totpCode);
        setNotice(`Badge revoked for @${item.username}. The user was notified with the reason.`);
      } else {
        const done = await decideVerification(item.request_id, action, reason, password, totpCode);
        const label =
          done === "approved"
            ? `Request approved — @${item.username} now holds ${badgeLabel(item.badge_id)}.`
            : done === "declined"
              ? `Request declined — @${item.username} was notified with the reason.`
              : `More evidence requested — @${item.username} was told what is missing.`;
        setNotice(label);
      }
      setConfirm(null);
      setExpandedId(null);
      await load(filter, null, false);
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : "That action could not be completed.");
    } finally {
      setConfirmBusy(false);
    }
  }

  const confirmTitle =
    confirm?.action === "approved"
      ? "Approve this request?"
      : confirm?.action === "declined"
        ? "Decline this request?"
        : confirm?.action === "more_evidence"
          ? "Ask for more evidence?"
          : "Revoke this badge?";

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>Verification</h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Review Blue Verified requests. Approval is always human-reviewed evidence — never payment, follower count, account age, or a profile photo alone.
      </p>

      {/* The business evidence list, shown on the queue too. */}
      <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
        <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>What counts as evidence (business requests)</p>
        <ul className="mt-2 space-y-1">
          {policy.evidenceList.map((item) => (
            <li key={item} className="text-body" style={{ color: "var(--color-black)" }}>— {item}</li>
          ))}
        </ul>
        <p className="text-caption mt-2" style={{ color: "#6E6E73" }}>
          Review within {policy.reviewSlaDays} days. {VERIFICATION_POLICY_TEXT}
        </p>
      </div>

      {/* Status filter — plain buttons (the shared FilterBar does not exist yet). */}
      <div className="flex gap-2 mt-5 overflow-x-auto pb-1">
        {FILTERS.map((f) => (
          <button
            key={f.value || "all"}
            onClick={() => setFilter(f.value)}
            className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold whitespace-nowrap flex-shrink-0"
            style={
              filter === f.value
                ? { background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }
                : { background: "var(--color-gray-3)", color: "var(--color-black)" }
            }
          >
            {f.label}
          </button>
        ))}
      </div>

      {notice && (
        <p className="text-body mt-4 px-4 py-3 rounded-2xl" style={{ background: "rgba(52,199,89,0.12)", color: "var(--color-black)" }}>
          {notice}
        </p>
      )}
      {error && (
        <p className="text-body mt-4 px-4 py-3 rounded-2xl" style={{ background: "rgba(255,59,48,0.10)", color: "#FF3B30" }}>
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-body py-12 text-center" style={{ color: "var(--color-gray-1)" }}>Loading queue…</p>
      ) : items.length === 0 ? (
        <div className="rounded-[24px] p-6 mt-4 border text-center" style={{ borderColor: "var(--color-gray-2)" }}>
          <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>No requests here</p>
          <p className="text-caption mt-1" style={{ color: "#6E6E73" }}>
            {filter ? "No requests with this status." : "Nobody has asked for verification yet."}
          </p>
        </div>
      ) : (
        <>
          {/* Mobile: one card per request — no sideways scroll. The
              expanded review below each card is the same detail the
              table shows on tablet/PC. */}
          <div className="md:hidden mt-4 space-y-2">
            {items.map((item) => {
              const cardExpanded = expandedId === item.request_id;
              return (
                <div
                  key={item.request_id}
                  className="glass-card rounded-[28px] px-5 py-4"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-body font-semibold break-words" style={{ color: "var(--color-black)" }}>
                        {item.full_name}
                      </p>
                      <p className="text-caption break-words" style={{ color: "#6E6E73" }}>
                        @{item.username}
                      </p>
                    </div>
                    <button
                      onClick={() => void expand(item)}
                      className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold flex-shrink-0"
                      style={{ background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }}
                    >
                      {cardExpanded ? "Close" : "Review"}
                    </button>
                  </div>
                  <p className="text-body mt-2" style={{ color: "var(--color-black)" }}>
                    {badgeLabel(item.badge_id)} ·{" "}
                    <span style={{ color: STATUS_COLORS[item.status] ?? "var(--color-black)" }}>
                      {item.status}
                    </span>
                  </p>
                  <p className="text-caption mt-1" style={{ color: "#6E6E73" }}>
                    Requested {formatDate(item.created_at)} · Joined {formatDate(item.user_created_at)}
                  </p>
                  {cardExpanded && (
                    <div className="mt-4 pt-4 border-t" style={{ borderColor: "var(--color-gray-2)" }}>
                      <RequestDetail
                        item={item}
                        reports={reportsByUser[item.user_id]}
                        reportsLoading={reportsLoading === item.user_id}
                        evidenceBusy={evidenceBusy}
                        onViewEvidence={(path) => void viewEvidence(path)}
                        onConfirm={(action) => startConfirm(item, action)}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {/* Tablet + PC: real table in its own scroll container, first
              column frozen so the requester stays visible while scrolling. */}
          <div className="hidden md:block mt-4 overflow-x-auto rounded-[24px] border" style={{ borderColor: "var(--color-gray-2)" }}>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr style={{ background: "var(--color-gray-3)" }}>
                  <th className="sticky left-0 px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73", background: "var(--color-gray-3)" }}>Requester</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }}>Account</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }}>Badge</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }}>Status</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }}>Requested</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }}>Joined</th>
                  <th className="px-4 py-3 text-caption font-semibold" style={{ color: "#6E6E73" }} />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <FragmentRow
                    key={item.request_id}
                    item={item}
                    expanded={expandedId === item.request_id}
                    reports={reportsByUser[item.user_id]}
                    reportsLoading={reportsLoading === item.user_id}
                    evidenceBusy={evidenceBusy}
                    onExpand={() => void expand(item)}
                    onViewEvidence={(path) => void viewEvidence(path)}
                    onConfirm={(action) => startConfirm(item, action)}
                  />
                ))}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <button
              onClick={() => void load(filter, items[items.length - 1]?.created_at ?? null, true)}
              disabled={loadingMore}
              className="pressable w-full mt-4 py-3 rounded-full text-body font-semibold disabled:opacity-50"
              style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
            >
              {loadingMore ? "Loading…" : "Load more"}
            </button>
          )}
        </>
      )}

      {/* Inline confirmation — stands in for the shared ConfirmDialog
          until Phase 2 lands it. Every decision here also asks for the
          admin's password, and the RPC enforces a fresh sign-in. */}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-end md:items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.4)" }} onClick={() => setConfirm(null)}>
          <div className="w-full max-w-[420px] rounded-[28px] px-5 py-6" style={{ background: "var(--color-white)" }} onClick={(event) => event.stopPropagation()}>
            <h3 className="text-title font-bold" style={{ color: "var(--color-black)" }}>{confirmTitle}</h3>
            <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
              {confirm.action === "revoke"
                ? `Remove ${badgeLabel(confirm.item.badge_id)} from @${confirm.item.username}. The user is notified with the reason.`
                : `${badgeLabel(confirm.item.badge_id)} request from @${confirm.item.username}.`}
            </p>
            <label htmlFor="confirm-reason" className="text-body font-semibold mt-4 block" style={{ color: "var(--color-black)" }}>
              Reason {(confirm.action === "declined" || confirm.action === "more_evidence" || confirm.action === "revoke") ? "(required)" : "(optional)"}
            </label>
            <textarea
              id="confirm-reason"
              value={confirm.reason}
              onChange={(e) => setConfirm((c) => (c ? { ...c, reason: e.target.value } : c))}
              rows={3}
              placeholder={
                confirm.action === "more_evidence"
                  ? "What is missing — tell the user exactly what to send."
                  : "The user sees this reason."
              }
              className="w-full mt-2 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
            />
            <label htmlFor="confirm-password" className="text-body font-semibold mt-4 block" style={{ color: "var(--color-black)" }}>
              Your password (re-authentication)
            </label>
            <input
              id="confirm-password"
              type="password"
              value={confirm.password}
              onChange={(e) => setConfirm((c) => (c ? { ...c, password: e.target.value } : c))}
              autoComplete="current-password"
              placeholder="Current password"
              className="w-full mt-2 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
            />
            <label htmlFor="confirm-totp-code" className="text-body font-semibold mt-4 block" style={{ color: "var(--color-black)" }}>
              Authenticator code (AAL2 — a password alone is not enough)
            </label>
            <input
              id="confirm-totp-code"
              value={confirm.totpCode}
              onChange={(e) => setConfirm((c) => (c ? { ...c, totpCode: e.target.value } : c))}
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              placeholder="6-digit code"
              className="w-full mt-2 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
            />
            {confirmError && (
              <p className="text-body mt-3" style={{ color: "#FF3B30" }}>{confirmError}</p>
            )}
            <div className="flex gap-3 mt-5">
              <button
                onClick={() => setConfirm(null)}
                disabled={confirmBusy}
                className="pressable flex-1 py-3 rounded-full text-body font-semibold disabled:opacity-50"
                style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
              >
                Cancel
              </button>
              <button
                onClick={() => void runConfirm()}
                disabled={confirmBusy}
                className="pressable flex-1 py-3 rounded-full text-body font-semibold text-white disabled:opacity-50"
                style={{ background: confirm.action === "approved" ? "#34C759" : confirm.action === "declined" || confirm.action === "revoke" ? "#FF3B30" : "#007AFF" }}
              >
                {confirmBusy ? "Working…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function FragmentRow({
  item,
  expanded,
  reports,
  reportsLoading,
  evidenceBusy,
  onExpand,
  onViewEvidence,
  onConfirm,
}: {
  item: AdminVerificationQueueItem;
  expanded: boolean;
  reports: UserReportSummary[] | null | undefined;
  reportsLoading: boolean;
  evidenceBusy: string | null;
  onExpand: () => void;
  onViewEvidence: (path: string) => void;
  onConfirm: (action: ConfirmAction) => void;
}) {
  return (
    <>
      <tr className="border-t hover:bg-black/[0.03]" style={{ borderColor: "var(--color-gray-2)" }}>
        <td className="sticky left-0 px-4 py-3" style={{ background: "var(--color-gray-2)" }}>
          <div className="text-body font-medium" style={{ color: "var(--color-black)" }}>{item.full_name}</div>
          <div className="text-caption" style={{ color: "#6E6E73" }}>@{item.username}</div>
        </td>
        <td className="px-4 py-3 text-body" style={{ color: "var(--color-black)" }}>{item.account_category === "business" ? "Business" : "Personal"}</td>
        <td className="px-4 py-3 text-body" style={{ color: "var(--color-black)" }}>{badgeLabel(item.badge_id)}</td>
        <td className="px-4 py-3 text-body font-semibold" style={{ color: STATUS_COLORS[item.status] ?? "var(--color-black)" }}>{item.status}</td>
        <td className="px-4 py-3 text-body whitespace-nowrap" style={{ color: "var(--color-black)" }}>{formatDate(item.created_at)}</td>
        <td className="px-4 py-3 text-body whitespace-nowrap" style={{ color: "var(--color-black)" }}>{formatDate(item.user_created_at)}</td>
        <td className="px-4 py-3 text-right">
          <button
            onClick={onExpand}
            className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold"
            style={{ background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }}
          >
            {expanded ? "Close" : "Review"}
          </button>
        </td>
      </tr>
      {expanded && (
        <tr className="border-t" style={{ borderColor: "var(--color-gray-2)", background: "var(--color-gray-3)" }}>
          <td colSpan={7} className="px-4 py-4">
            <RequestDetail
              item={item}
              reports={reports}
              reportsLoading={reportsLoading}
              evidenceBusy={evidenceBusy}
              onViewEvidence={onViewEvidence}
              onConfirm={onConfirm}
            />
          </td>
        </tr>
      )}
    </>
  );
}

/** The expanded review: evidence, prior decisions, reports, actions.
    Shared by the table row and the mobile card — one copy, same flow. */
function RequestDetail({
  item,
  reports,
  reportsLoading,
  evidenceBusy,
  onViewEvidence,
  onConfirm,
}: {
  item: AdminVerificationQueueItem;
  reports: UserReportSummary[] | null | undefined;
  reportsLoading: boolean;
  evidenceBusy: string | null;
  onViewEvidence: (path: string) => void;
  onConfirm: (action: ConfirmAction) => void;
}) {
  return (
    <>
      <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
        Account type: {item.account_category === "business" ? "Business" : "Personal"}
      </p>
      <p className="text-caption mt-1" style={{ color: "#6E6E73" }}>
        {item.account_category === "business"
          ? "Business request — check the CAC certificate or RC number document below."
          : "Personal account — requests are business-only, so this row should not exist; check it before deciding."}
      </p>
      <p className="text-caption mt-2" style={{ color: "#6E6E73" }}>
        Joined {formatDate(item.user_created_at)} — shown for context only. Account age is never proof.
      </p>
      {item.evidence_note && (
        <p className="text-body mt-3 break-words" style={{ color: "var(--color-black)" }}>
          <span className="font-semibold">Note: </span>{item.evidence_note}
        </p>
      )}
      <p className="text-body font-semibold mt-4" style={{ color: "var(--color-black)" }}>Evidence</p>
      {item.evidence_paths.length === 0 ? (
        <p className="text-body mt-1" style={{ color: "#6E6E73" }}>No files attached — the note above is all there is.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {item.evidence_paths.map((path) => (
            <li key={path} className="flex items-center gap-3 flex-wrap">
              <span className="text-caption break-all min-w-0" style={{ color: "var(--color-black)" }}>{path}</span>
              <button
                onClick={() => onViewEvidence(path)}
                disabled={evidenceBusy === path}
                className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold disabled:opacity-50"
                style={{ background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }}
              >
                {evidenceBusy === path ? "Opening…" : "View (5 min link)"}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="text-body font-semibold mt-4" style={{ color: "var(--color-black)" }}>Prior decisions</p>
      {item.prior_decisions.length === 0 ? (
        <p className="text-body mt-1" style={{ color: "#6E6E73" }}>None — this is the first request from this user.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {item.prior_decisions.map((d) => (
            <li key={d.id} className="text-body break-words" style={{ color: "var(--color-black)" }}>
              {badgeLabel(d.badge_id)} — {d.status}
              {d.decided_at ? `, ${formatDate(d.decided_at)}` : ""}
              {d.decision_reason ? ` — ${d.decision_reason}` : ""}
            </li>
          ))}
        </ul>
      )}
      <p className="text-body font-semibold mt-4" style={{ color: "var(--color-black)" }}>Reports against this user</p>
      {reportsLoading ? (
        <p className="text-body mt-1" style={{ color: "#6E6E73" }}>Loading reports…</p>
      ) : reports == null ? (
        <p className="text-body mt-1" style={{ color: "#6E6E73" }}>
          Reports are not available yet — they arrive with Phase 4. Decide on the evidence here, not on report counts.
        </p>
      ) : reports.length === 0 ? (
        <p className="text-body mt-1" style={{ color: "#6E6E73" }}>No reports against this user.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {reports.map((r) => (
            <li key={r.id} className="text-body" style={{ color: "var(--color-black)" }}>
              {r.category} — {r.status}, {formatDate(r.created_at)}
            </li>
          ))}
        </ul>
      )}
      {(item.status === "declined" || item.status === "approved") && (
        <p className="text-caption mt-4" style={{ color: "#6E6E73" }}>
          Decided {formatDate(item.decided_at)}
          {item.decision_reason ? ` — ${item.decision_reason}` : ""}
        </p>
      )}
      <div className="flex gap-2 mt-4 flex-wrap">
        {(item.status === "pending" || item.status === "more_evidence") && (
          <>
            <button
              onClick={() => onConfirm("approved")}
              className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-semibold text-white"
              style={{ background: "#34C759" }}
            >
              Approve
            </button>
            <button
              onClick={() => onConfirm("declined")}
              className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-semibold text-white"
              style={{ background: "#FF3B30" }}
            >
              Decline
            </button>
            <button
              onClick={() => onConfirm("more_evidence")}
              className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-semibold"
              style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
            >
              Ask for more evidence
            </button>
          </>
        )}
        {item.status === "approved" && (
          <button
            onClick={() => onConfirm("revoke")}
            className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-semibold text-white"
            style={{ background: "#FF3B30" }}
          >
            Revoke badge
          </button>
        )}
      </div>
    </>
  );
}
