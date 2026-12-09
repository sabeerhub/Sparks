/**
 * app/(chat)/chats/[chatId]/page.tsx
 * v1.5.0 — the thread is the screen people live in, so it gets the most
 * care: real persisted reactions (they used to live only in memory and
 * vanish on reload), date separators, a premium empty state, reply
 * quotes that actually show, WhatsApp-style image navigation, and
 * v1.8.0 — the composer is stable now: the chat shell tracks the
 * dynamic viewport (100dvh) so the keyboard no longer shoves the
 * placeholder around, the keyboard resizes the viewport instead of
 * overlaying it, auto-scroll is instant and only follows new messages
 * (typing no longer yanks the list), and the composer pill re-measures
 * after every text change.
 * v1.8.3 — opening a thread marks EVERY unread message in the chat as
 * read on the server and clears the list badge at once (the old code
 * only marked the 50 loaded messages, and nothing ever told the list
 * — that is why the badge sat there until a long-press mark-as-read).
 * The sender's ticks now load when the thread opens, not only when a
 * receipt event fires while it is open.
 */
"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Phone, Video, Search as SearchIcon, ChevronUp, ChevronDown, X } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { Avatar } from "@/components/ui/Avatar";
import { MessageBubble } from "@/components/chat/MessageBubble";
import { MessageComposer } from "@/components/chat/MessageComposer";
import { TypingIndicator } from "@/components/chat/TypingIndicator";
import { ForwardSheet } from "@/components/chat/ForwardSheet";
import { ReportSheet } from "@/components/report/ReportSheet";
import { EmptyState } from "@/components/ui/EmptyState";
import { useChat } from "@/hooks/useChat";
import { usePresence, useProfilePresence, useReceiptUpdates, fetchVisiblePresence } from "@/hooks/useRealtime";
import { reactToMessage, removeReaction, fetchReactions, searchMessages, fetchMessageStatuses } from "@/services/message-service";
import { markChatNotificationsRead } from "@/services/notification-service";
import { setChatArchived, markChatRead } from "@/services/chat-service";
import { useChatStore } from "@/store/chat-store";
import { createClient } from "@/lib/supabase";
import { chatCache } from "@/lib/storage";
import { formatLastSeen, formatDayLabel, formatMessageTime, truncatePreview } from "@/utils/helpers";
import { useCallActions } from "@/components/call/CallProvider";
import type { Profile, DecryptedMessage, MessageReaction } from "@/types";
import { PUBLIC_PROFILE_COLUMNS, PUBLIC_PROFILES_VIEW } from "@/types";
import type { ViewerImage } from "@/components/chat/ImageViewer";

const supabase = createClient();

function MessageSkeleton() {
  return (
    <div className="flex flex-col gap-3 px-4 py-4">
      {[false, true, false, true, true].map((mine, i) => (
        <div key={i} className={`flex ${mine ? "justify-end" : "justify-start"}`}>
          <div
            className="animate-pulse rounded-3xl"
            style={{
              background: mine ? "rgba(0,122,255,0.15)" : "var(--color-gray-3)",
              height: 36,
              width: [120, 180, 90, 200, 150][i],
            }}
          />
        </div>
      ))}
    </div>
  );
}

function DaySeparator({ label }: { label: string }) {
  return (
    <div className="flex justify-center my-5">
      <span
        className="glass px-3.5 py-1.5 rounded-full text-caption font-medium"
        style={{ color: "var(--color-gray-1)" }}
      >
        {label}
      </span>
    </div>
  );
}

export default function ChatThreadPage() {
  const { chatId } = useParams<{ chatId: string }>();
  const router = useRouter();
  const [otherUser, setOtherUser] = useState<Profile | null>(null);
  const [otherUserOnline, setOtherUserOnline] = useState(false);
  const [otherUserLastSeen, setOtherUserLastSeen] = useState("");
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [reactions, setReactions] = useState<Record<string, MessageReaction[]>>({});
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [messageStatuses, setMessageStatuses] = useState<Record<string, DecryptedMessage["status"]>>({});
  // In-thread search (v1.5.1): server-side, whole history — see
  // services/message-service.ts searchMessages. While a query is typed
  // the list below shows only the matches, oldest first.
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<DecryptedMessage[]>([]);
  const [searchIndex, setSearchIndex] = useState(0);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchCapped, setSearchCapped] = useState(false);
  // Forward (v1.5.1): the message the ForwardSheet is sending on.
  const [forwardTarget, setForwardTarget] = useState<DecryptedMessage | null>(null);
  // Phase 4 — the message being reported (long-press menu → Report).
  const [reportTarget, setReportTarget] = useState<DecryptedMessage | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottomRef = useRef(true);
  const messageRefs = useRef(new Map<string, HTMLDivElement>());

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // v1.10.0 — the thread used to wait for THREE sequential network
      // trips (getUser + members + profile) before showing anything, so
      // a cold connection stared at skeletons for 8–10s even though the
      // messages were already in the local cache. Now the user id comes
      // from the local session (no network), the other person's profile
      // comes from the cached chat list first, and the server fetch
      // only refreshes it in the background.
      //
      // 2026-12-06 — getSession() can come back empty in the live app
      // even while the user is signed in (the sidebar's getUser() works
      // fine in the same session), and when it does, currentUserId stays
      // null and the mark-read effect below never runs — that is why
      // unread badges never cleared. So fall back to getUser() (one
      // network call, proven to work here) when the local session has
      // no user.
      const { data: { session } } = await supabase.auth.getSession();
      let userId = session?.user.id;
      if (!userId) {
        const { data: { user } } = await supabase.auth.getUser();
        userId = user?.id;
      }
      if (!userId || cancelled) return;
      setCurrentUserId(userId);

      const cachedList = (await chatCache.hydrateChatList()) as { chatId: string; otherUser: Profile }[] | null;
      const cachedItem = cachedList?.find((c) => c.chatId === chatId);
      if (cachedItem && !cancelled) {
        setOtherUser(cachedItem.otherUser);
        // F7/F9 (0061): the cached profile row's is_online / last_seen_at
        // are raw values — presence now comes only from
        // get_visible_presence(), which hides each field the owner
        // turned off (or from strangers). Same below for the fresh row.
        void fetchVisiblePresence(cachedItem.otherUser.id).then(({ isOnline, lastSeen }) => {
          if (cancelled) return;
          setOtherUserOnline(isOnline ?? false);
          setOtherUserLastSeen(lastSeen ?? "");
        });
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const membershipQuery = await (supabase.from("chat_members") as any)
        .select("user_id")
        .eq("chat_id", chatId)
        .neq("user_id", userId)
        .maybeSingle();

      const membership = membershipQuery.data as { user_id: string } | null;
      const otherUserId = membership?.user_id ?? userId; // no other member = self-chat (Saved Messages)

      // The other participant's profile: public columns only, never
      // select("*") — their birth date is owner-only (migration 0012, T3).
      // Read through the profiles_public view (migration 0063, F6) —
      // the profiles table itself is owner-only for SELECT now.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: profile } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
        .select(PUBLIC_PROFILE_COLUMNS)
        .eq("id", otherUserId)
        .maybeSingle();

      if (profile && !cancelled) {
        const p = profile as Profile;
        setOtherUser(p);
        // F7/F9 (0061): presence comes from get_visible_presence(),
        // not from the raw profile row — see the cached-item note above.
        void fetchVisiblePresence(p.id).then(({ isOnline, lastSeen }) => {
          if (cancelled) return;
          setOtherUserOnline(isOnline ?? false);
          setOtherUserLastSeen(lastSeen ?? "");
        });
      }
    })();
    return () => { cancelled = true; };
  }, [chatId]);

  const { messages, loading, typingUserIds, send, edit, remove, retryFailed, notifyTyping } = useChat(chatId);
  const { placeCall } = useCallActions();

  usePresence(currentUserId);

  useProfilePresence(otherUser?.id ?? null, (isOnline, lastSeen) => {
    // NULL means hidden (toggle OFF, or not an accepted friend):
    // no dot, and no "last seen" line at all.
    setOtherUserOnline(isOnline ?? false);
    setOtherUserLastSeen(lastSeen ?? "");
  });

  // Reactions: loaded from the server (message_reactions table) and kept
  // live — the other person's reaction appears without reloading.
  const messageIdsKey = messages.map((m) => m.id).join(",");
  useEffect(() => {
    if (!messages.length) return;
    let cancelled = false;
    fetchReactions(messages.map((m) => m.id))
      .then((map) => {
        if (!cancelled) setReactions(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, messageIdsKey]);

  useEffect(() => {
    if (!messages.length) return;
    const channel = supabase
      .channel(`reactions-${chatId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "message_reactions" }, () => {
        fetchReactions(messages.map((m) => m.id))
          .then(setReactions)
          .catch(() => {});
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, messageIdsKey]);

  const handleReact = useCallback(
    async (messageId: string, emoji: string) => {
      if (!currentUserId) return;
      const mine = (reactions[messageId] ?? []).find((r) => r.user_id === currentUserId);
      // Optimistic: show it at once, then confirm with the server.
      setReactions((prev) => {
        const rest = (prev[messageId] ?? []).filter((r) => r.user_id !== currentUserId);
        return {
          ...prev,
          [messageId]:
            mine?.emoji === emoji
              ? rest
              : [...rest, { message_id: messageId, user_id: currentUserId, emoji, created_at: new Date().toISOString() }],
        };
      });
      try {
        if (mine?.emoji === emoji) await removeReaction(messageId);
        else await reactToMessage(messageId, emoji);
        const fresh = await fetchReactions([messageId]);
        setReactions((prev) => ({ ...prev, ...fresh }));
      } catch {
        const fresh = await fetchReactions([messageId]).catch(() => ({} as Record<string, MessageReaction[]>));
        setReactions((prev) => ({ ...prev, ...fresh }));
      }
    },
    [currentUserId, reactions]
  );

  const handleRemoveReaction = useCallback(
    async (messageId: string) => {
      if (!currentUserId) return;
      setReactions((prev) => ({
        ...prev,
        [messageId]: (prev[messageId] ?? []).filter((r) => r.user_id !== currentUserId),
      }));
      try {
        await removeReaction(messageId);
      } catch {
        const fresh = await fetchReactions([messageId]).catch(() => ({} as Record<string, MessageReaction[]>));
        setReactions((prev) => ({ ...prev, ...fresh }));
      }
    },
    [currentUserId]
  );

  // Opening a thread means you have read it. v1.8.3 — the old code
  // only marked the 50 messages loaded on screen, filtered on a
  // `status` field that fetchMessages hard-codes to "sent" for every
  // message (so the filter never meant anything). Now it marks EVERY
  // unread message in the chat on the server, then clears the badge in
  // the list at once: the list must not wait for a refetch to show it,
  // because going back restores the cached list and its badge would
  // otherwise sit there until a manual long-press mark-as-read. New
  // messages that arrive while the thread is open are marked read on
  // arrival by useChat's realtime handler.
  // 2026-12-07 — do NOT gate this on currentUserId. The user id is only
  // used for the local store update; the server-side mark_chat_read RPC
  // reads the caller from auth.uid() itself, so it works even when the
  // local session lookup comes back empty (which is exactly when the
  // badge used to get stuck). Run on every chat open.
  useEffect(() => {
    (async () => {
      await markChatRead(chatId, currentUserId ?? "").catch(() => {});
      const store = useChatStore.getState();
      const next = store.chatList.map((c) =>
        c.chatId === chatId ? { ...c, unreadCount: 0 } : c
      );
      store.setChatList(next);
      await chatCache.setChatList(next as never).catch(() => {});
    })();
  }, [chatId]);

  // Opening this chat clears its notifications: a notification only
  // stays unread while you are NOT looking at the chat. (The trigger
  // in migration 0007 creates them; this is the other half.)
  useEffect(() => {
    markChatNotificationsRead(chatId).catch(() => {});
  }, [chatId]);

  // In-thread search: debounced server-side lookup. Empty query shows
  // the normal thread again; a query switches the list to the matches.
  useEffect(() => {
    const q = searchQuery.trim();
    if (!searchOpen || !q) {
      setSearchResults([]);
      setSearchIndex(0);
      setSearchBusy(false);
      setSearchCapped(false);
      return;
    }
    setSearchBusy(true);
    const timer = setTimeout(() => {
      searchMessages(chatId, q)
        .then((rows) => {
          setSearchResults(rows);
          setSearchCapped(rows.length >= 100);
          setSearchIndex(0);
        })
        .catch(() => setSearchResults([]))
        .finally(() => setSearchBusy(false));
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, searchOpen, chatId]);

  // Jump to the current match when it changes (or when results land).
  useEffect(() => {
    if (!searchOpen || !searchQuery.trim() || !searchResults.length) return;
    const id = searchResults[Math.min(searchIndex, searchResults.length - 1)]?.id;
    if (!id) return;
    messageRefs.current.get(id)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [searchIndex, searchResults, searchOpen, searchQuery]);

  // Escape closes search and returns to the normal thread.
  useEffect(() => {
    if (!searchOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSearchOpen(false);
        setSearchQuery("");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [searchOpen]);

  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
  };

  const stepSearch = (dir: 1 | -1) => {
    if (!searchResults.length) return;
    setSearchIndex((i) => (i + dir + searchResults.length) % searchResults.length);
  };

  // Deep link from the Chats screen's unified search (v1.6.1): if the
  // user tapped a message result, the search arrives pre-filled and
  // the thread jumps to the first match (the in-chat search effect
  // above does the lookup + scroll). Consumed once, then cleared —
  // a stale entry for another chat is cleared without acting on it.
  useEffect(() => {
    const pending = useChatStore.getState().pendingThreadSearch;
    if (!pending) return;
    useChatStore.getState().setPendingThreadSearch(null);
    if (pending.chatId === chatId && pending.query.trim()) {
      setSearchOpen(true);
      setSearchQuery(pending.query);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId]);

  // The sender's ticks: read state of MY messages as seen by the
  // other person. v1.8.3 — this used to load only when a realtime
  // receipt event fired while the thread was open, so opening a thread
  // showed single ticks on messages the other person had already
  // read. Now it loads when the thread opens too, and refreshes live
  // after that. A message with no receipt row keeps its local "sent"
  // state — never invented.
  const refreshMyMessageStatuses = useCallback(async () => {
    if (!currentUserId || !otherUser) return;
    const myMessageIds = messages.filter((m) => m.sender_id === currentUserId).map((m) => m.id);
    if (!myMessageIds.length) return;
    try {
      const map = await fetchMessageStatuses(myMessageIds, otherUser.id);
      setMessageStatuses((prev) => ({ ...prev, ...map }));
    } catch {
      // Keep the previous ticks — a failed refresh must never blank them.
    }
  }, [currentUserId, otherUser, messages]);

  useEffect(() => {
    refreshMyMessageStatuses();
  }, [refreshMyMessageStatuses]);

  useReceiptUpdates(chatId, () => {
    refreshMyMessageStatuses();
  });

  // Auto-scroll follows new messages only when you are already near the
  // bottom — reading older history is never yanked away.
  // v1.8.0: instant, not smooth, and only on new messages — the old
  // smooth scroll also fired every time the typing indicator appeared
  // or vanished, so the list drifted under the reader while the other
  // person typed, and smooth scrolling fought the keyboard animation
  // whenever a message landed while the composer was open.
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Never yank the view while the user is jumping between search matches.
    if (searchOpen && searchQuery.trim()) return;
    if (nearBottomRef.current) {
      el.scrollTo({ top: el.scrollHeight, behavior: "auto" });
    }
  }, [messages, searchOpen, searchQuery]);

  const isOtherTyping = otherUser ? typingUserIds.includes(otherUser.id) : false;
  const isSelfChat = otherUser && currentUserId ? otherUser.id === currentUserId : false;

  const messageById = new Map([...messages, ...searchResults].map((m) => [m.id, m]));
  const replyMessage = replyTo ? messageById.get(replyTo) ?? null : null;

  const isSearching = searchOpen && searchQuery.trim().length > 0;
  // v1.9.0 — searching no longer swaps the thread for a matches-only
  // list: the full thread stays visible with the matched WORD
  // highlighted, and the up/down controls jump between matches in
  // context. A matches-only list hid the conversation around the
  // match, so you could not tell what anyone was replying to.
  const visibleMessages = messages;

  // Every image in this chat, in order, for prev/next in the viewer.
  const viewerImages: ViewerImage[] = messages
    .filter((m) => m.content_type === "image" && m.media_url)
    .map((m) => ({
      path: m.media_url as string,
      senderName: m.sender_id === currentUserId ? "You" : (otherUser?.full_name ?? ""),
      timestamp: formatMessageTime(m.created_at),
      fileName: m.text || "Image",
    }));
  const viewerIndexById = new Map(
    messages
      .filter((m) => m.content_type === "image" && m.media_url)
      .map((m, i) => [m.id, i])
  );

  const replyLabel = (m: DecryptedMessage): string => {
    if (m.deleted_at) return "Message deleted";
    if (m.content_type === "image") return "Photo";
    if (m.content_type === "voice") return "Voice message";
    if (m.content_type === "video") return "Video";
    if (m.content_type === "file") return m.text || "File";
    return m.text;
  };

  // v1.10.0 — the thread no longer waits for the other person's
  // profile before showing: the messages (from the local cache, via
  // useChat) paint at once, and only the header shows a placeholder
  // until the profile lands. The old `if (!otherUser)` branch returned
  // a full skeleton screen for the 8–10s the profile fetch took on a
  // cold connection — hiding messages that were already on the device.
  return (
    <div className="app-surface flex flex-col h-full">
      <StatusBar />
      {/* v1.9.0 — the whole thread lives in a centred desktop column
          (max 880px). Before, incoming bubbles hugged the left edge in
          a ~350px strip while outgoing bubbles pinned to the far right
          edge and the composer stretched ~1300px wide. */}
      <div className="mx-auto w-full max-w-[880px] flex flex-col flex-1 min-h-0">
      <div className="frosted-header flex items-center justify-between px-3 md:px-4 py-2 flex-shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <button onClick={() => router.push("/chats")} aria-label="Back" className="w-11 h-11 -ml-2 rounded-full flex items-center justify-center flex-shrink-0 md:hidden active:bg-white/60 active:scale-95 transition-all duration-200">
            <ArrowLeft size={22} color="var(--color-blue)" strokeWidth={2} />
          </button>
          {otherUser ? (
            <button onClick={() => isSelfChat ? router.push("/profile") : router.push(`/profile/${otherUser.id}`)} aria-label={isSelfChat ? "Open Saved Messages" : `Open ${otherUser.full_name}'s profile`} className="flex items-center gap-2 min-w-0 min-h-11">
              <Avatar name={otherUser.full_name} src={otherUser.avatar_url} size={36} online={!isSelfChat && otherUserOnline} />
              <div className="min-w-0 text-left">
                <div className="text-body font-semibold truncate">{isSelfChat ? "Saved Messages" : otherUser.full_name}</div>
                {!isSelfChat && (
                  <div className="text-caption truncate" style={{ color: otherUserOnline ? "var(--color-green)" : "var(--color-gray-1)" }}>
                    {/* F9 (0061): when last-seen is hidden the line stays
                        blank — never "Last seen Invalid Date", never a
                        placeholder that leaks that the toggle is off. */}
                    {otherUserOnline ? "Online" : otherUserLastSeen ? `Last seen ${formatLastSeen(otherUserLastSeen)}` : ""}
                  </div>
                )}
              </div>
            </button>
          ) : (
            <div className="flex items-center gap-2 min-w-0 animate-pulse" aria-label="Loading chat">
              <div className="w-9 h-9 rounded-full flex-shrink-0" style={{ background: "var(--color-gray-3)" }} />
              <div className="space-y-1.5">
                <div className="h-3.5 w-28 rounded-full" style={{ background: "var(--color-gray-3)" }} />
                <div className="h-2.5 w-16 rounded-full" style={{ background: "var(--color-gray-3)" }} />
              </div>
            </div>
          )}
        </div>
        {/* v1.9.0 — the header controls are the same on every thread:
            search is always there (it works in Saved Messages too);
            only the call buttons hide in a self-chat, because you
            cannot call yourself. Call buttons also stay hidden until
            the other person is known, so they can never fire with no
            target (v1.10.0). */}
        <div className="flex items-center gap-1 flex-shrink-0">
          <button aria-label="Search in this chat" onClick={() => setSearchOpen((s) => !s)} className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60 active:scale-95 transition-all duration-200">
            <SearchIcon size={22} color={searchOpen ? "var(--color-blue)" : "var(--color-gray-1)"} strokeWidth={1.8} />
          </button>
          {otherUser && !isSelfChat && (
            <>
              <button aria-label="Voice call" onClick={() => placeCall(otherUser.id, otherUser.full_name, otherUser.avatar_url, "voice", { isVerified: otherUser.is_verified, isBusinessVerified: otherUser.is_business_verified })} className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60 active:scale-95 transition-all duration-200"><Phone size={22} color="var(--color-blue)" strokeWidth={1.8} /></button>
              <button aria-label="Video call" onClick={() => placeCall(otherUser.id, otherUser.full_name, otherUser.avatar_url, "video", { isVerified: otherUser.is_verified, isBusinessVerified: otherUser.is_business_verified })} className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60 active:scale-95 transition-all duration-200"><Video size={22} color="var(--color-blue)" strokeWidth={1.8} /></button>
            </>
          )}
        </div>

      </div>
      {searchOpen && (
        <div className="glass px-4 py-2 flex items-center gap-2 border-b flex-shrink-0" style={{ borderColor: "rgba(255,255,255,0.6)" }}>
          <SearchIcon size={16} color="var(--color-gray-1)" strokeWidth={1.8} className="flex-shrink-0" />
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search in this chat"
            autoFocus
            enterKeyHint="search"
            aria-label="Search in this chat"
            className="flex-1 min-w-0 outline-none text-body bg-transparent"
          />
          {searchBusy ? (
            <span className="text-caption flex-shrink-0" style={{ color: "var(--color-gray-1)" }}>Searching…</span>
          ) : searchQuery.trim() ? (
            <span className="text-caption font-medium flex-shrink-0" style={{ color: "var(--color-gray-1)" }}>
              {searchResults.length === 0
                ? "No results"
                : `${searchIndex + 1} of ${searchResults.length}${searchCapped ? "+" : ""}`}
            </span>
          ) : null}
          <button onClick={() => stepSearch(-1)} disabled={!searchResults.length} aria-label="Previous match" className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60 disabled:opacity-30">
            <ChevronUp size={16} color="var(--color-gray-1)" strokeWidth={2} />
          </button>
          <button onClick={() => stepSearch(1)} disabled={!searchResults.length} aria-label="Next match" className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60 disabled:opacity-30">
            <ChevronDown size={16} color="var(--color-gray-1)" strokeWidth={2} />
          </button>
          <button onClick={closeSearch} aria-label="Close search" className="w-11 h-11 rounded-full flex items-center justify-center active:bg-white/60">
            <X size={16} color="var(--color-gray-1)" strokeWidth={2} />
          </button>
        </div>
      )}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4"
        style={{
          // A whisper of blue at the top of the message area, so the
          // glass bubbles and the frosted header blur something real
          // instead of flat grey. Barely there, by design.
          background:
            "radial-gradient(70% 26% at 50% 0%, rgba(0,122,255,0.05), transparent 70%)",
        }}
      >
        {loading && messages.length === 0 && !isSearching ? (
          <MessageSkeleton />
        ) : !isSearching && messages.length === 0 ? (
          <EmptyState
            wordmark
            title="No messages yet"
            subtitle={`Send the first message to ${isSelfChat ? "yourself" : otherUser?.full_name.split(" ")[0] ?? "this chat"}`}
          />
        ) : isSearching && !searchBusy && searchResults.length === 0 ? (
          <EmptyState
            title="No messages found"
            subtitle={`Nothing in this chat matches "${searchQuery.trim()}"`}
          />
        ) : (
          visibleMessages.map((m, i) => {
            const isMine = m.sender_id === currentUserId;
            const effectiveStatus = isMine && messageStatuses[m.id]
              ? messageStatuses[m.id]
              : m.status;
            const prev = visibleMessages[i - 1];
            const showDay = !prev || new Date(prev.created_at).toDateString() !== new Date(m.created_at).toDateString();
            const replied = m.reply_to_id ? messageById.get(m.reply_to_id) ?? null : null;
            const matchPosition = isSearching ? searchResults.findIndex((r) => r.id === m.id) : -1;
            return (
              <div
                key={m.id}
                ref={(el) => {
                  if (el) messageRefs.current.set(m.id, el);
                  else messageRefs.current.delete(m.id);
                }}
              >
                {showDay && <DaySeparator label={formatDayLabel(m.created_at)} />}
                <MessageBubble
                  message={{ ...m, status: effectiveStatus ?? m.status }}
                  isMine={isMine}
                  senderName={isMine ? "You" : (otherUser?.full_name ?? "…")}
                  reactions={reactions[m.id] ?? []}
                  currentUserId={currentUserId}
                  onEdit={(text) => edit(m.id, text)}
                  onDelete={() => remove(m.id)}
                  onRetry={retryFailed}
                  onReact={(emoji) => handleReact(m.id, emoji)}
                  onRemoveReaction={() => handleRemoveReaction(m.id)}
                  onReply={() => setReplyTo(m.id)}
                  onForward={() => setForwardTarget(m)}
                  // Phase 4 — report the sender. Only on the other
                  // person's messages, and never in a self-chat.
                  onReport={
                    !isMine && !isSelfChat
                      ? () => setReportTarget(m)
                      : undefined
                  }
                  highlight={isSearching ? searchQuery.trim() : ""}
                  isSearchMatch={isSearching && matchPosition === searchIndex}
                  hideSeenBy={isSelfChat}
                  replyTo={
                    replied
                      ? {
                          senderName: replied.sender_id === currentUserId ? "You" : (otherUser?.full_name ?? "…"),
                          text: replyLabel(replied),
                        }
                      : null
                  }
                  viewerImages={viewerImages}
                  viewerIndex={viewerIndexById.get(m.id) ?? 0}
                />
              </div>
            );
          })
        )}
        {isOtherTyping && <TypingIndicator label={otherUser?.full_name.split(" ")[0] ?? otherUser?.full_name ?? "…"} />}
      </div>

      {replyMessage && (
        <div className="glass px-4 py-2.5 flex items-center justify-between gap-3 border-t flex-shrink-0" style={{ borderColor: "rgba(255,255,255,0.6)" }}>
          <div className="min-w-0 flex items-center gap-2.5">
            <span className="w-1 h-8 rounded-full flex-shrink-0" style={{ background: "var(--color-blue)" }} />
            <div className="min-w-0">
              <div className="text-caption font-semibold" style={{ color: "var(--color-blue)" }}>
                Replying to {replyMessage.sender_id === currentUserId ? "yourself" : (otherUser?.full_name.split(" ")[0] ?? "…")}
              </div>
              <div className="text-caption truncate" style={{ color: "var(--color-gray-1)" }}>
                {truncatePreview(replyLabel(replyMessage), 60)}
              </div>
            </div>
          </div>
          <button onClick={() => setReplyTo(null)} aria-label="Cancel reply" className="text-caption font-semibold flex-shrink-0 min-h-11 inline-flex items-center px-2 -my-2" style={{ color: "var(--color-blue)" }}>Cancel</button>
        </div>
      )}

      <MessageComposer
        chatId={chatId}
        onSend={(text) => {
          send(text, replyTo);
          setReplyTo(null);
          // Sending in a hidden chat brings it back to the main list
          // (WhatsApp behaviour). The server trigger in migration 0007
          // does this for the other side too; this covers our side
          // before that migration is run on the live project.
          if (currentUserId) {
            const item = useChatStore.getState().chatList.find((c) => c.chatId === chatId);
            if (item?.isArchived) {
              setChatArchived(chatId, currentUserId, false).catch(() => {});
              const store = useChatStore.getState();
              store.setChatList(
                store.chatList.map((c) => (c.chatId === chatId ? { ...c, isArchived: false } : c))
              );
            }
          }
        }}
        onTyping={notifyTyping}
      />

      {forwardTarget && (
        <ForwardSheet message={forwardTarget} onClose={() => setForwardTarget(null)} />
      )}

      {/* Phase 4 — report the other user about this message. */}
      {reportTarget && otherUser && (
        <ReportSheet
          open={reportTarget !== null}
          targetUserId={otherUser.id}
          targetName={otherUser.full_name}
          messageId={reportTarget.id}
          messageText={reportTarget.text}
          onClose={() => setReportTarget(null)}
        />
      )}
      </div>
    </div>
  );
}
