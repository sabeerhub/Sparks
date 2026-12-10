/**
 * app/tgqqwxsuw6ymonp9/reports/page.tsx — Reports & Moderation (Phase 4).
 * ─────────────────────────────────────────────────────────────────────────
 * Two tabs: the Reports queue (priority first, then oldest first) and
 * the Appeals queue. A case shows the SUBMITTED evidence copy ONLY —
 * never the surrounding chat, never the other person's messages —
 * plus the target's history, internal case notes (append-only), and
 * the resolve actions (Dismiss / Warn / Suspend / Ban, reason
 * required). Suspend/Ban need the admin's password AND authenticator
 * code first (step-up, plan §4.2 + G12); deciding an appeal that
 * reverses a ban/suspension needs them too. No one is punished
 * because of a report count alone — every case is reviewed by a
 * person.
 *
 * No shared Phase 2 components (StatCard / AdminTable / ConfirmDialog
 * / FilterBar) exist in the repo yet, so this page is built with plain
 * tables and the existing Button / Input / EmptyState primitives —
 * no second copy of a shared component was created.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  listReports,
  getReport,
  resolveReport,
  addCaseNote,
  listAppeals,
  decideAppeal,
} from "@/services/admin-safety-service";
import { reauthenticateAdminStepUp } from "@/services/admin-mfa-service";
import type {
  AdminAppealRow,
  AdminReportDetail,
  AdminReportRow,
  ReportPriority,
  ReportResolution,
  ReportStatus,
} from "@/types";

const PRIORITY_COLORS: Record<ReportPriority, string> = {
  critical: "#FF3B30",
  high: "#FF9500",
  medium: "#007AFF",
  low: "#6E6E73",
};

const REPORT_STATUSES: ReportStatus[] = ["open", "investigating", "resolved", "dismissed"];
const PRIORITIES: ReportPriority[] = ["critical", "high", "medium", "low"];
const RESOLUTIONS: ReportResolution[] = ["dismissed", "warned", "suspended", "banned"];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ControlReportsPage() {
  const [tab, setTab] = useState<"reports" | "appeals">("reports");

  // ─── Reports queue ───
  const [statusFilter, setStatusFilter] = useState<ReportStatus>("open");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [reports, setReports] = useState<AdminReportRow[]>([]);
  const [reportsLoading, setReportsLoading] = useState(true);
  const [reportsError, setReportsError] = useState<string | null>(null);
  const [reportsMore, setReportsMore] = useState(false);
  const [reportsLoadingMore, setReportsLoadingMore] = useState(false);

  // ─── Case view ───
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminReportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteBusy, setNoteBusy] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [resolveReason, setResolveReason] = useState("");
  const [pendingResolution, setPendingResolution] = useState<ReportResolution | null>(null);
  const [resolvePassword, setResolvePassword] = useState("");
  const [resolveTotpCode, setResolveTotpCode] = useState("");
  const [resolveBusy, setResolveBusy] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  // ─── Appeals queue ───
  const [appealStatusFilter, setAppealStatusFilter] = useState("");
  const [appeals, setAppeals] = useState<AdminAppealRow[]>([]);
  const [appealsLoading, setAppealsLoading] = useState(true);
  const [appealsError, setAppealsError] = useState<string | null>(null);
  const [appealsMore, setAppealsMore] = useState(false);
  const [appealsLoadingMore, setAppealsLoadingMore] = useState(false);
  const [selectedAppeal, setSelectedAppeal] = useState<AdminAppealRow | null>(null);
  const [decideChoice, setDecideChoice] = useState<"upheld" | "rejected" | null>(null);
  const [decideReason, setDecideReason] = useState("");
  const [decidePassword, setDecidePassword] = useState("");
  const [decideTotpCode, setDecideTotpCode] = useState("");
  const [decideBusy, setDecideBusy] = useState(false);
  const [decideError, setDecideError] = useState<string | null>(null);

  const loadReports = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) setReportsLoadingMore(true);
      else {
        setReportsLoading(true);
        setReportsError(null);
      }
      try {
        const rows = await listReports(
          {
            status: statusFilter,
            priority: (priorityFilter || null) as ReportPriority | null,
          },
          cursor,
          25
        );
        setReports((prev) => (append ? [...prev, ...rows] : rows));
        setReportsMore(rows.length === 25);
      } catch (e) {
        setReportsError(e instanceof Error ? e.message : "Could not load reports.");
      } finally {
        setReportsLoading(false);
        setReportsLoadingMore(false);
      }
    },
    [statusFilter, priorityFilter]
  );

  const loadAppeals = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) setAppealsLoadingMore(true);
      else {
        setAppealsLoading(true);
        setAppealsError(null);
      }
      try {
        const rows = await listAppeals(
          { status: (appealStatusFilter || null) as AdminAppealRow["status"] | null },
          cursor,
          25
        );
        setAppeals((prev) => (append ? [...prev, ...rows] : rows));
        setAppealsMore(rows.length === 25);
      } catch (e) {
        setAppealsError(e instanceof Error ? e.message : "Could not load appeals.");
      } finally {
        setAppealsLoading(false);
        setAppealsLoadingMore(false);
      }
    },
    [appealStatusFilter]
  );

  useEffect(() => {
    loadReports(null, false);
  }, [loadReports]);

  useEffect(() => {
    loadAppeals(null, false);
  }, [loadAppeals]);

  const openCase = async (reportId: string) => {
    setSelectedReportId(reportId);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    setPendingResolution(null);
    setResolveReason("");
    setResolvePassword("");
    setResolveTotpCode("");
    setResolveError(null);
    setNoteDraft("");
    setNoteError(null);
    try {
      setDetail(await getReport(reportId));
    } catch (e) {
      setDetailError(e instanceof Error ? e.message : "Could not load this case.");
    } finally {
      setDetailLoading(false);
    }
  };

  const closeCase = () => {
    setSelectedReportId(null);
    setDetail(null);
  };

  const handleAddNote = async () => {
    if (!selectedReportId || !noteDraft.trim()) return;
    setNoteBusy(true);
    setNoteError(null);
    try {
      await addCaseNote(selectedReportId, noteDraft);
      setNoteDraft("");
      setDetail(await getReport(selectedReportId));
    } catch (e) {
      setNoteError(e instanceof Error ? e.message : "Could not save the note.");
    } finally {
      setNoteBusy(false);
    }
  };

  const handleResolve = async () => {
    if (!selectedReportId || !pendingResolution) return;
    if (!resolveReason.trim()) {
      setResolveError("A reason is required.");
      return;
    }
    if ((pendingResolution === "suspended" || pendingResolution === "banned") && !resolvePassword) {
      setResolveError("Enter your password to confirm this action.");
      return;
    }
    if ((pendingResolution === "suspended" || pendingResolution === "banned") && !resolveTotpCode.trim()) {
      setResolveError("Enter the code from your authenticator app.");
      return;
    }
    setResolveBusy(true);
    setResolveError(null);
    try {
      if (pendingResolution === "suspended" || pendingResolution === "banned") {
        // G12: password + authenticator code — the RPCs refuse a
        // password-only (AAL1) session since 0058/F1.
        await reauthenticateAdminStepUp(resolvePassword, resolveTotpCode);
      }
      await resolveReport(selectedReportId, pendingResolution, resolveReason);
      setPendingResolution(null);
      setResolvePassword("");
      setResolveTotpCode("");
      setResolveReason("");
      setDetail(await getReport(selectedReportId));
      loadReports(null, false);
    } catch (e) {
      setResolveError(e instanceof Error ? e.message : "Could not resolve. Try again.");
    } finally {
      setResolveBusy(false);
    }
  };

  /** True when deciding this appeal 'rejected' would reverse a ban or a suspension. */
  const appealReversesPunishment = (appeal: AdminAppealRow): boolean => {
    if (appeal.appeal_type === "suspension" || appeal.appeal_type === "ban") return true;
    if (appeal.case?.kind === "report") {
      return appeal.case.resolution === "suspended" || appeal.case.resolution === "banned";
    }
    return false;
  };

  const handleDecideAppeal = async () => {
    if (!selectedAppeal || !decideChoice) return;
    if (!decideReason.trim()) {
      setDecideError("A reason is required.");
      return;
    }
    const needsReauth = decideChoice === "rejected" && appealReversesPunishment(selectedAppeal);
    if (needsReauth && !decidePassword) {
      setDecideError("Enter your password to confirm reversing this action.");
      return;
    }
    if (needsReauth && !decideTotpCode.trim()) {
      setDecideError("Enter the code from your authenticator app.");
      return;
    }
    setDecideBusy(true);
    setDecideError(null);
    try {
      if (needsReauth) {
        // G12: password + authenticator code — the RPCs refuse a
        // password-only (AAL1) session since 0058/F1.
        await reauthenticateAdminStepUp(decidePassword, decideTotpCode);
      }
      await decideAppeal(selectedAppeal.id, decideChoice, decideReason);
      setSelectedAppeal(null);
      setDecideChoice(null);
      setDecideReason("");
      setDecidePassword("");
      setDecideTotpCode("");
      loadAppeals(null, false);
    } catch (e) {
      setDecideError(e instanceof Error ? e.message : "Could not decide. Try again.");
    } finally {
      setDecideBusy(false);
    }
  };

  const caseOpen = detail?.report.status === "open" || detail?.report.status === "investigating";

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        Reports
      </h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Reports from users, reviewed by a person. No one is punished because of a report count alone.
      </p>

      {/* Tabs. */}
      <div className="flex gap-2 mt-5">
        <button
          type="button"
          onClick={() => setTab("reports")}
          className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold"
          style={{
            background: tab === "reports" ? "var(--color-blue)" : "var(--color-gray-2)",
            color: tab === "reports" ? "#fff" : "var(--color-black)",
          }}
        >
          Reports
        </button>
        <button
          type="button"
          onClick={() => setTab("appeals")}
          className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold"
          style={{
            background: tab === "appeals" ? "var(--color-blue)" : "var(--color-gray-2)",
            color: tab === "appeals" ? "#fff" : "var(--color-black)",
          }}
        >
          Appeals
        </button>
      </div>

      {tab === "reports" && (
        <>
          {/* Queue filters. */}
          <div className="flex flex-wrap gap-3 mt-5">
            <label className="block flex-1 min-w-[160px]">
              <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Status</span>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as ReportStatus)}
                className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              >
                {REPORT_STATUSES.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </label>
            <label className="block flex-1 min-w-[160px]">
              <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Priority</span>
              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
                className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              >
                <option value="">All priorities</option>
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </label>
          </div>

          {/* Queue. */}
          {reportsLoading ? (
            <div className="flex justify-center py-16">
              <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
            </div>
          ) : reportsError ? (
            <div className="glass-card rounded-[28px] px-5 py-6 mt-5">
              <p className="text-body font-semibold" style={{ color: "var(--color-red)" }}>Could not load reports</p>
              <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>{reportsError}</p>
              <Button variant="secondary" size="md" className="mt-4" onClick={() => loadReports(null, false)}>
                Try again
              </Button>
            </div>
          ) : reports.length === 0 ? (
            <EmptyState
              title="No reports"
              subtitle="Nothing in this queue. New reports from users appear here, highest priority first."
            />
          ) : (
            <>
            {/* Mobile: one card per report — no sideways scroll. Tapping
                a card opens the same case view below as the table row. */}
            <div className="md:hidden mt-5 space-y-2">
              {reports.map((r) => (
                <div
                  key={r.id}
                  onClick={() => openCase(r.id)}
                  className="glass-card rounded-[28px] px-5 py-4 cursor-pointer"
                  style={selectedReportId === r.id ? { border: "1px solid var(--color-blue)" } : undefined}
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-body font-semibold break-words min-w-0" style={{ color: "var(--color-black)" }}>
                      {r.category}
                    </p>
                    <span className="text-body font-semibold flex-shrink-0" style={{ color: PRIORITY_COLORS[r.priority] }}>
                      {r.priority}
                    </span>
                  </div>
                  <p className="text-caption mt-1 break-words" style={{ color: "var(--color-gray-1)" }}>
                    Reported @{r.target_username ?? "deleted user"} · by @{r.reporter_username ?? "deleted user"} · {formatTime(r.created_at)}
                  </p>
                </div>
              ))}
              {reportsMore && (
                <div className="pt-2">
                  <Button
                    variant="secondary"
                    size="md"
                    loading={reportsLoadingMore}
                    onClick={() => {
                      const last = reports[reports.length - 1];
                      if (last) loadReports(last.created_at, true);
                    }}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
            {/* Tablet + PC: real table in its own scroll container, first
                column frozen so the category stays visible while scrolling. */}
            <div className="hidden md:block glass-card rounded-[28px] mt-5 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b" style={{ borderColor: "var(--color-gray-2)" }}>
                      <th className="sticky left-0 text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>Category</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Priority</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Reported user</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Reporter</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reports.map((r) => (
                      <tr
                        key={r.id}
                        onClick={() => openCase(r.id)}
                        className="border-b last:border-0 cursor-pointer hover:bg-black/[0.03] active:bg-black/[0.03]"
                        style={{ borderColor: "var(--color-gray-2)", background: selectedReportId === r.id ? "rgba(0,122,255,0.06)" : undefined }}
                      >
                        <td className="sticky left-0 px-4 py-3 text-body font-medium break-words" style={{ color: "var(--color-black)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>{r.category}</td>
                        <td className="px-4 py-3">
                          <span className="text-body font-semibold" style={{ color: PRIORITY_COLORS[r.priority] }}>
                            {r.priority}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-body break-words" style={{ color: "var(--color-black)" }}>
                          @{r.target_username ?? "deleted user"}
                        </td>
                        <td className="px-4 py-3 text-body break-words" style={{ color: "var(--color-gray-1)" }}>
                          @{r.reporter_username ?? "deleted user"}
                        </td>
                        <td className="px-4 py-3 text-body whitespace-nowrap" style={{ color: "var(--color-gray-1)" }}>
                          {formatTime(r.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {reportsMore && (
                <div className="px-4 py-3 border-t" style={{ borderColor: "var(--color-gray-2)" }}>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={reportsLoadingMore}
                    onClick={() => {
                      const last = reports[reports.length - 1];
                      if (last) loadReports(last.created_at, true);
                    }}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
            </>
          )}

          {/* Case view. */}
          {selectedReportId && (
            <div className="glass-card rounded-[28px] px-5 py-5 mt-5">
              {detailLoading ? (
                <div className="flex justify-center py-10">
                  <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
                </div>
              ) : detailError ? (
                <>
                  <p className="text-body font-semibold" style={{ color: "var(--color-red)" }}>Could not load this case</p>
                  <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>{detailError}</p>
                  <Button variant="secondary" size="md" className="mt-4" onClick={() => openCase(selectedReportId)}>
                    Try again
                  </Button>
                </>
              ) : detail ? (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
                        {detail.report.category} ·{" "}
                        <span style={{ color: PRIORITY_COLORS[detail.report.priority] }}>
                          {detail.report.priority}
                        </span>
                        {" · "}
                        {detail.report.status}
                      </h3>
                      <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                        Reported @{detail.report.target_username ?? "deleted user"} · by @
                        {detail.report.reporter_username ?? "deleted user"} · {formatTime(detail.report.created_at)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={closeCase}
                      className="text-body font-semibold flex-shrink-0 min-h-[44px] px-3 py-2.5 -mr-3 -mt-2"
                      style={{ color: "var(--color-blue)" }}
                    >
                      Close
                    </button>
                  </div>

                  <p className="text-body mt-4" style={{ color: "var(--color-black)" }}>
                    {detail.report.reason}
                  </p>

                  {/* Submitted evidence ONLY — never the surrounding chat. */}
                  <p className="text-caption font-semibold mt-5 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
                    Submitted evidence — the reporter&apos;s copy only
                  </p>
                  {detail.evidence.length === 0 ? (
                    <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                      No message was attached to this report.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {detail.evidence.map((e) => (
                        <div
                          key={e.id}
                          className="rounded-2xl px-4 py-3"
                          style={{ background: "var(--color-gray-2)" }}
                        >
                          {e.evidence_type === "message_text" ? (
                            <p className="text-body whitespace-pre-wrap" style={{ color: "var(--color-black)" }}>
                              {e.content_text}
                            </p>
                          ) : (
                            <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                              {e.evidence_type === "image" ? "Image evidence" : "Evidence"}: {e.storage_path ?? "no file"}
                            </p>
                          )}
                          <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                            Submitted {formatTime(e.submitted_at)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Target history. */}
                  <p className="text-caption font-semibold mt-5 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
                    About the reported user
                  </p>
                  <p className="text-body" style={{ color: "var(--color-black)" }}>
                    {detail.target_history.upheld_reports_count} upheld report
                    {detail.target_history.upheld_reports_count === 1 ? "" : "s"} ·{" "}
                    {detail.target_history.warnings_count} warning
                    {detail.target_history.warnings_count === 1 ? "" : "s"} · status:{" "}
                    {detail.target_history.account_status ?? "unknown"}
                  </p>
                  {detail.target_history.reports.length > 0 && (
                    <div className="mt-2 space-y-1">
                      {detail.target_history.reports.map((h) => (
                        <p key={h.id} className="text-body" style={{ color: "var(--color-gray-1)" }}>
                          {h.category} · {h.status}
                          {h.resolution ? ` · ${h.resolution}` : ""} · {formatTime(h.created_at)}
                        </p>
                      ))}
                    </div>
                  )}

                  {/* Internal notes (append-only). */}
                  <p className="text-caption font-semibold mt-5 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
                    Case notes — internal, never shown to users
                  </p>
                  {detail.notes.length === 0 ? (
                    <p className="text-body" style={{ color: "var(--color-gray-1)" }}>No notes yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {detail.notes.map((n) => (
                        <div key={n.id}>
                          <p className="text-body" style={{ color: "var(--color-black)" }}>{n.note}</p>
                          <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
                            {n.author_username ? `@${n.author_username}` : "Admin"} · {formatTime(n.created_at)}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2 mt-3">
                    <input
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      maxLength={2000}
                      placeholder="Add a note"
                      className="flex-1 min-w-0 rounded-full px-4 py-3 text-body outline-none"
                      style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                    />
                    <Button variant="secondary" size="md" onClick={handleAddNote} loading={noteBusy} disabled={!noteDraft.trim()}>
                      Add note
                    </Button>
                  </div>
                  {noteError && (
                    <p className="text-body mt-2" style={{ color: "var(--color-red)" }} role="alert">
                      {noteError}
                    </p>
                  )}

                  {/* Resolve. */}
                  {caseOpen ? (
                    <>
                      <p className="text-caption font-semibold mt-6 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
                        Decide — a reason is required
                      </p>
                      <textarea
                        value={resolveReason}
                        onChange={(e) => setResolveReason(e.target.value)}
                        rows={2}
                        maxLength={2000}
                        placeholder="Why this decision? The reporter sees only the outcome, not this reason."
                        className="w-full rounded-2xl px-4 py-3 text-body outline-none resize-none"
                        style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                      />
                      <div className="flex flex-wrap gap-2 mt-3">
                        {RESOLUTIONS.map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              setPendingResolution(r);
                              setResolveError(null);
                            }}
                            className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-semibold capitalize"
                            style={{
                              background: pendingResolution === r ? "rgba(0,122,255,0.12)" : "var(--color-gray-2)",
                              border: pendingResolution === r ? "1px solid var(--color-blue)" : "1px solid transparent",
                              color: r === "dismissed" ? "var(--color-black)" : r === "banned" ? "var(--color-red)" : "var(--color-black)",
                            }}
                          >
                            {r === "dismissed" ? "Dismiss" : r === "warned" ? "Warn" : r === "suspended" ? "Suspend" : "Ban"}
                          </button>
                        ))}
                      </div>

                      {pendingResolution && (
                        <div className="rounded-2xl px-4 py-4 mt-4" style={{ background: "var(--color-gray-2)" }}>
                          <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                            Confirm: {pendingResolution === "dismissed" ? "dismiss this report" : `${pendingResolution} @${detail.report.target_username ?? "this user"}`}
                          </p>
                          <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
                            {pendingResolution === "dismissed"
                              ? "Nothing happens to the reported user. The reporter is told no action was needed."
                              : pendingResolution === "warned"
                                ? "The user gets a warning with your reason. Nothing else changes."
                                : pendingResolution === "suspended"
                                  ? "The user can still log in and appeal, but cannot send messages, calls, or Spark Requests."
                                  : "The user cannot log in. Their data stays — a ban hides the account, it does not erase it."}
                          </p>
                          {(pendingResolution === "suspended" || pendingResolution === "banned") && (
                            <>
                              <Input
                                label="Your password (re-authentication)"
                                type="password"
                                value={resolvePassword}
                                onChange={(e) => setResolvePassword(e.target.value)}
                                placeholder="Enter your password"
                                autoComplete="current-password"
                              />
                              <Input
                                label="Authenticator code"
                                value={resolveTotpCode}
                                onChange={(e) => setResolveTotpCode(e.target.value)}
                                placeholder="6-digit code"
                                inputMode="numeric"
                                autoComplete="one-time-code"
                                maxLength={6}
                              />
                            </>
                          )}
                          {resolveError && (
                            <p className="text-body mt-3" style={{ color: "var(--color-red)" }} role="alert">
                              {resolveError}
                            </p>
                          )}
                          <div className="flex gap-2 mt-4">
                            <Button
                              variant="secondary"
                              size="md"
                              className="flex-1"
                              onClick={() => {
                                setPendingResolution(null);
                                setResolvePassword("");
                                setResolveTotpCode("");
                                setResolveError(null);
                              }}
                              disabled={resolveBusy}
                            >
                              Cancel
                            </Button>
                            <Button
                              variant={pendingResolution === "banned" ? "danger" : "primary"}
                              size="md"
                              className="flex-1"
                              onClick={handleResolve}
                              loading={resolveBusy}
                            >
                              Confirm {pendingResolution}
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="rounded-2xl px-4 py-3 mt-6" style={{ background: "var(--color-gray-2)" }}>
                      <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                        Resolved as {detail.report.resolution ?? "—"}
                        {detail.report.resolved_at ? ` · ${formatTime(detail.report.resolved_at)}` : ""}
                        {detail.report.resolution_reason ? ` · “${detail.report.resolution_reason}”` : ""}
                      </p>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}
        </>
      )}

      {tab === "appeals" && (
        <>
          <div className="flex flex-wrap gap-3 mt-5">
            <label className="block flex-1 min-w-[160px]">
              <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Status</span>
              <select
                value={appealStatusFilter}
                onChange={(e) => setAppealStatusFilter(e.target.value)}
                className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              >
                <option value="">All statuses</option>
                <option value="open">open</option>
                <option value="upheld">upheld</option>
                <option value="rejected">rejected</option>
              </select>
            </label>
          </div>

          {appealsLoading ? (
            <div className="flex justify-center py-16">
              <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
            </div>
          ) : appealsError ? (
            <div className="glass-card rounded-[28px] px-5 py-6 mt-5">
              <p className="text-body font-semibold" style={{ color: "var(--color-red)" }}>Could not load appeals</p>
              <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>{appealsError}</p>
              <Button variant="secondary" size="md" className="mt-4" onClick={() => loadAppeals(null, false)}>
                Try again
              </Button>
            </div>
          ) : appeals.length === 0 ? (
            <EmptyState
              title="No appeals"
              subtitle="Appeals against suspensions, bans, verification declines, and report decisions appear here."
            />
          ) : (
            <>
            {/* Mobile: one card per appeal — no sideways scroll. */}
            <div className="md:hidden mt-5 space-y-2">
              {appeals.map((a) => (
                <div
                  key={a.id}
                  onClick={() => {
                    setSelectedAppeal(a);
                    setDecideChoice(null);
                    setDecideReason("");
                    setDecidePassword("");
                    setDecideTotpCode("");
                    setDecideError(null);
                  }}
                  className="glass-card rounded-[28px] px-5 py-4 cursor-pointer"
                  style={selectedAppeal?.id === a.id ? { border: "1px solid var(--color-blue)" } : undefined}
                >
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-body font-semibold break-words min-w-0" style={{ color: "var(--color-black)" }}>
                      {a.appeal_type}
                    </p>
                    <span className="text-body flex-shrink-0" style={{ color: "var(--color-black)" }}>{a.status}</span>
                  </div>
                  <p className="text-caption mt-1 break-words" style={{ color: "var(--color-gray-1)" }}>
                    From @{a.username ?? "deleted user"} ·{" "}
                    {a.case?.kind === "report"
                      ? `Report · ${a.case.category}${a.case.resolution ? ` · ${a.case.resolution}` : ""}`
                      : a.case?.kind === "verification"
                        ? `Verification · ${a.case.badge_id} · ${a.case.request_status}`
                        : "—"}
                    {" · "}{formatTime(a.created_at)}
                  </p>
                </div>
              ))}
              {appealsMore && (
                <div className="pt-2">
                  <Button
                    variant="secondary"
                    size="md"
                    loading={appealsLoadingMore}
                    onClick={() => {
                      const last = appeals[appeals.length - 1];
                      if (last) loadAppeals(last.created_at, true);
                    }}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
            {/* Tablet + PC: real table in its own scroll container, first
                column frozen so the appeal type stays visible while scrolling. */}
            <div className="hidden md:block glass-card rounded-[28px] mt-5 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b" style={{ borderColor: "var(--color-gray-2)" }}>
                      <th className="sticky left-0 text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>Type</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>From</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Linked case</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Status</th>
                      <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>When</th>
                    </tr>
                  </thead>
                  <tbody>
                    {appeals.map((a) => (
                      <tr
                        key={a.id}
                        onClick={() => {
                          setSelectedAppeal(a);
                          setDecideChoice(null);
                          setDecideReason("");
                          setDecidePassword("");
                          setDecideTotpCode("");
                          setDecideError(null);
                        }}
                        className="border-b last:border-0 cursor-pointer hover:bg-black/[0.03] active:bg-black/[0.03]"
                        style={{ borderColor: "var(--color-gray-2)", background: selectedAppeal?.id === a.id ? "rgba(0,122,255,0.06)" : undefined }}
                      >
                        <td className="sticky left-0 px-4 py-3 text-body font-medium break-words" style={{ color: "var(--color-black)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>{a.appeal_type}</td>
                        <td className="px-4 py-3 text-body break-words" style={{ color: "var(--color-black)" }}>
                          @{a.username ?? "deleted user"}
                        </td>
                        <td className="px-4 py-3 text-body break-words" style={{ color: "var(--color-gray-1)" }}>
                          {a.case?.kind === "report"
                            ? `Report · ${a.case.category}${a.case.resolution ? ` · ${a.case.resolution}` : ""}`
                            : a.case?.kind === "verification"
                              ? `Verification · ${a.case.badge_id} · ${a.case.request_status}`
                              : "—"}
                        </td>
                        <td className="px-4 py-3 text-body" style={{ color: "var(--color-black)" }}>{a.status}</td>
                        <td className="px-4 py-3 text-body whitespace-nowrap" style={{ color: "var(--color-gray-1)" }}>
                          {formatTime(a.created_at)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {appealsMore && (
                <div className="px-4 py-3 border-t" style={{ borderColor: "var(--color-gray-2)" }}>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={appealsLoadingMore}
                    onClick={() => {
                      const last = appeals[appeals.length - 1];
                      if (last) loadAppeals(last.created_at, true);
                    }}
                  >
                    Load more
                  </Button>
                </div>
              )}
            </div>
            </>
          )}

          {/* Appeal detail + decide. */}
          {selectedAppeal && (
            <div className="glass-card rounded-[28px] px-5 py-5 mt-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
                    Appeal: {selectedAppeal.appeal_type} · {selectedAppeal.status}
                  </h3>
                  <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                    From @{selectedAppeal.username ?? "deleted user"} · {formatTime(selectedAppeal.created_at)}
                    {selectedAppeal.case?.kind === "report"
                      ? ` · report about @${selectedAppeal.case.target_username ?? "deleted user"} (${selectedAppeal.case.category}, ${selectedAppeal.case.resolution ?? "unresolved"})`
                      : selectedAppeal.case?.kind === "verification"
                        ? ` · verification request for ${selectedAppeal.case.badge_id} (${selectedAppeal.case.request_status})`
                        : ""}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedAppeal(null)}
                  className="text-body font-semibold flex-shrink-0 min-h-[44px] px-3 py-2.5 -mr-3 -mt-2"
                  style={{ color: "var(--color-blue)" }}
                >
                  Close
                </button>
              </div>

              <p className="text-body mt-4" style={{ color: "var(--color-black)" }}>
                {selectedAppeal.reason}
              </p>

              {selectedAppeal.status === "open" ? (
                <>
                  <p className="text-caption font-semibold mt-6 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
                    Decide — a reason is required
                  </p>
                  <textarea
                    value={decideReason}
                    onChange={(e) => setDecideReason(e.target.value)}
                    rows={2}
                    maxLength={2000}
                    placeholder="Why this decision?"
                    className="w-full rounded-2xl px-4 py-3 text-body outline-none resize-none"
                    style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                  />
                  <div className="flex gap-2 mt-3">
                    {(["upheld", "rejected"] as const).map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => {
                          setDecideChoice(d);
                          setDecideError(null);
                        }}
                        className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold capitalize flex-1"
                        style={{
                          background: decideChoice === d ? "rgba(0,122,255,0.12)" : "var(--color-gray-2)",
                          border: decideChoice === d ? "1px solid var(--color-blue)" : "1px solid transparent",
                          color: "var(--color-black)",
                        }}
                      >
                        {d === "upheld" ? "Upheld — action stands" : "Rejected — reverse it"}
                      </button>
                    ))}
                  </div>

                  {decideChoice && (
                    <div className="rounded-2xl px-4 py-4 mt-4" style={{ background: "var(--color-gray-2)" }}>
                      <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                        {decideChoice === "upheld"
                          ? "Confirm: the original decision stands."
                          : "Confirm: the original decision is reversed."}
                      </p>
                      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
                        {decideChoice === "upheld"
                          ? "Nothing changes. The appellant is told the decision stands."
                          : selectedAppeal.appeal_type === "verification_decline"
                            ? "The verification request goes back to pending for a fresh review."
                            : selectedAppeal.appeal_type === "report_decision"
                              ? "The report re-opens for a second look — and the account is restored if the decision had suspended or banned them."
                              : "The account is restored to active."}
                      </p>
                      {decideChoice === "rejected" && appealReversesPunishment(selectedAppeal) && (
                        <>
                          <Input
                            label="Your password (re-authentication)"
                            type="password"
                            value={decidePassword}
                            onChange={(e) => setDecidePassword(e.target.value)}
                            placeholder="Enter your password"
                            autoComplete="current-password"
                          />
                          <Input
                            label="Authenticator code"
                            value={decideTotpCode}
                            onChange={(e) => setDecideTotpCode(e.target.value)}
                            placeholder="6-digit code"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            maxLength={6}
                          />
                        </>
                      )}
                      {decideError && (
                        <p className="text-body mt-3" style={{ color: "var(--color-red)" }} role="alert">
                          {decideError}
                        </p>
                      )}
                      <div className="flex gap-2 mt-4">
                        <Button
                          variant="secondary"
                          size="md"
                          className="flex-1"
                          onClick={() => {
                            setDecideChoice(null);
                            setDecidePassword("");
                            setDecideTotpCode("");
                            setDecideError(null);
                          }}
                          disabled={decideBusy}
                        >
                          Cancel
                        </Button>
                        <Button variant="primary" size="md" className="flex-1" onClick={handleDecideAppeal} loading={decideBusy}>
                          Confirm {decideChoice}
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div className="rounded-2xl px-4 py-3 mt-6" style={{ background: "var(--color-gray-2)" }}>
                  <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                    Decided {selectedAppeal.status}
                    {selectedAppeal.decided_at ? ` · ${formatTime(selectedAppeal.decided_at)}` : ""}
                    {selectedAppeal.decision_reason ? ` · “${selectedAppeal.decision_reason}”` : ""}
                  </p>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
