/**
 * app/tgqqwxsuw6ymonp9/page.tsx — Overview (Phase 2).
 * ─────────────────────────────────────────────────────────────────────────
 * One screen answering "how is Sparks doing?" with numbers the server
 * counted — the page never reads raw tables and never computes counts
 * in the browser. Every metric that cannot be measured shows
 * "Unavailable", never zero and never an estimate. All dates use
 * Africa/Lagos, stated next to the dates.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { StatCard } from "@/components/control/StatCard";
import { ChartBars } from "@/components/control/ChartBars";
import { AdminTable } from "@/components/control/AdminTable";
import { Button } from "@/components/ui/Button";
import {
  ADMIN_TIMEZONE,
  buildAdminOverviewCsv,
  downloadTextFile,
  getAdminHealthCheck,
  getAdminHomeCounts,
  getAdminSignupsByDay,
  getAdminStorageStats,
  getAdminTotalSparkPoints,
  type AdminHealthCheck,
  type AdminHomeCounts,
  type AdminSignupDay,
  type AdminStorageStats,
} from "@/services/admin-users-service";

function formatNumber(value: number): string {
  return value.toLocaleString(undefined);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDayLabel(isoDay: string): string {
  const date = new Date(`${isoDay}T12:00:00`);
  if (Number.isNaN(date.getTime())) return isoDay;
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ControlOverviewPage() {
  const [counts, setCounts] = useState<AdminHomeCounts | null>(null);
  const [days, setDays] = useState<AdminSignupDay[]>([]);
  const [storage, setStorage] = useState<AdminStorageStats | null>(null);
  const [health, setHealth] = useState<AdminHealthCheck | null>(null);
  // Migration 0050 — total Sparks in circulation; null = unreadable.
  const [totalSparkPoints, setTotalSparkPoints] = useState<number | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        loadedCounts,
        loadedDays,
        loadedStorage,
        loadedHealth,
        loadedSparkPoints,
      ] = await Promise.all([
        getAdminHomeCounts(),
        getAdminSignupsByDay(30),
        getAdminStorageStats(),
        getAdminHealthCheck(),
        getAdminTotalSparkPoints(),
      ]);
      setCounts(loadedCounts);
      setDays(loadedDays);
      setStorage(loadedStorage);
      setHealth(loadedHealth);
      setTotalSparkPoints(loadedSparkPoints);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't load the overview. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const exportCsv = () => {
    if (!counts) return;
    const csv = buildAdminOverviewCsv(counts, days);
    const today = new Date().toISOString().split("T")[0];
    downloadTextFile(`sparks-overview-${today}.csv`, csv, "text/csv");
  };

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex-1 min-w-[200px]">
          <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
            Overview
          </h2>
          <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
            How Sparks is doing. All dates use {ADMIN_TIMEZONE}.
          </p>
        </div>
        <Button
          variant="secondary"
          size="md"
          onClick={exportCsv}
          disabled={!counts}
        >
          Export CSV
        </Button>
      </div>

      {loading ? (
        <div className="mt-6" aria-label="Loading overview">
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="glass-card rounded-[28px] px-5 py-4 animate-pulse"
                aria-hidden="true"
              >
                <div className="h-3 rounded-full w-2/3" style={{ background: "var(--color-gray-3)" }} />
                <div className="h-6 rounded-full w-1/2 mt-3" style={{ background: "var(--color-gray-3)" }} />
              </div>
            ))}
          </div>
          <div
            className="glass-card rounded-[28px] px-5 py-6 mt-6 h-[220px] animate-pulse"
            aria-hidden="true"
          />
          <div
            className="glass-card rounded-[28px] px-5 py-6 mt-6 h-[140px] animate-pulse"
            aria-hidden="true"
          />
        </div>
      ) : error ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <p className="text-body font-medium" style={{ color: "var(--color-red)" }}>
            {error}
          </p>
          <div className="mt-4">
            <Button variant="secondary" size="md" onClick={load}>
              Try again
            </Button>
          </div>
        </div>
      ) : counts ? (
        <>
          {/* Stats are grouped under plain headings so the page reads
              as short sections instead of one long 2-column wall on a
              phone. Every number below is still the same server count. */}
          <h3 className="text-caption font-semibold mt-6" style={{ color: "var(--color-gray-1)" }}>
            Users
          </h3>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-2">
            <StatCard label="Total users" value={formatNumber(counts.total_users)} />
            <StatCard
              label="New users today"
              value={formatNumber(counts.new_today)}
              sub={ADMIN_TIMEZONE}
            />
            <StatCard
              label="New users, last 7 days"
              value={formatNumber(counts.new_week)}
              sub={ADMIN_TIMEZONE}
            />
            <StatCard
              label="New users, last 30 days"
              value={formatNumber(counts.new_month)}
              sub={ADMIN_TIMEZONE}
            />
          </div>

          <h3 className="text-caption font-semibold mt-6" style={{ color: "var(--color-gray-1)" }}>
            Messages &amp; calls
          </h3>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-2">
            <StatCard label="Messages total" value={formatNumber(counts.messages_total)} />
            <StatCard
              label="Messages today"
              value={formatNumber(counts.messages_today)}
              sub={ADMIN_TIMEZONE}
            />
            <StatCard label="Calls total" value={formatNumber(counts.calls_total)} />
            <StatCard
              label="Calls today"
              value={formatNumber(counts.calls_today)}
              sub={ADMIN_TIMEZONE}
            />
            <StatCard
              label="Call answered rate"
              value={
                counts.calls_answered_rate === null
                  ? "Unavailable"
                  : `${Math.round(counts.calls_answered_rate * 100)}%`
              }
              sub="Accepted / answered, declined or missed"
            />
          </div>

          <h3 className="text-caption font-semibold mt-6" style={{ color: "var(--color-gray-1)" }}>
            Activity &amp; accounts
          </h3>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-2">
            <StatCard label="Daily active users" value={formatNumber(counts.dau)} />
            <StatCard label="Weekly active users" value={formatNumber(counts.wau)} />
            <StatCard label="Monthly active users" value={formatNumber(counts.mau)} />
            <StatCard label="Suspended accounts" value={formatNumber(counts.suspended_count)} />
            <StatCard label="Banned accounts" value={formatNumber(counts.banned_count)} />
          </div>

          {/* COORDINATOR FIX (2026-12-07): queue counts from admin_home_counts
              (Phase 5, 0043). The service returns them but the page never
              rendered them — the owner could not see the queues at a glance.
              Shown only when the numbers exist (they do once 0043 runs). */}
          {(typeof counts.pending_verifications === "number" ||
            typeof counts.pending_reports === "number" ||
            typeof counts.critical_events === "number") && (
            <>
              <h3 className="text-caption font-semibold mt-6" style={{ color: "var(--color-gray-1)" }}>
                Queues
              </h3>
              <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-2">
            {typeof counts.pending_verifications === "number" && (
              <StatCard
                label="Pending verifications"
                value={formatNumber(counts.pending_verifications)}
              />
            )}
            {typeof counts.pending_reports === "number" && (
              <StatCard label="Pending reports" value={formatNumber(counts.pending_reports)} />
            )}
            {typeof counts.critical_events === "number" && (
              <StatCard label="Critical events today" value={formatNumber(counts.critical_events)} />
            )}
              </div>
            </>
          )}

          <h3 className="text-caption font-semibold mt-6" style={{ color: "var(--color-gray-1)" }}>
            Storage &amp; system
          </h3>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-2">
            <StatCard label="Storage used" value={formatBytes(counts.storage_bytes)} sub="Chat media + avatars" />
            <StatCard
              label="Online now"
              value="Unavailable"
              sub="Presence is not measured server-side"
            />
            <StatCard
              label="Spark points"
              value={
                totalSparkPoints === null
                  ? "Unavailable"
                  : formatNumber(totalSparkPoints)
              }
              sub={
                totalSparkPoints === null
                  ? "Couldn't load the total"
                  : "Total Sparks in circulation"
              }
            />
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-6">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Signups, last 30 days
            </h3>
            <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
              New accounts per day ({ADMIN_TIMEZONE}). Bars show signups; active users
              are counted from server-observed actions only.
            </p>
            <div className="mt-4">
              <ChartBars
                data={days.map((d) => ({ label: formatDayLabel(d.day), value: d.signups }))}
              />
            </div>
          </div>

          {storage ? (
            <div className="glass-card rounded-[28px] px-5 py-6 mt-6">
              <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
                Storage
              </h3>
              <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
                {formatBytes(storage.total_bytes)} in {formatNumber(storage.file_count)} files.
                Chat media: {formatBytes(storage.chat_media_bytes)} (
                {formatNumber(storage.chat_media_files)} files). Avatars:{" "}
                {formatBytes(storage.avatars_bytes)} ({formatNumber(storage.avatars_files)}{" "}
                files).
              </p>
              <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                Bandwidth is not measured in the app — see the Vercel and Supabase
                dashboards.
              </p>
              {storage.largest_chats.length > 0 ? (
                <div className="mt-4">
                  <AdminTable
                    columns={["Chat", "Files", "Size"]}
                    rows={storage.largest_chats.map((chat) => [
                      chat.chat_id.slice(0, 8),
                      formatNumber(chat.files),
                      formatBytes(chat.bytes),
                    ])}
                    emptyText="No stored files yet."
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {health ? (
            <div className="glass-card rounded-[28px] px-5 py-6 mt-6">
              <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
                System health
              </h3>
              <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
                Database: {health.db_ok ? "Reachable" : "Unreachable"}. Check took{" "}
                {health.select_1_ms} ms, profiles count took {health.profiles_count_ms} ms.
                Checked {formatDateTime(health.checked_at)}.
              </p>
              <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                Realtime health and API error counts cannot be measured from inside
                the app — both show as unavailable.
              </p>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
