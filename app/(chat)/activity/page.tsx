"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  MessageCircle,
  UserPlus,
  UserCheck,
  BadgeCheck,
  AtSign,
  ShieldCheck,
  AlertTriangle,
  Flag,
  Scale,
  User,
  X,
} from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { Avatar } from "@/components/ui/Avatar";
import {
  getIncomingRequests,
  getOutgoingRequests,
  respondToSparkRequest,
} from "@/services/spark-service";
import {
  fetchNotifications,
  markNotificationRead,
  markAllNotificationsRead,
  deleteNotification,
} from "@/services/notification-service";
import { createClient } from "@/lib/supabase";
import { formatLastSeen } from "@/utils/helpers";
import type { SparkRequestWithProfile, AppNotification } from "@/types";

const supabase = createClient();

type Tab = "notifications" | "incoming" | "outgoing";

function RowSkeleton() {
  return (
    <div className="flex items-center gap-3 px-4 py-4 animate-pulse">
      <div className="w-12 h-12 rounded-full flex-shrink-0" style={{ background: "var(--color-gray-3)" }} />
      <div className="flex-1 space-y-2">
        <div className="h-4 w-28 rounded-full" style={{ background: "var(--color-gray-3)" }} />
        <div className="h-3 w-16 rounded-full" style={{ background: "var(--color-gray-3)" }} />
      </div>
    </div>
  );
}

/**
 * Instagram-style: one neutral treatment, but a DIFFERENT shape per
 * type, so each kind of activity is recognisable at a glance. Single
 * colour only (ink on grey) — the shape differs, the colour never
 * does. New Spark Request is a person-with-plus, an accepted request
 * is a person-with-check, a mention is an @, verification is a seal,
 * a warning is a warning mark, reports and appeals keep their own
 * marks (flag, scales).
 *
 * "message" stays as a defensive fallback only: the Activity rules
 * filter message rows out before they reach this list (new messages
 * live in Chats, missed calls live in Calls).
 */
function NotificationIcon({ type }: { type: AppNotification["type"] }) {
  const icon = (() => {
    switch (type) {
      case "message": return <MessageCircle size={20} strokeWidth={1.8} />;
      case "spark_request": return <UserPlus size={20} strokeWidth={1.8} />;
      case "spark_accepted": return <UserCheck size={20} strokeWidth={1.8} />;
      case "mention": return <AtSign size={20} strokeWidth={1.8} />;
      case "verification": return <ShieldCheck size={20} strokeWidth={1.8} />;
      case "warning": return <AlertTriangle size={20} strokeWidth={1.8} />;
      case "report_update": return <Flag size={20} strokeWidth={1.8} />;
      case "verification_update": return <BadgeCheck size={20} strokeWidth={1.8} />;
      case "appeal_update": return <Scale size={20} strokeWidth={1.8} />;
      case "account_status": return <User size={20} strokeWidth={1.8} />;
    }
  })();
  return (
    <div
      className="w-11 h-11 rounded-full flex items-center justify-center flex-shrink-0"
      style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
    >
      {icon}
    </div>
  );
}

function NotificationRow({ n, onOpen, onDelete }: { n: AppNotification; onOpen: () => void; onDelete: () => void }) {
  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <button onClick={onOpen} className="flex items-center gap-3 flex-1 min-w-0 text-left">
        <NotificationIcon type={n.type} />
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-body truncate">{n.title}</p>
          {n.body && <p className="text-caption truncate" style={{ color: "var(--color-gray-1)" }}>{n.body}</p>}
          <p className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>{formatLastSeen(n.created_at)}</p>
        </div>
        {!n.is_read && <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ background: "var(--color-blue)" }} />}
      </button>
      <button onClick={onDelete} aria-label="Delete notification" className="w-11 h-11 -mr-2 flex items-center justify-center flex-shrink-0">
        <X size={16} color="var(--color-gray-1)" strokeWidth={2} />
      </button>
    </div>
  );
}

function IncomingRow({ request, onRespond }: { request: SparkRequestWithProfile; onRespond: (id: string, accept: boolean) => void }) {
  const [loading, setLoading] = useState(false);
  const handle = async (accept: boolean) => { setLoading(true); await onRespond(request.id, accept); setLoading(false); };

  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <Avatar name={request.profile.full_name} src={request.profile.avatar_url} size={48} online={request.profile.is_online} />
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-body truncate">{request.profile.full_name}</p>
        <p className="text-caption truncate" style={{ color: "var(--color-gray-1)" }}>@{request.profile.username}</p>
        {request.message && (
          <p className="text-caption mt-0.5 italic truncate" style={{ color: "var(--color-gray-1)" }}>&quot;{request.message}&quot;</p>
        )}
      </div>
      <div className="flex gap-2 flex-shrink-0">
        <button
          onClick={() => handle(false)}
          disabled={loading}
          className="pressable px-4 py-2.5 rounded-full text-body font-medium"
          style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
        >
          Decline
        </button>
        <button
          onClick={() => handle(true)}
          disabled={loading}
          className="pressable px-4 py-2.5 rounded-full text-body font-semibold text-white"
          style={{ background: "var(--color-blue)" }}
        >
          {loading ? "…" : "Accept"}
        </button>
      </div>
    </div>
  );
}

function OutgoingRow({ request }: { request: SparkRequestWithProfile }) {
  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <Avatar name={request.profile.full_name} src={request.profile.avatar_url} size={48} online={request.profile.is_online} />
      <div className="flex-1 min-w-0">
        <p className="font-semibold text-body truncate">{request.profile.full_name}</p>
        <p className="text-caption truncate" style={{ color: "var(--color-gray-1)" }}>@{request.profile.username}</p>
        <p className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>Sent {formatLastSeen(request.created_at)}</p>
      </div>
      <span className="text-caption font-medium px-2.5 py-1 rounded-full flex-shrink-0" style={{ background: "rgba(0,122,255,0.1)", color: "var(--color-blue)" }}>
        Pending
      </span>
    </div>
  );
}

/**
 * Calm empty state: two short lines, no card, no logo, no illustration.
 * The old page showed a frosted glass card with the animated wordmark.
 */
function PlainEmptyState({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="flex flex-col items-center px-8 pt-20 pb-8 text-center">
      <p className="text-body font-semibold mb-1">{title}</p>
      <p className="text-body" style={{ color: "var(--color-gray-1)" }}>{subtitle}</p>
    </div>
  );
}

export default function ActivityPage() {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("notifications");
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [incoming, setIncoming] = useState<SparkRequestWithProfile[]>([]);
  const [outgoing, setOutgoing] = useState<SparkRequestWithProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const [notifs, inc, out] = await Promise.all([
        fetchNotifications(),
        getIncomingRequests(),
        getOutgoingRequests(),
      ]);
      setNotifications(notifs);
      setIncoming(inc);
      setOutgoing(out);
    } catch (err) {
      console.error(err);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const channel = supabase
      .channel("activity-updates")
      .on("postgres_changes", { event: "*", schema: "public", table: "spark_requests" }, () => load())
      .on("postgres_changes", { event: "*", schema: "public", table: "notifications" }, () => load())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [load]);

  const handleRespond = async (requestId: string, accept: boolean) => {
    try {
      const chatId = await respondToSparkRequest(requestId, accept);
      if (accept && chatId) {
        router.push(`/chats/${chatId}`);
      } else {
        setIncoming((prev) => prev.filter((r) => r.id !== requestId));
      }
    } catch (err) { console.error(err); }
  };

  const handleOpenNotification = async (n: AppNotification) => {
    await markNotificationRead(n.id).catch(() => {});
    setNotifications((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)));
    // Message rows never reach this list (Activity rules filter them
    // out — new messages live in Chats, missed calls live in Calls),
    // so only request rows navigate: to the other person's profile.
    if ((n.type === "spark_request" || n.type === "spark_accepted") && n.related_user_id) {
      router.push(`/profile/${n.related_user_id}`);
    }
  };

  const handleDeleteNotification = async (id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    await deleteNotification(id).catch(() => {});
  };

  const handleMarkAllRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    await markAllNotificationsRead().catch(() => {});
  };

  // No "Clear all" here, on purpose: Instagram has none on Activity
  // either. Items age out instead — read items older than 30 days
  // fade away (see the Activity rules in notification-service).
  // Single rows can still be deleted one by one.

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <div className="h-full w-full" style={{ background: "var(--color-background)" }}>
      <div className="flex flex-col h-full">
        <StatusBar />
        <div className="px-4 pt-4 pb-3" style={{ borderBottom: "1px solid var(--hairline)" }}>
          <div className="mx-auto w-full max-w-[720px]">
            <div className="flex items-center justify-between mb-4">
              <h1 className="text-title font-bold">Activity</h1>
              {tab === "notifications" && notifications.length > 0 && (
                <div className="flex items-center gap-4">
                  {unreadCount > 0 && (
                    <button onClick={handleMarkAllRead} className="pressable text-body font-medium" style={{ color: "var(--color-blue)" }}>
                      Mark all read
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="flex gap-1 rounded-full p-1" style={{ background: "var(--color-gray-2)" }}>
              {([
                { key: "notifications" as Tab, label: "Notifications", count: unreadCount },
                { key: "incoming" as Tab, label: "Received", count: incoming.length },
                { key: "outgoing" as Tab, label: "Sent", count: outgoing.length },
              ]).map(({ key, label, count }) => {
                const active = tab === key;
                return (
                  <button
                    key={key}
                    onClick={() => setTab(key)}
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
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-4 pt-2 pb-24">
          <div className="mx-auto w-full max-w-[720px]">
            {loading && (
              <div>
                <RowSkeleton /><RowSkeleton /><RowSkeleton />
              </div>
            )}

            {!loading && loadError && (
              <div className="flex flex-col items-center px-8 pt-20 pb-8 text-center">
                <p className="text-body font-semibold mb-1">Couldn&apos;t load activity</p>
                <p className="text-body" style={{ color: "var(--color-gray-1)" }}>Check your connection and try again.</p>
                <button onClick={load} className="pressable mt-4 text-body font-medium" style={{ color: "var(--color-blue)" }}>
                  Try again
                </button>
              </div>
            )}

            {!loading && !loadError && tab === "notifications" && (
              notifications.length === 0
                // Instagram-style Activity: what others did to you —
                // requests, mentions, verification and safety updates.
                // New messages live in Chats and missed calls live in
                // Calls, so neither shows up here.
                ? <PlainEmptyState title="No notifications yet" subtitle="Requests, mentions and updates from others will show up here." />
                : (
                  <div className="divide-y divide-[var(--hairline)]">
                    {notifications.map((n) => (
                      <NotificationRow key={n.id} n={n} onOpen={() => handleOpenNotification(n)} onDelete={() => handleDeleteNotification(n.id)} />
                    ))}
                  </div>
                )
            )}

            {!loading && !loadError && tab === "incoming" && (
              incoming.length === 0
                ? <PlainEmptyState title="No spark requests" subtitle="New requests will show up here." />
                : (
                  <div className="divide-y divide-[var(--hairline)]">
                    {incoming.map((r) => (
                      <IncomingRow key={r.id} request={r} onRespond={handleRespond} />
                    ))}
                  </div>
                )
            )}

            {!loading && !loadError && tab === "outgoing" && (
              outgoing.length === 0
                ? <PlainEmptyState title="No pending requests" subtitle="Requests you send will show up here." />
                : (
                  <div className="divide-y divide-[var(--hairline)]">
                    {outgoing.map((r) => (
                      <OutgoingRow key={r.id} request={r} />
                    ))}
                  </div>
                )
            )}
          </div>
        </div>

        <div className="md:hidden"><BottomNav /></div>
      </div>
    </div>
  );
}
