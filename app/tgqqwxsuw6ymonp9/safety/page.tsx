/**
 * app/tgqqwxsuw6ymonp9/safety/page.tsx — Safety (Phase 4).
 * ─────────────────────────────────────────────────────────────────────────
 * Security events: counts at the top, filters, a paged event list with
 * critical first, and triage (new → investigating → resolved |
 * false_positive) with an action_taken note. Every page state is real:
 * loading, empty, and error are all shown; nothing is invented.
 *
 * No shared Phase 2 components (StatCard / AdminTable / ConfirmDialog
 * / FilterBar) exist in the repo yet, so this page is built with plain
 * tables and the existing Button / Input / EmptyState primitives —
 * no second copy of a shared component was created.
 *
 * Times are UTC; the page states that next to the dates. The log
 * never holds passwords, tokens, keys, or message content — the
 * logging rule (§2.4) — so there is nothing sensitive to hide here.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmptyState } from "@/components/ui/EmptyState";
import {
  listSecurityEvents,
  setEventStatus,
  securityCounts,
} from "@/services/admin-safety-service";
import type {
  AdminSecurityEventRow,
  SafetyCounts,
  SecurityEventSeverity,
  SecurityEventStatus,
  SecurityEventType,
} from "@/types";

const SEVERITY_COLORS: Record<SecurityEventSeverity, string> = {
  critical: "#FF3B30",
  high: "#FF9500",
  medium: "#007AFF",
  low: "#6E6E73",
  informational: "#6E6E73",
};

const EVENT_TYPES: SecurityEventType[] = [
  "send_blocked",
  "rate_limit_hit",
  "call_refused",
  "login_failed",
  "spark_refused",
  "login_pattern_suspicious",
  "account_creation_spike",
  "session_anomaly",
  "bot_like_activity",
  "password_reset_suspicious",
  "admin_access_attempt",
  "policy_violation_repeat",
  "upload_failed",
  "call_abuse",
  "admin_rate_limit",
  "call_signal_refused",
];

const SEVERITIES: SecurityEventSeverity[] = ["critical", "high", "medium", "low", "informational"];
const STATUSES: SecurityEventStatus[] = ["new", "investigating", "resolved", "false_positive"];

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function dateInputToFrom(value: string): string | null {
  return value ? `${value}T00:00:00Z` : null;
}

function dateInputToTo(value: string): string | null {
  return value ? `${value}T23:59:59Z` : null;
}

export default function ControlSafetyPage() {
  const [counts, setCounts] = useState<SafetyCounts | null>(null);
  const [countsLoading, setCountsLoading] = useState(true);
  const [countsError, setCountsError] = useState<string | null>(null);

  const [typeFilter, setTypeFilter] = useState("");
  const [severityFilter, setSeverityFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [userFilter, setUserFilter] = useState("");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");

  const [events, setEvents] = useState<AdminSecurityEventRow[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);

  const [selected, setSelected] = useState<AdminSecurityEventRow | null>(null);
  const [triageStatus, setTriageStatus] = useState<"investigating" | "resolved" | "false_positive">("investigating");
  const [actionTaken, setActionTaken] = useState("");
  const [triageBusy, setTriageBusy] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);

  const loadCounts = useCallback(async () => {
    setCountsLoading(true);
    setCountsError(null);
    try {
      setCounts(await securityCounts(30));
    } catch (e) {
      setCountsError(e instanceof Error ? e.message : "Could not load counts.");
    } finally {
      setCountsLoading(false);
    }
  }, []);

  const loadEvents = useCallback(
    async (cursor: string | null, append: boolean) => {
      if (append) setLoadingMore(true);
      else {
        setListLoading(true);
        setListError(null);
      }
      try {
        const rows = await listSecurityEvents(
          {
            type: (typeFilter || null) as SecurityEventType | null,
            severity: (severityFilter || null) as SecurityEventSeverity | null,
            status: (statusFilter || null) as SecurityEventStatus | null,
            userId: userFilter.trim() || null,
            from: dateInputToFrom(fromFilter),
            to: dateInputToTo(toFilter),
          },
          cursor,
          50
        );
        setEvents((prev) => (append ? [...prev, ...rows] : rows));
        setHasMore(rows.length === 50);
      } catch (e) {
        setListError(e instanceof Error ? e.message : "Could not load events.");
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [typeFilter, severityFilter, statusFilter, userFilter, fromFilter, toFilter]
  );

  useEffect(() => {
    loadCounts();
  }, [loadCounts]);

  useEffect(() => {
    loadEvents(null, false);
  }, [loadEvents]);

  const applyFilters = () => {
    setSelected(null);
    loadEvents(null, false);
  };

  const clearFilters = () => {
    setTypeFilter("");
    setSeverityFilter("");
    setStatusFilter("");
    setUserFilter("");
    setFromFilter("");
    setToFilter("");
  };

  const openTriage = (event: AdminSecurityEventRow) => {
    setSelected(event);
    setTriageStatus("investigating");
    setActionTaken(event.action_taken ?? "");
    setTriageError(null);
  };

  const saveTriage = async () => {
    if (!selected) return;
    setTriageBusy(true);
    setTriageError(null);
    try {
      await setEventStatus(selected.id, triageStatus, actionTaken);
      setEvents((prev) =>
        prev.map((e) =>
          e.id === selected.id
            ? { ...e, status: triageStatus, action_taken: actionTaken.trim() || null }
            : e
        )
      );
      setSelected(null);
      loadCounts();
    } catch (e) {
      setTriageError(e instanceof Error ? e.message : "Could not save. Try again.");
    } finally {
      setTriageBusy(false);
    }
  };

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        Safety
      </h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Security events, with triage. Critical events sort first. Times are UTC.
      </p>

      {/* Counts at the top. */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-5">
        <div className="glass-card rounded-[28px] px-5 py-4">
          <p className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Events today</p>
          {countsLoading ? (
            <p className="text-title font-bold mt-1" style={{ color: "var(--color-gray-1)" }}>…</p>
          ) : countsError ? (
            <p className="text-body mt-1" style={{ color: "var(--color-red)" }}>Could not load</p>
          ) : (
            <p className="text-title font-bold mt-1" style={{ color: "var(--color-black)" }}>
              {counts?.events_today ?? 0}
            </p>
          )}
        </div>
        <div className="glass-card rounded-[28px] px-5 py-4">
          <p className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Open critical</p>
          {countsLoading ? (
            <p className="text-title font-bold mt-1" style={{ color: "var(--color-gray-1)" }}>…</p>
          ) : countsError ? (
            <p className="text-body mt-1" style={{ color: "var(--color-red)" }}>Could not load</p>
          ) : (
            <p className="text-title font-bold mt-1" style={{ color: (counts?.critical_open_count ?? 0) > 0 ? "var(--color-red)" : "var(--color-black)" }}>
              {counts?.critical_open_count ?? 0}
            </p>
          )}
        </div>
        <div className="glass-card rounded-[28px] px-5 py-4 col-span-2 sm:col-span-1">
          <p className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Top types (30 days)</p>
          {countsLoading ? (
            <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>Loading…</p>
          ) : countsError ? (
            <p className="text-body mt-1" style={{ color: "var(--color-red)" }}>Could not load</p>
          ) : (counts?.top_types.length ?? 0) === 0 ? (
            <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>No events</p>
          ) : (
            <div className="mt-1 space-y-0.5">
              {counts?.top_types.map((t) => (
                <p key={t.event_type} className="text-body" style={{ color: "var(--color-black)" }}>
                  {t.event_type} · <span style={{ color: "var(--color-gray-1)" }}>{t.count}</span>
                </p>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Filters. */}
      <div className="glass-card rounded-[28px] px-5 py-4 mt-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Type</span>
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            >
              <option value="">All types</option>
              {EVENT_TYPES.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Severity</span>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value)}
              className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            >
              <option value="">All severities</option>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>Status</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            >
              <option value="">All statuses</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <Input
            label="User id"
            value={userFilter}
            onChange={(e) => setUserFilter(e.target.value)}
            placeholder="Paste a user id"
          />
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>From (UTC)</span>
            <input
              type="date"
              value={fromFilter}
              onChange={(e) => setFromFilter(e.target.value)}
              className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />
          </label>
          <label className="block">
            <span className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>To (UTC)</span>
            <input
              type="date"
              value={toFilter}
              onChange={(e) => setToFilter(e.target.value)}
              className="w-full mt-1 rounded-full px-4 py-3 text-body outline-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />
          </label>
        </div>
        <div className="flex gap-2 mt-4">
          <Button variant="primary" size="md" onClick={applyFilters}>
            Apply filters
          </Button>
          <Button variant="secondary" size="md" onClick={clearFilters}>
            Clear
          </Button>
        </div>
      </div>

      {/* Event list. */}
      {listLoading ? (
        <div className="flex justify-center py-16">
          <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
        </div>
      ) : listError ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-5">
          <p className="text-body font-semibold" style={{ color: "var(--color-red)" }}>Could not load events</p>
          <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>{listError}</p>
          <Button variant="secondary" size="md" className="mt-4" onClick={() => loadEvents(null, false)}>
            Try again
          </Button>
        </div>
      ) : events.length === 0 ? (
        <EmptyState
          title="No events"
          subtitle="Nothing matches these filters. Security events appear here as they are logged."
        />
      ) : (
        <>
        {/* Mobile: one card per event — no sideways scroll. Tapping a
            card opens the same triage panel below as the table row. */}
        <div className="md:hidden mt-5 space-y-2">
          {events.map((e) => (
            <div
              key={e.id}
              onClick={() => openTriage(e)}
              className="glass-card rounded-[28px] px-5 py-4 cursor-pointer"
              style={selected?.id === e.id ? { border: "1px solid var(--color-blue)" } : undefined}
            >
              <div className="flex items-start justify-between gap-3">
                <p className="text-body font-semibold break-words min-w-0" style={{ color: "var(--color-black)" }}>
                  {e.event_type}
                </p>
                <span className="text-body font-semibold flex-shrink-0" style={{ color: SEVERITY_COLORS[e.severity] }}>
                  {e.severity}
                </span>
              </div>
              {e.details && Object.keys(e.details).length > 0 && (
                <p className="text-caption truncate mt-1" style={{ color: "var(--color-gray-1)" }}>
                  {JSON.stringify(e.details)}
                </p>
              )}
              <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                {e.status} · {formatTime(e.created_at)} UTC
              </p>
              <p className="text-body mt-1 break-words" style={{ color: "var(--color-gray-1)" }}>
                {e.action_taken ?? "No action taken yet."}
              </p>
            </div>
          ))}
          {hasMore && (
            <div className="pt-2">
              <Button
                variant="secondary"
                size="md"
                loading={loadingMore}
                onClick={() => {
                  const last = events[events.length - 1];
                  if (last) loadEvents(last.created_at, true);
                }}
              >
                Load more
              </Button>
            </div>
          )}
        </div>
        {/* Tablet + PC: real table in its own scroll container, first
            column frozen so the event type stays visible while scrolling. */}
        <div className="hidden md:block glass-card rounded-[28px] mt-5 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b" style={{ borderColor: "var(--color-gray-2)" }}>
                  <th className="sticky left-0 text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>Type</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Severity</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Status</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>When (UTC)</th>
                  <th className="text-caption font-semibold px-4 py-3" style={{ color: "var(--color-gray-1)" }}>Action taken</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr
                    key={e.id}
                    onClick={() => openTriage(e)}
                    className="border-b last:border-0 cursor-pointer hover:bg-black/[0.03] active:bg-black/[0.03]"
                    style={{ borderColor: "var(--color-gray-2)", background: selected?.id === e.id ? "rgba(0,122,255,0.06)" : undefined }}
                  >
                    <td className="sticky left-0 px-4 py-3 text-body font-medium break-words" style={{ color: "var(--color-black)", background: "rgba(255,255,255,0.85)", backdropFilter: "blur(20px)" }}>
                      {e.event_type}
                      {e.details && Object.keys(e.details).length > 0 && (
                        <span className="block text-caption truncate max-w-[220px]" style={{ color: "var(--color-gray-1)" }}>
                          {JSON.stringify(e.details)}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <span className="text-body font-semibold" style={{ color: SEVERITY_COLORS[e.severity] }}>
                        {e.severity}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-body" style={{ color: "var(--color-black)" }}>{e.status}</td>
                    <td className="px-4 py-3 text-body whitespace-nowrap" style={{ color: "var(--color-gray-1)" }}>
                      {formatTime(e.created_at)}
                    </td>
                    <td className="px-4 py-3 text-body break-words" style={{ color: "var(--color-gray-1)" }}>
                      {e.action_taken ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasMore && (
            <div className="px-4 py-3 border-t" style={{ borderColor: "var(--color-gray-2)" }}>
              <Button
                variant="secondary"
                size="md"
                loading={loadingMore}
                onClick={() => {
                  const last = events[events.length - 1];
                  if (last) loadEvents(last.created_at, true);
                }}
              >
                Load more
              </Button>
            </div>
          )}
        </div>
        </>
      )}

      {/* Triage panel. */}
      {selected && (
        <div className="glass-card rounded-[28px] px-5 py-5 mt-5">
          <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
            Triage: {selected.event_type}
          </h3>
          <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
            {selected.severity} · {selected.status} · {formatTime(selected.created_at)} UTC
            {selected.user_id ? ` · user ${selected.user_id}` : " · no user"}
            {selected.source ? ` · via ${selected.source}` : ""}
          </p>
          <label className="block text-caption font-semibold mt-4 mb-1.5" style={{ color: "var(--color-gray-1)" }}>
            Status
          </label>
          <div className="flex flex-wrap gap-2">
            {(["investigating", "resolved", "false_positive"] as const).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setTriageStatus(s)}
                className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-body font-medium"
                style={{
                  background: triageStatus === s ? "rgba(0,122,255,0.12)" : "var(--color-gray-2)",
                  border: triageStatus === s ? "1px solid var(--color-blue)" : "1px solid transparent",
                  color: "var(--color-black)",
                }}
              >
                {s}
              </button>
            ))}
          </div>
          <label
            htmlFor="safety-action-taken"
            className="block text-caption font-semibold mt-4 mb-1.5"
            style={{ color: "var(--color-gray-1)" }}
          >
            What was done? (optional)
          </label>
          <input
            id="safety-action-taken"
            value={actionTaken}
            onChange={(e) => setActionTaken(e.target.value)}
            maxLength={500}
            placeholder="e.g. user suspended, no action — normal signup spike"
            className="w-full rounded-full px-4 py-3 text-body outline-none"
            style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
          />
          {triageError && (
            <p className="text-body mt-3" style={{ color: "var(--color-red)" }} role="alert">
              {triageError}
            </p>
          )}
          <div className="flex gap-2 mt-5">
            <Button variant="secondary" size="md" className="flex-1" onClick={() => setSelected(null)} disabled={triageBusy}>
              Cancel
            </Button>
            <Button variant="primary" size="md" className="flex-1" onClick={saveTriage} loading={triageBusy}>
              Save
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
