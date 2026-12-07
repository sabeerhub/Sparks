/**
 * app/tgqqwxsuw6ymonp9/audit/page.tsx — Audit Log (Phase 5, migration 0043).
 *
 * Reads the append-only admin_actions log through admin_list_audit_log
 * (owner only, paged, filtered by admin / action / target / date).
 * READ-ONLY: there is no edit or delete UI of any kind — the log has
 * no edit/delete path in the RPCs either. Rows are kept for 2 years
 * (INV-3, approved 2026-12-07); the retention job is the only deleter.
 *
 * NOTE: the shared components the task names (StatCard, AdminTable,
 * ConfirmDialog, FilterBar) do not exist in the repo yet — the Phase 2
 * worker has not created them — so this page is built with plain
 * <table>/button markup, as instructed, and no second copy of a shared
 * component is created here.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { listAuditLog, type AdminActionRow } from "@/services/admin-audit-service";

const PAGE_SIZE = 20;

function formatTime(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortId(id: string | null): string {
  if (!id) return "—";
  return `${id.slice(0, 8)}…`;
}

export default function ControlAuditPage() {
  const [adminId, setAdminId] = useState("");
  const [action, setAction] = useState("");
  const [targetUserId, setTargetUserId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rows, setRows] = useState<AdminActionRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (reset: boolean) => {
      if (reset) {
        setLoading(true);
      } else {
        setLoadingMore(true);
      }
      setError(null);
      try {
        const page = await listAuditLog({
          adminId: adminId.trim() || undefined,
          action: action.trim() || undefined,
          targetUserId: targetUserId.trim() || undefined,
          from: from ? new Date(from).toISOString() : undefined,
          to: to ? new Date(to).toISOString() : undefined,
          cursor: reset ? undefined : cursor ?? undefined,
          limit: PAGE_SIZE,
        });
        setRows((prev) => (reset ? page : [...prev, ...page]));
        setHasMore(page.length === PAGE_SIZE);
        const last = page[page.length - 1];
        setCursor(last ? last.created_at : null);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load the audit log.");
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [adminId, action, targetUserId, from, to, cursor]
  );

  // First load.
  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applyFilters() {
    setCursor(null);
    load(true);
  }

  function clearFilters() {
    setAdminId("");
    setAction("");
    setTargetUserId("");
    setFrom("");
    setTo("");
    setCursor(null);
    setLoading(true);
    setError(null);
    listAuditLog({ limit: PAGE_SIZE })
      .then((page) => {
        setRows(page);
        setHasMore(page.length === PAGE_SIZE);
        const last = page[page.length - 1];
        setCursor(last ? last.created_at : null);
      })
      .catch((err: unknown) => {
        setError(err instanceof Error ? err.message : "Could not load the audit log.");
      })
      .finally(() => setLoading(false));
  }

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        Audit Log
      </h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Every admin action, who did it and when. Read-only — the log is
        append-only and kept for 2 years. No row can be edited or deleted
        from here.
      </p>

      {/* Filters. */}
      <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-3">
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
              Admin user id
            </span>
            <input
              value={adminId}
              onChange={(e) => setAdminId(e.target.value)}
              placeholder="Filter by admin"
              className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />
          </label>
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
              Action
            </span>
            <input
              value={action}
              onChange={(e) => setAction(e.target.value)}
              placeholder="e.g. setting_change, ban, verify_grant"
              className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />
          </label>
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
              Target user id
            </span>
            <input
              value={targetUserId}
              onChange={(e) => setTargetUserId(e.target.value)}
              placeholder="Filter by target user"
              className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                From
              </span>
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                To
              </span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
          </div>
        </div>
        <div className="flex gap-2">
          <button
            onClick={applyFilters}
            className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold text-white"
            style={{ background: "var(--color-blue)" }}
          >
            Apply filters
          </button>
          <button
            onClick={clearFilters}
            className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold"
            style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
          >
            Clear
          </button>
        </div>
      </div>

      {/* Results. */}
      {loading ? (
        <p className="text-body py-12 text-center" style={{ color: "var(--color-gray-1)" }}>
          Loading…
        </p>
      ) : error ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <p className="text-body font-medium" style={{ color: "#FF3B30" }}>
            {error}
          </p>
          <button
            onClick={() => load(true)}
            className="pressable mt-3 px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold"
            style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
          >
            Try again
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>
            No actions match these filters.
          </p>
          <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
            Try widening the date range or clearing a filter.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile: one card per action — no sideways scroll. */}
          <div className="md:hidden mt-4 space-y-2">
            {rows.map((row) => (
              <div key={row.id} className="glass-card rounded-[28px] px-5 py-4">
                <p className="text-body font-semibold break-words" style={{ color: "var(--color-black)" }}>
                  {row.action}
                </p>
                <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                  {formatTime(row.created_at)} · by {shortId(row.admin_id)}
                </p>
                <div className="mt-2 space-y-1">
                  <p className="text-body break-words" style={{ color: "var(--color-black)" }}>
                    <span className="font-semibold">Target: </span>
                    {row.target_resource ?? shortId(row.target_user_id)}
                  </p>
                  <p className="text-body break-words" style={{ color: "var(--color-gray-1)" }}>
                    <span className="font-semibold">Reason: </span>
                    {row.reason ?? "—"}
                  </p>
                </div>
                {row.previous_state == null && row.new_state == null ? null : (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-body" style={{ color: "var(--color-blue)" }}>
                      Show change
                    </summary>
                    <pre className="text-caption mt-2 whitespace-pre-wrap break-words">
                      {row.previous_state != null
                        ? `Before: ${JSON.stringify(row.previous_state, null, 2)}\n`
                        : ""}
                      {row.new_state != null
                        ? `After: ${JSON.stringify(row.new_state, null, 2)}`
                        : ""}
                    </pre>
                  </details>
                )}
              </div>
            ))}
          </div>
          <div className="hidden md:block glass-card rounded-[28px] mt-4 overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr style={{ borderBottom: "1px solid var(--color-gray-3)" }}>
                  <th className="sticky left-0 text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>Time</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Admin</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Action</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Target</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Reason</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Change</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="hover:bg-black/[0.03]" style={{ borderBottom: "1px solid var(--color-gray-2)" }}>
                    <td className="sticky left-0 text-body px-4 py-3 whitespace-nowrap align-top" style={{ color: "var(--color-black)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>
                      {formatTime(row.created_at)}
                    </td>
                    <td className="text-body px-4 py-3 align-top" style={{ color: "var(--color-black)" }}>
                      {shortId(row.admin_id)}
                    </td>
                    <td className="text-body px-4 py-3 font-medium align-top" style={{ color: "var(--color-black)" }}>
                      {row.action}
                    </td>
                    <td className="text-body px-4 py-3 align-top" style={{ color: "var(--color-black)" }}>
                      {row.target_resource ?? shortId(row.target_user_id)}
                    </td>
                    <td className="text-body px-4 py-3 align-top break-words" style={{ color: "var(--color-gray-1)" }}>
                      {row.reason ?? "—"}
                    </td>
                    <td className="text-body px-4 py-3 align-top" style={{ color: "var(--color-gray-1)" }}>
                      {row.previous_state == null && row.new_state == null ? (
                        "—"
                      ) : (
                        <details>
                          <summary className="cursor-pointer" style={{ color: "var(--color-blue)" }}>
                            Show change
                          </summary>
                          <pre className="text-caption mt-2 whitespace-pre-wrap break-words">
                            {row.previous_state != null
                              ? `Before: ${JSON.stringify(row.previous_state, null, 2)}\n`
                              : ""}
                            {row.new_state != null
                              ? `After: ${JSON.stringify(row.new_state, null, 2)}`
                              : ""}
                          </pre>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div className="mt-4 text-center">
              <button
                onClick={() => load(false)}
                disabled={loadingMore}
                className="pressable px-5 py-2.5 min-h-[44px] rounded-full text-body font-semibold disabled:opacity-50"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              >
                {loadingMore ? "Loading…" : "Load more"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
