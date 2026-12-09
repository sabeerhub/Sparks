/**
 * services/chat-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * All Supabase calls related to chats themselves (not message content).
 * Every read here is naturally scoped by RLS — these functions don't need
 * to add their own "where user_id = me" filters for security, only for
 * correctness/performance, because the database refuses to return rows
 * the caller isn't a member of regardless of what's queried.
 */

import { createClient } from "@/lib/supabase";
import { checkUsernameAvailableForMe } from "@/services/auth-service";
import { normalizeUsername, validateUsername } from "@/lib/username";
import type { ChatListItem, Profile } from "@/types";
import { PUBLIC_PROFILE_COLUMNS, PUBLIC_PROFILES_VIEW } from "@/types";

const supabase = createClient();

/**
 * Starts (or reuses) a 1-to-1 chat with another user. Delegates to the
 * create_direct_chat() RPC rather than inserting rows directly, because
 * chat_members RLS only allows inserting your own membership row — adding
 * the other person's row requires the security-definer function.
 */
export async function startDirectChat(otherUserId: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("create_direct_chat", {
    p_other_user_id: otherUserId,
  });
  if (error) throw error;
  return data as string;
}

/**
 * Fetches the current user's chat list with enough joined data to render
 * the chat list screen: the other participant's profile, and unread count.
 * Message preview text is intentionally NOT fetched/decrypted here — the
 * caller (hooks/useChat.ts) decrypts the latest message separately, since
 * that requires the shared AES key and shouldn't block this list query.
 *
 * 2026-12-09 — one query, not 2N+5 (migration 0057). The old version did
 * 2 small queries per chat (latest message + other-participant message
 * ids) in 3 sequential rounds, then profiles + receipts — for 10 chats
 * that was ~25 requests from the phone just to paint the list, re-paid
 * on every receipt write and every app-focus
 * (hooks/useChatListReceiptSync.ts). Now the whole list comes from one
 * get_chat_list() RPC call: memberships + other participant's public
 * profile columns as JSON + latest message + unread count (capped at
 * 100 per chat, same cap as before, so badges don't change). The RPC
 * is SECURITY DEFINER but only returns chats the caller belongs to
 * (auth.uid()) and takes no user-id argument — userId is kept in the
 * signature so the call sites don't change. Sorting (pinned first,
 * then most recent), the one-Saved-Messages dedupe, and the preview
 * text rules are unchanged from the old version.
 */
export async function fetchChatList(userId: string): Promise<ChatListItem[]> {
  // The RPC uses the caller's own identity (auth.uid()) server-side.
  void userId;

  type ChatListRow = {
    chat_id: string;
    is_pinned: boolean;
    is_muted: boolean;
    is_archived: boolean;
    last_read_at: string | null;
    chat_created_by: string;
    is_group: boolean;
    is_self_chat: boolean;
    chat_created_at: string;
    last_message_at: string;
    other_user_id: string;
    other_user: Profile | null;
    latest_content: string | null;
    latest_content_type: string | null;
    latest_deleted_at: string | null;
    unread_count: number;
  };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("get_chat_list");
  if (error) throw error;
  const rows = (data ?? []) as ChatListRow[];

  // One row per chat: a group chat yields one RPC row per other member,
  // so keep the first row for each chat (the old version enforced the
  // same "one row per chat" rule on memberships). Rows whose profile
  // row is missing are dropped, as the old version did.
  const seenChatIds = new Set<string>();
  return rows
    .filter((r) => {
      if (!r.other_user) return false;
      if (seenChatIds.has(r.chat_id)) return false;
      seenChatIds.add(r.chat_id);
      return true;
    })
    .map((r) => {
      const otherUser = r.other_user as Profile;
      return {
        chatId: r.chat_id,
        otherUser,
        lastMessagePreview: (() => {
          if (r.latest_content == null && !r.latest_deleted_at) return "";
          if (r.latest_deleted_at) return "This message was deleted";
          if (r.latest_content_type === "image") return "Photo";
          if (r.latest_content_type === "voice") return "Voice message";
          if (r.latest_content_type === "file") return "File";
          return r.latest_content ?? "";
        })(),
        lastMessageAt: r.last_message_at,
        unreadCount: r.unread_count ?? 0,
        isPinned: r.is_pinned,
        isMuted: r.is_muted,
        isArchived: r.is_archived,
        isOnline: otherUser.is_online,
        isSelfChat: r.is_self_chat,
      } satisfies ChatListItem;
    })
    .filter((c, _, all) => {
      // v1.10.0 — ONE Saved Messages row. The live DB holds two
      // self-chats for the test account (two "Tech" rows in the list),
      // and the get_or_create_self_chat RPC lives outside the repo
      // migrations, so its reuse behaviour can't be verified here.
      // Keep only the most recently active self-chat in the list; the
      // other rows stay in the DB and are still reachable by direct
      // link — nothing is deleted.
      if (!c.isSelfChat) return true;
      const actives = all.filter((x) => x.isSelfChat);
      if (actives.length <= 1) return true;
      const latest = actives.reduce((best, x) =>
        new Date(x.lastMessageAt || 0).getTime() > new Date(best.lastMessageAt || 0).getTime() ? x : best
      );
      return c.chatId === latest.chatId;
    })
    .sort((a, b) => {
      // Pinned chats first — pinning did nothing to the order before,
      // so the pin was only a glyph. Then most recent first.
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      const aTime = a.lastMessageAt ? new Date(a.lastMessageAt).getTime() : 0;
      const bTime = b.lastMessageAt ? new Date(b.lastMessageAt).getTime() : 0;
      return bTime - aTime;
    });
}

export async function setChatPinned(chatId: string, userId: string, pinned: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("chat_members") as any)
    .update({ is_pinned: pinned })
    .eq("chat_id", chatId)
    .eq("user_id", userId);
  if (error) throw error;
}

export async function setChatMuted(chatId: string, userId: string, muted: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("chat_members") as any)
    .update({ is_muted: muted })
    .eq("chat_id", chatId)
    .eq("user_id", userId);
  if (error) throw error;
}

export async function setChatArchived(chatId: string, userId: string, archived: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("chat_members") as any)
    .update({ is_archived: archived })
    .eq("chat_id", chatId)
    .eq("user_id", userId);
  if (error) throw error;
}

/** Leaves/deletes a chat for the current user only (their membership row). */
export async function deleteChatForSelf(chatId: string, userId: string) {
  const { error } = await supabase
    .from("chat_members")
    .delete()
    .eq("chat_id", chatId)
    .eq("user_id", userId);
  if (error) throw error;
}

export async function blockUser(blockedId: string) {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("blocked_users") as any).insert({
    blocker_id: user.id,
    blocked_id: blockedId,
  });
  if (error) throw error;
}

export async function unblockUser(blockedId: string) {
  const { error } = await supabase.from("blocked_users").delete().eq("blocked_id", blockedId);
  if (error) throw error;
}

/**
 * v1.8.0 — has the current user blocked this person? Used for the
 * friend profile's Block row, so it shows the true state.
 */
export async function isUserBlocked(blockedId: string): Promise<boolean> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return false;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from("blocked_users") as any)
    .select("blocked_id")
    .eq("blocker_id", user.id)
    .eq("blocked_id", blockedId)
    .maybeSingle();
  return !!data;
}

/**
 * v1.8.0 — the existing 1-to-1 chat with someone, if there is one.
 * Unlike startDirectChat this never creates a chat: viewing a profile
 * must not silently open a conversation. Returns null when the two
 * of you have never chatted.
 */
export async function findDirectChatId(otherUserId: string): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || user.id === otherUserId) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: theirChats } = await (supabase.from("chat_members") as any)
    .select("chat_id")
    .eq("user_id", otherUserId);
  const ids = (theirChats ?? []).map((r: { chat_id: string }) => r.chat_id);
  if (!ids.length) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: shared } = await (supabase.from("chat_members") as any)
    .select("chat_id")
    .eq("user_id", user.id)
    .in("chat_id", ids)
    .limit(1);
  return (shared ?? [])[0]?.chat_id ?? null;
}

/**
 * Escapes a raw search term into one LIKE pattern value for use inside
 * a PostgREST `.or()` filter (T15). Two layers, in this order —
 * verified against the PostgREST docs, not guessed:
 *
 *   1. LIKE: backslash is Postgres's default LIKE escape, so \% and \_
 *      match literally. Backslash is escaped first, so the backslashes
 *      added here are not read as escapes themselves. (Same escaping
 *      services/message-service.ts already uses for its .ilike() calls.)
 *   2. PostgREST grammar: a comma (or . : ( )) inside a filter value
 *      splits the .or() list unless the value is wrapped in double
 *      quotes (PostgREST docs, "Reserved characters"). Inside quotes,
 *      a double quote is \" and a backslash is \\ — escaping those
 *      doubles the backslashes from step 1, which PostgREST un-escapes
 *      exactly once, leaving the LIKE pattern intact.
 *
 * The % wildcards are added AFTER step 1 (they are intentional, not
 * user input) and the whole value is always quoted, so every reserved
 * character is safe — not just commas. E.g. q = `100%,x` becomes the
 * filter value `"%100\\%,x%"` on the wire; PostgREST strips the quotes
 * and un-escapes once, LIKE sees %100\%,x% and matches the literal text.
 */
function escapeOrLikePattern(raw: string): string {
  const likeEscaped = raw.replace(/[\\%_]/g, (c) => `\\${c}`);
  const value = `%${likeEscaped}%`;
  const quoted = value.replace(/[\\"]/g, (c) => `\\${c}`);
  return `"${quoted}"`;
}

export async function searchUsers(query: string): Promise<Profile[]> {
  const q = query.trim();
  if (!q) return [];
  const pattern = escapeOrLikePattern(q);
  // Public columns only, never select("*") — another user's birth
  // date is not searchable (migration 0012, T3). Closed accounts
  // (deletion_requested_at set, T13 grace period, migration 0027)
  // are hidden: the profiles_public view (migration 0063, F6) has
  // no row for them at all, so no filter is needed here — and the
  // deletion timestamp itself is never readable by another user.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
    .select(PUBLIC_PROFILE_COLUMNS)
    .or(`username.ilike.${pattern},full_name.ilike.${pattern}`)
    .limit(20);
  if (error) throw error;
  return (data ?? []) as Profile[];
}

export async function updateOwnProfile(userId: string, patch: Partial<Profile>) {
  // T15 — a username change through this path used to skip the
  // availability check (the unique index was the only backstop). No
  // caller passes a username today (the edit page shows it read-only;
  // the settings pages patch settings fields; uploadAvatar patches
  // avatar_url) — this guards the path for any future caller.
  //   • Normalised the same way signup does (trim + lowercase), so
  //     the name written here matches the name the availability RPC
  //     checked and the case-insensitive unique index enforces.
  //   • Format checked with the shared rule (lib/username.ts —
  //     Instagram-standard, 1–30 chars, small letters / numbers /
  //     dots / underscores). The DB CHECK constraints (migration
  //     0048) are the backstop: a tampered client is refused by the
  //     database itself.
  //   • Unchanged name skips the check: the availability RPC sees
  //     the caller's own row as taken, so re-saving your own name
  //     would otherwise fail.
  //   • The RPC is advisory, not the backstop: it fails open when its
  //     per-username hourly cap is hit (migration 0013) and returns
  //     false on error. The unique index on lower(username) is still
  //     what finally refuses a duplicate — this check is what gives
  //     the user a clear "already taken" error instead of a raw DB
  //     error. The 30-day limit and the 14-day old-name hold are
  //     enforced by the 0048 guard trigger on every write, including
  //     this one. No import cycle: auth-service imports only
  //     lib/supabase, lib/crypto and types (verified 2026-12-04).
  if (typeof patch.username === "string" && patch.username.trim() !== "") {
    const wanted = normalizeUsername(patch.username);
    const formatError = validateUsername(wanted);
    if (formatError) {
      throw new Error(formatError);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: current } = await (supabase.from("profiles") as any)
      .select("username")
      .eq("id", userId)
      .maybeSingle();
    const currentUsername = (current as { username?: string } | null)?.username?.toLowerCase();
    if (wanted !== currentUsername) {
      const available = await checkUsernameAvailableForMe(wanted);
      if (!available) throw new Error("Username already taken.");
    }
    patch = { ...patch, username: wanted };
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("profiles") as any).update(patch).eq("id", userId);
  if (error) throw error;
}

/**
 * Uploads a new avatar image via the server route POST /api/avatar,
 * then updates profiles.avatar_url to point at it. Returns the new
 * public URL.
 *
 * F8 (migration 0061): the file no longer goes straight to Storage
 * from the browser — the old direct upload had no sniffing and no
 * size cap, and the bucket policy checked only the path. The server
 * route sniffs the magic bytes (JPEG/PNG/GIF/WebP only), enforces
 * the 5 MB cap, refuses suspended/banned callers, and stores with
 * the verified MIME via the service-role key; migration 0061 drops
 * the client INSERT/UPDATE policies on the `avatars` bucket, so this
 * route is the only writer. The {userId}/avatar.jpg path convention
 * and the cache-bust query are unchanged.
 */
export async function uploadAvatar(userId: string, file: File | Blob): Promise<string> {
  const form = new FormData();
  form.append("file", file);

  const res = await fetch("/api/avatar", { method: "POST", body: form });
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(body?.error ?? "Couldn't upload photo. Please try again.");
  }
  const { url: publicUrl } = (await res.json()) as { url: string; mimeType: string };

  await updateOwnProfile(userId, { avatar_url: publicUrl });

  return publicUrl;
}

/** Counts how many accepted Spark connections a user has. */
export async function getSparkConnectionsCount(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from("spark_requests")
    .select("*", { count: "exact", head: true })
    .eq("status", "accepted")
    .or(`sender_id.eq.${userId},receiver_id.eq.${userId}`);

  if (error) return 0;
  return count ?? 0;
}

/** Marks every unread message from the other participant in a chat as read. */
export async function markChatRead(chatId: string, userId: string) {
  // Unread-badge fix (2026-12-06, migration 0029): the write now happens
  // server-side in the mark_chat_read RPC. The old client-side version
  // selected the other participant's message ids and upserted 'read'
  // receipts from the browser — that upsert silently failed live (the
  // reader ended up with ZERO 'read' receipts even after opening the
  // chat twice and long-pressing "Mark as read", while the identical
  // queries work through the REST API), so opening a chat cleared the
  // badge only in the local store and a reload brought it straight back.
  // The RPC is security definer: it checks membership itself and marks
  // EVERY unread message from the other participant, with no 200 cap —
  // the old cap meant a very old unread backlog could never clear its
  // badge (recorded residual, now fixed by the RPC). userId is kept in
  // the signature so the four call sites do not change; the RPC uses
  // the caller's own identity (auth.uid()) server-side, so it is not
  // needed here. Called on every chat open — app/(chat)/chats/[chatId]/
  // page.tsx, chats/page.tsx, hidden/page.tsx,
  // components/chat/DesktopSidebar.tsx.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  // 2026-12-07 — getUser() FIRST. The browser client (createBrowserClient)
  // reads the session from the cookie; if the access token has expired the
  // RPC goes out unauthenticated and auth.uid() is null, so the RPC
  // returns 0 and no receipt is ever written — while the local store
  // update still runs, so the badge clears for a moment and comes back
  // on the next refetch. getUser() refreshes the token (the same reason
  // markDelivered works: it calls getUser() before its upsert). If there
  // is genuinely no session, bail out quietly.
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return;
  // Try the server-side RPC first.
  const { error } = await (supabase as any).rpc("mark_chat_read", { p_chat_id: chatId });
  if (error) {
    // Do not fail silently: the old client-side version swallowed its
    // error at every call site (.catch(() => {})), which is how the
    // unread badge stayed broken live without anyone seeing why.
    // eslint-disable-next-line no-console
    console.error("markChatRead failed", chatId, error);
  }
  // 2026-12-07 — fallback: the RPC has repeatedly not produced a 'read'
  // receipt from the browser even though it works through the REST API
  // and the new code is confirmed live. The direct upsert below is the
  // exact pattern markDelivered uses (which DOES write 'delivered'
  // receipts live), so if the RPC left nothing, write the receipts
  // directly. This makes the badge clear even when the RPC path fails.
  const { data: msgs } = await supabase
    .from("messages")
    .select("id")
    .eq("chat_id", chatId)
    .neq("sender_id", user.id)
    .order("created_at", { ascending: false })
    .limit(200);
  const ids = (msgs ?? []).map((m: { id: string }) => m.id);
  if (ids.length) {
    const now = new Date().toISOString();
    const rows = ids.map((id: string) => ({
      message_id: id,
      user_id: user.id,
      status: "read" as const,
      updated_at: now,
    }));
    const { error: upsertError } = await (supabase.from("message_receipts") as any).upsert(rows, {
      onConflict: "message_id,user_id",
    });
    if (upsertError) {
      // eslint-disable-next-line no-console
      console.error("markChatRead fallback upsert failed", chatId, upsertError);
      if (error) throw error;
    }
  } else if (error) {
    throw error;
  }
  void userId;
}

/** Returns the current user's private nickname for a contact, or null if unset. */
export async function getNickname(contactId: string): Promise<string | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from("contact_nicknames") as any)
    .select("nickname")
    .eq("owner_id", user.id)
    .eq("contact_id", contactId)
    .maybeSingle();
  return data?.nickname ?? null;
}

/** Sets (or clears, if nickname is empty) a private nickname for a contact. */
export async function setNickname(contactId: string, nickname: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return;
  const trimmed = nickname.trim();

  if (!trimmed) {
    await supabase.from("contact_nicknames").delete().eq("owner_id", user.id).eq("contact_id", contactId);
    return;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("contact_nicknames") as any).upsert(
    { owner_id: user.id, contact_id: contactId, nickname: trimmed, updated_at: new Date().toISOString() },
    { onConflict: "owner_id,contact_id" }
  );
}

/** Bulk-fetches nicknames for a list of contact ids, e.g. for search results. */
export async function getNicknamesMap(contactIds: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (!contactIds.length) return map;
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return map;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from("contact_nicknames") as any)
    .select("contact_id, nickname")
    .eq("owner_id", user.id)
    .in("contact_id", contactIds);

  (data ?? []).forEach((row: { contact_id: string; nickname: string }) => map.set(row.contact_id, row.nickname));
  return map;
}

/** Lists profiles the current user has blocked. */
export async function getBlockedUsers(): Promise<Profile[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: blocks } = await (supabase.from("blocked_users") as any)
    .select("blocked_id")
    .eq("blocker_id", user.id);

  const blockedIds = (blocks ?? []).map((b: { blocked_id: string }) => b.blocked_id);
  if (!blockedIds.length) return [];

  // Blocked users' profiles: public columns only, never select("*")
  // (migration 0012, T3). Read through the profiles_public view
  // (migration 0063, F6) — the profiles table itself is owner-only
  // for SELECT, so another user's row cannot be read from it.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profiles } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
    .select(PUBLIC_PROFILE_COLUMNS)
    .in("id", blockedIds);

  return (profiles ?? []) as Profile[];
}

/** Opens (creating if needed) the user's private "Saved Messages" self-chat. */
export async function openSavedMessages(): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("get_or_create_self_chat");
  if (error) throw error;
  return data as string;
}
