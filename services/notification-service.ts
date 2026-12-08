/**
 * services/notification-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Notifications are populated server-side by Postgres triggers (new
 * message, Spark request received/accepted — see migration). This file is
 * just read/update access from the client: fetch, mark read, clear.
 *
 * Instagram-style Activity rules (decided 8 Dec 2026):
 * Activity shows what OTHER people — or Sparks itself — did to you.
 * It never shows your DMs (those live in Chats), never your own
 * actions, never points (those have their own history page), never
 * anything from someone you blocked, and read items older than 30
 * days fade away. The filter runs here, in the fetch, so excluded
 * items never reach the list — they are not just hidden by CSS.
 *
 * SHOW: spark_request, spark_accepted, mention, verification,
 * verification_update, warning, report_update, appeal_update,
 * account_status.
 * NEVER SHOW: message (new messages AND missed calls — missed calls
 * live in Calls, not here), missed_call, points, own actions,
 * anything from a blocked user, read items older than 30 days.
 *
 * Two honest notes from the code:
 * - No server trigger writes spark_request / spark_accepted / mention
 *   rows today (verified by grep across all migrations) — those types
 *   are in the allowlist so they appear the moment the server starts
 *   writing them. New Spark Requests already have their own tab here
 *   ("Received").
 * - "Own actions" is enforced by construction at the server: every
 *   notification insert addresses the affected user, never the actor
 *   (message → the other member, verification → the requester, warning
 *   → the warned user, report → the reporter, appeal → the appellant).
 *   It is NOT filtered on related_user_id here, because that column
 *   is not always the actor — for verification rows it is the admin
 *   who decided, for report rows it is the person reported — so
 *   filtering on it would hide legitimate rows.
 */

import { createClient } from "@/lib/supabase";
import type { AppNotification, NotificationType } from "@/types";

const supabase = createClient();

/** The only notification types Activity ever shows. */
export const ACTIVITY_VISIBLE_TYPES: NotificationType[] = [
  "spark_request",
  "spark_accepted",
  "mention",
  "verification",
  "verification_update",
  "warning",
  "report_update",
  "appeal_update",
  "account_status",
];

/** Read items older than this fade out of Activity. Unread items never fade. */
const READ_FADE_DAYS = 30;

/**
 * One row, one decision. Returns false for anything the Activity rules
 * say must not show. Blocked users are checked on related_user_id
 * (the other person the row is about); rows with no related user —
 * e.g. appeal updates, which carry null — are never blocked by this.
 */
export function isActivityVisible(
  n: AppNotification,
  blockedIds: ReadonlySet<string>
): boolean {
  if (!ACTIVITY_VISIBLE_TYPES.includes(n.type)) return false;
  if (n.related_user_id && blockedIds.has(n.related_user_id)) return false;
  if (n.is_read) {
    const ageMs = Date.now() - new Date(n.created_at).getTime();
    if (ageMs > READ_FADE_DAYS * 24 * 60 * 60 * 1000) return false;
  }
  return true;
}

/**
 * Exact-duplicate collapse only: rows identical in type, actor, chat,
 * title and body keep just the newest. This is NOT a grouping system —
 * no counts, no "3 new" aggregation — it only stops the same row
 * showing twice.
 */
function dedupeExact(rows: AppNotification[]): AppNotification[] {
  const seen = new Set<string>();
  return rows.filter((n) => {
    const key = [
      n.type,
      n.related_user_id ?? "",
      n.related_chat_id ?? "",
      n.title,
      n.body ?? "",
    ].join("|");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function getBlockedIds(): Promise<Set<string>> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return new Set();
  const { data } = await supabase
    .from("blocked_users")
    .select("blocked_id")
    .eq("blocker_id", user.id);
  return new Set(
    ((data ?? []) as { blocked_id: string }[]).map((r) => r.blocked_id)
  );
}

export async function fetchNotifications(limit = 50): Promise<AppNotification[]> {
  // Fetch extra rows before filtering: excluded rows (messages, old
  // read items) must not eat the visible list's budget.
  const { data, error } = await (supabase.from("notifications") as any)
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  const blocked = await getBlockedIds();
  const visible = ((data ?? []) as AppNotification[]).filter((n) =>
    isActivityVisible(n, blocked)
  );
  return dedupeExact(visible).slice(0, limit);
}

export async function getUnreadCount(): Promise<number> {
  // The badge on the Activity tab must count what Activity shows —
  // the same rules apply here, or the badge would count invisible
  // items (e.g. new-message rows that live in Chats, not Activity).
  const { data, error } = await supabase
    .from("notifications")
    .select("id, type, related_user_id, created_at, is_read")
    .eq("is_read", false)
    .order("created_at", { ascending: false })
    .limit(500);
  if (error) return 0;
  const blocked = await getBlockedIds();
  const rows = (data ?? []) as AppNotification[];
  return dedupeExact(rows.filter((n) => isActivityVisible(n, blocked))).length;
}

export async function markNotificationRead(id: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("notifications") as any).update({ is_read: true }).eq("id", id);
}

/**
 * Marks every notification about one chat as read for the current user.
 * The thread calls this when it opens, so a notification only stays
 * unread while you are NOT looking at that chat — the "not looking"
 * rule is enforced here, in the client, because the database cannot
 * know which screen you have open.
 */
export async function markChatNotificationsRead(chatId: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("notifications") as any)
    .update({ is_read: true })
    .eq("user_id", user.id)
    .eq("related_chat_id", chatId)
    .eq("is_read", false);
}

export async function markAllNotificationsRead() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("notifications") as any).update({ is_read: true }).eq("is_read", false);
}

export async function deleteNotification(id: string) {
  await supabase.from("notifications").delete().eq("id", id);
}

export async function clearAllNotifications() {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  await supabase.from("notifications").delete().eq("user_id", user.id);
}
