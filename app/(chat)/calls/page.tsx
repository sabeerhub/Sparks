"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { PhoneIncoming, PhoneOutgoing, PhoneMissed, Search } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { Avatar } from "@/components/ui/Avatar";
import { fetchCallHistory, type CallHistoryItem } from "@/services/call-service";
import { useCallActions } from "@/components/call/CallProvider";
import { formatChatListTime, formatDayLabel } from "@/utils/helpers";

function formatCallDuration(item: CallHistoryItem): string {
  if (!item.answered_at || !item.ended_at) return "";
  const seconds = Math.max(0, Math.round((new Date(item.ended_at).getTime() - new Date(item.answered_at).getTime()) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m} min ${s} sec` : `${s} sec`;
}

function callLabel(item: CallHistoryItem): string {
  const typeWord = item.call_type === "video" ? "Video" : "Voice";
  if (item.status === "missed") return `Missed ${typeWord.toLowerCase()} call`;
  if (item.status === "declined") return item.isOutgoing ? "Declined" : "Declined call";
  const duration = formatCallDuration(item);
  if (item.status === "ended" || item.status === "accepted") return duration ? `${duration} · ${typeWord}` : `${typeWord} call`;
  return `${typeWord} call`;
}

function RowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-4 animate-pulse">
      <div className="w-12 h-12 rounded-full flex-shrink-0" style={{ background: "var(--color-gray-3)" }} />
      <div className="flex-1 space-y-2">
        <div className="h-4 w-28 rounded-full" style={{ background: "var(--color-gray-3)" }} />
        <div className="h-3 w-20 rounded-full" style={{ background: "var(--color-gray-3)" }} />
      </div>
    </div>
  );
}

/**
 * Calm empty state: two short lines, no card, no logo, no illustration.
 * Same pattern as Activity — the old page showed a frosted glass card
 * with the animated wordmark.
 */
function PlainEmptyState({
  title,
  subtitle,
  actionLabel,
  onAction,
}: {
  title: string;
  subtitle: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex flex-col items-center px-8 pt-20 pb-8 text-center">
      <p className="text-body font-semibold mb-1">{title}</p>
      <p className="text-body" style={{ color: "var(--color-gray-1)" }}>{subtitle}</p>
      {actionLabel && onAction && (
        <button onClick={onAction} className="pressable mt-4 text-body font-medium" style={{ color: "var(--color-blue)" }}>
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export default function CallsPage() {
  const router = useRouter();
  const [history, setHistory] = useState<CallHistoryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [filter, setFilter] = useState<"all" | "missed">("all");
  const [query, setQuery] = useState("");
  const { placeCall } = useCallActions();

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      setHistory(await fetchCallHistory(50));
    } catch {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Filter + search + date grouping. Direction icons are real
  // (PhoneIncoming / PhoneOutgoing / PhoneMissed); the whole row calls
  // back — that is the row's job. The trailing icon is part of the
  // same real action, not a second control.
  const filtered = history
    .filter((item) => (filter === "missed" ? item.status === "missed" : true))
    .filter((item) => item.otherUserName.toLowerCase().includes(query.trim().toLowerCase()));
  const missedCount = history.filter((item) => item.status === "missed").length;
  const groups: { label: string; items: CallHistoryItem[] }[] = [];
  filtered.forEach((item) => {
    const label = formatDayLabel(item.started_at);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  });

  return (
    <div className="h-full w-full" style={{ background: "var(--color-background)" }}>
      <div className="flex flex-col h-full">
        <StatusBar />

        <div className="px-4 pt-4 pb-3" style={{ borderBottom: "1px solid var(--hairline)" }}>
          <div className="mx-auto w-full max-w-[720px]">
            <h1 className="text-title font-bold">Calls</h1>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pt-4 pb-24">
          <div className="mx-auto w-full max-w-[720px]">
            {loading && (
              <div>
                <RowSkeleton /><RowSkeleton /><RowSkeleton /><RowSkeleton /><RowSkeleton />
              </div>
            )}

            {!loading && loadError && (
              <PlainEmptyState
                title="Couldn't load calls"
                subtitle="Check your connection and try again."
                actionLabel="Try again"
                onAction={load}
              />
            )}

            {!loading && !loadError && history.length === 0 && (
              <PlainEmptyState
                title="No calls yet"
                subtitle="Calls you make or receive will show up here."
                actionLabel="Find people to call"
                onAction={() => router.push("/search")}
              />
            )}

            {!loading && !loadError && history.length > 0 && (
              <div>
                <div className="flex items-center gap-2 rounded-full px-4 py-2.5 mb-3" style={{ background: "var(--color-gray-2)" }}>
                  <Search size={16} color="var(--color-gray-1)" strokeWidth={2} />
                  <input
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search calls"
                    aria-label="Search calls"
                    className="flex-1 outline-none text-body bg-transparent"
                  />
                </div>
                <div className="flex gap-1 rounded-full p-1 mb-4" style={{ background: "var(--color-gray-2)" }}>
                  {([
                    { key: "all" as const, label: "All", count: history.length },
                    { key: "missed" as const, label: "Missed", count: missedCount },
                  ]).map(({ key, label, count }) => {
                    const active = filter === key;
                    return (
                      <button
                        key={key}
                        onClick={() => setFilter(key)}
                        aria-pressed={active}
                        className="pressable flex flex-1 items-center justify-center gap-1.5 px-3 py-2.5 min-h-11 rounded-full text-body font-medium flex-shrink-0"
                        style={active ? { background: "var(--color-surface)", color: "var(--color-black)", boxShadow: "var(--shadow-sm)" } : { background: "transparent", color: "var(--color-gray-1)" }}
                      >
                        {label}
                        {count > 0 && (
                          <span className="text-caption font-semibold">{count}</span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {filtered.length === 0 ? (
                  <PlainEmptyState
                    title={query ? `No calls matching "${query.trim()}"` : "No missed calls"}
                    subtitle={query ? "Try a different search" : "Missed calls will show up here."}
                  />
                ) : (
                  groups.map((group) => (
                    <div key={group.label} className="mb-5">
                      <p className="text-caption font-semibold uppercase tracking-wide px-1 pb-2" style={{ color: "var(--color-gray-1)" }}>
                        {group.label}
                      </p>
                      <div className="divide-y divide-[var(--hairline)]">
                        {group.items.map((item) => {
                          const missed = item.status === "missed";
                          const DirectionIcon = missed ? PhoneMissed : item.isOutgoing ? PhoneOutgoing : PhoneIncoming;
                          return (
                            <button
                              key={item.id}
                              onClick={() => placeCall(item.otherUserId, item.otherUserName, item.otherUserAvatar, item.call_type, { isVerified: item.otherUserVerified, isBusinessVerified: item.otherUserBusinessVerified })}
                              aria-label={`Call ${item.otherUserName} back`}
                              className="w-full flex items-center gap-3 px-1 py-3.5 text-left active:scale-[0.99] transition-transform duration-200"
                            >
                              <Avatar name={item.otherUserName} src={item.otherUserAvatar} size={48} />
                              <div className="flex-1 min-w-0">
                                <p className="font-semibold text-body truncate" style={{ color: missed ? "var(--color-red)" : "var(--color-black)" }}>
                                  {item.otherUserName}
                                </p>
                                <p className="text-subhead flex items-center gap-1.5 mt-0.5" style={{ color: missed ? "var(--color-red)" : "var(--color-gray-1)" }}>
                                  <DirectionIcon size={14} strokeWidth={2} />
                                  <span className="truncate">{callLabel(item)}</span>
                                  <span aria-hidden>·</span>
                                  <span className="flex-shrink-0">{formatChatListTime(item.started_at)}</span>
                                </p>
                              </div>
                              <span className="text-body font-semibold flex-shrink-0" style={{ color: "var(--color-blue)" }}>
                                {item.isOutgoing ? "Call again" : "Call back"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="md:hidden">
          <BottomNav />
        </div>
      </div>
    </div>
  );
}
