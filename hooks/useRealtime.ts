"use client";

import { useEffect, useRef } from "react";
import { createClient } from "@/lib/supabase";
import type { RealtimePostgresChangesPayload } from "@supabase/supabase-js";

const supabase = createClient();

interface UseRealtimeMessagesOptions {
  chatId: string;
  onInsert: (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => void;
  onUpdate: (payload: RealtimePostgresChangesPayload<Record<string, unknown>>) => void;
}

export function useRealtimeMessages({ chatId, onInsert, onUpdate }: UseRealtimeMessagesOptions) {
  const onInsertRef = useRef(onInsert);
  const onUpdateRef = useRef(onUpdate);
  onInsertRef.current = onInsert;
  onUpdateRef.current = onUpdate;

  useEffect(() => {
    if (!chatId) return;
    const channel = supabase
      .channel(`messages:${chatId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages", filter: `chat_id=eq.${chatId}` }, (p) => onInsertRef.current(p))
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "messages", filter: `chat_id=eq.${chatId}` }, (p) => onUpdateRef.current(p))
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [chatId]);
}

export function useTypingIndicator(chatId: string, onTypingChange: (userIds: string[]) => void) {
  const callbackRef = useRef(onTypingChange);
  callbackRef.current = onTypingChange;

  useEffect(() => {
    if (!chatId) return;
    const channel = supabase
      .channel(`typing:${chatId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "typing_status", filter: `chat_id=eq.${chatId}` },
        async () => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const { data } = await (supabase.from("typing_status") as any).select("user_id").eq("chat_id", chatId);
          callbackRef.current(((data ?? []) as { user_id: string }[]).map((r) => r.user_id));
        }
      )
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [chatId]);
}

/**
 * Reads another user's presence the only way a client may: through
 * get_visible_presence() (migration 0061), which returns the real
 * values only to the owner or an accepted friend with the matching
 * toggle ON — and NULL for each hidden field. NULL means "hidden":
 * the caller shows no dot and no "last seen" line at all.
 */
export async function fetchVisiblePresence(
  userId: string
): Promise<{ isOnline: boolean | null; lastSeen: string | null }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("get_visible_presence", {
    p_user_id: userId,
  });
  if (error || !data) return { isOnline: null, lastSeen: null };
  const row = data as { is_online?: boolean | null; last_seen_at?: string | null };
  return { isOnline: row.is_online ?? null, lastSeen: row.last_seen_at ?? null };
}

/**
 * Online Presence — reports this user's own presence to the server.
 *
 * F7 (migration 0061): the old version joined one shared
 * "online-users" Realtime channel, so every client saw every tracked
 * user id that was online — and it wrote is_online / last_seen_at
 * straight from the browser. Both are gone:
 *   • No shared channel. Presence is reported through the
 *     report_presence() RPC (own row only, throttled server-side),
 *     and a guard trigger now refuses direct client writes to those
 *     columns.
 *   • beforeunload alone is not reliable on mobile Chrome, so
 *     visibilitychange stays as the mobile signal, as before.
 */
export function usePresence(userId: string | null) {
  useEffect(() => {
    if (!userId) return;

    const markOnline = async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase as any).rpc("report_presence", { p_online: true });
    };

    const markOffline = async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase as any).rpc("report_presence", { p_online: false });
    };

    void markOnline();

    const handleUnload = () => { void markOffline(); };
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        void markOffline();
      } else {
        void markOnline();
      }
    };

    window.addEventListener("beforeunload", handleUnload);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      void markOffline();
      window.removeEventListener("beforeunload", handleUnload);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [userId]);
}

/**
 * Subscribes to profile changes for a specific user so the chat header's
 * online dot and "Last seen" text update in realtime.
 *
 * F7/F9 (migration 0061): the Realtime event is only a *trigger* to
 * re-read — the payload's raw is_online / last_seen_at values are
 * never used, because they ignore the owner's toggles. Every read
 * goes through get_visible_presence(), which returns NULL for each
 * field the viewer may not see (stranger, or toggle OFF). The
 * subscription itself is only ever opened for the other participant
 * of a chat you are in — an accepted contact — never for a stranger.
 * Residual: a tampered client can still subscribe to a profile row
 * directly and read the raw columns; closing that needs the F6
 * column-restricted profile read, not this hook.
 */
export function useProfilePresence(
  userId: string | null,
  onUpdate: (isOnline: boolean | null, lastSeen: string | null) => void
) {
  const callbackRef = useRef(onUpdate);
  callbackRef.current = onUpdate;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    const refresh = async () => {
      const { isOnline, lastSeen } = await fetchVisiblePresence(userId);
      if (!cancelled) callbackRef.current(isOnline, lastSeen);
    };
    void refresh();
    // G3 (migration 0064) — live presence no longer comes from the
    // Realtime profiles subscription. Since 0063 the profiles SELECT
    // policy is owner-only, so postgres_changes never delivers
    // another user's updates and the header froze — the regression
    // the second audit found. The reliable path is polling
    // get_visible_presence(), which is friend- and toggle-gated:
    // every 15 seconds while the chat is open, plus whenever the
    // tab comes back into focus. The Realtime subscription stays
    // only as a best-effort trigger (it fires if the policy ever
    // allows it); the poll is what actually carries the updates.
    const interval = window.setInterval(() => { void refresh(); }, 15000);
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const channel = supabase
      .channel(`profile-presence:${userId}`)
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "profiles", filter: `id=eq.${userId}` },
        () => { void refresh(); }
      )
      .subscribe();
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      supabase.removeChannel(channel);
    };
  }, [userId]);
}

export function useReceiptUpdates(chatId: string, onChange: () => void) {
  const callbackRef = useRef(onChange);
  callbackRef.current = onChange;

  useEffect(() => {
    if (!chatId) return;
    const channel = supabase
      .channel(`receipts:${chatId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "message_receipts" }, () => callbackRef.current())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [chatId]);
}
