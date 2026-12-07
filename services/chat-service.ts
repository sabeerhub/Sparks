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
import type { Chat, ChatMember, ChatListItem, Profile } from "@/types";
import { PUBLIC_PROFILE_COLUMNS } from "@/types";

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
 */
export async function fetchChatList(userId: string): Promise<ChatListItem[]> {
  type MembershipRow = Pick<ChatMember, "chat_id" | "is_pinned" | "is_muted" | "is_archived" | "last_read_at">;
  type ChatRow = Pick<Chat, "id" | "created_by" | "is_group" | "is_self_chat" | "created_at" | "last_message_at">;
  type OtherMemberRow = Pick<ChatMember, "chat_id" | "user_id">;

  // IMPORTANT: chat_members' SELECT RLS policy uses is_chat_member(chat_id),
  // which permits reading ANY member row for a chat you belong to (needed
  // for group chat membership lists elsewhere). Without this explicit
  // .eq("user_id", userId) filter, this query would return every member's
  // row for every chat you're in — e.g. 2 rows per 1:1 chat — causing each
  // chat to render twice in the list. This filter is the actual
  // "only my memberships" scope; RLS alone does not provide it here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const membershipsQuery = await (supabase.from("chat_members") as any)
    .select("chat_id, is_pinned, is_muted, is_archived, last_read_at")
    .eq("user_id", userId);

  if (membershipsQuery.error) throw membershipsQuery.error;
  const memberships = membershipsQuery.data as MembershipRow[] | null;
  if (!memberships?.length) return [];

  // v1.10.0 — one row per chat, even if the membership rows ever
  // repeat a chat (the PK makes that impossible today, but the list
  // must never show the same chat twice regardless of what the DB
  // hands back).
  const seenChatIds = new Set<string>();
  const uniqueMemberships = memberships.filter((m) => {
    if (seenChatIds.has(m.chat_id)) return false;
    seenChatIds.add(m.chat_id);
    return true;
  });

  const chatIds = uniqueMemberships.map((m) => m.chat_id);

  // v1.9.0 — these reads were sequential awaits (7 round trips
  // before the list could paint — the 5–8s skeleton stare on a cold
  // connection). They only need chatIds, so they run in parallel now.
  //
  // T15 — BOUND: the old code fetched up to 1,000 message rows across
  // ALL chats to compute one preview per chat, and fetched EVERY id of
  // every message from the other participant (unbounded) for the
  // unread counts. A very large chat turned opening the list into a
  // heavy read. Now each chat gets exactly what its row needs, in two
  // small parallel queries per chat: its single latest message (1 row)
  // for the preview, and the ids of its most recent 100 messages from
  // the other participant for the unread badge — so the badge caps at
  // 100 per chat (recorded, not hidden: a backlog older than that
  // shows 100, not the true count). Trade-off, recorded: 2 small
  // queries per chat instead of 2 big ones in total — fine for a
  // normal chat count, each one indexed on chat_id.
  const [chatsQuery, perChatQuery, otherMembersQuery] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("chats") as any)
      .select("id, created_by, is_group, is_self_chat, created_at, last_message_at")
      .in("id", chatIds),
    Promise.all(
      chatIds.map(async (chatId) => {
        const [latestQuery, otherIdsQuery] = await Promise.all([
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (supabase.from("messages") as any)
            .select("chat_id, content, content_type, deleted_at, created_at")
            .eq("chat_id", chatId)
            .order("created_at", { ascending: false })
            .limit(1),
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (supabase.from("messages") as any)
            .select("id, chat_id")
            .eq("chat_id", chatId)
            .neq("sender_id", userId)
            .order("created_at", { ascending: false })
            .limit(100),
        ]);
        return {
          latest: (latestQuery.data?.[0] ?? null) as {
            chat_id: string;
            content: string;
            content_type: string;
            deleted_at: string | null;
          } | null,
          otherIds: (otherIdsQuery.data ?? []) as { id: string; chat_id: string }[],
        };
      })
    ),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("chat_members") as any)
      .select("chat_id, user_id")
      .in("chat_id", chatIds)
      .neq("user_id", userId),
  ]);

  if (chatsQuery.error) throw chatsQuery.error;
  const chats = chatsQuery.data as ChatRow[] | null;

  const lastMessageByChatId = new Map<string, { content: string; content_type: string; deleted_at: string | null }>();
  const otherMessageIds: { id: string; chat_id: string }[] = [];
  (perChatQuery ?? []).forEach(({ latest, otherIds }) => {
    if (latest) lastMessageByChatId.set(latest.chat_id, latest);
    otherMessageIds.push(...otherIds);
  });

  const chatById = new Map<string, ChatRow>();
  chats?.forEach((c) => chatById.set(c.id, c));

  // Fetch the *other* participant for each 1:1 chat in one query.
  if (otherMembersQuery.error) throw otherMembersQuery.error;
  const otherMembers = otherMembersQuery.data as OtherMemberRow[] | null;

  const otherUserIdByChatId = new Map<string, string>();
  otherMembers?.forEach((row) => otherUserIdByChatId.set(row.chat_id, row.user_id));

  const otherUserIds = [...new Set([...(otherMembers?.map((r) => r.user_id) ?? []), userId])];

  // v1.9.0 — profiles and receipts run in parallel with each other
  // (the receipts read needs only the message ids from round 2,
  // now bounded per chat — see the T15 note above).
  const [profilesQuery, readQuery] = await Promise.all([
    otherUserIds.length
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      // Other participants' profiles: public columns only, never
      // select("*") — date_of_birth is owner-only (migration 0012, T3).
      ? (supabase.from("profiles") as any).select(PUBLIC_PROFILE_COLUMNS).in("id", otherUserIds)
      : Promise.resolve({ data: [] as Profile[], error: null }),
    otherMessageIds.length
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? (supabase.from("message_receipts") as any)
          .select("message_id")
          .eq("user_id", userId)
          .eq("status", "read")
          .in("message_id", otherMessageIds.map((m) => m.id))
      : Promise.resolve({ data: [] as { message_id: string }[], error: null }),
  ]);

  if (profilesQuery.error) throw profilesQuery.error;
  const profiles = profilesQuery.data as Profile[] | null;

  const profileById = new Map<string, Profile>();
  profiles?.forEach((p) => profileById.set(p.id, p));

  // Real unread counts from message_receipts: a message from the other
  // participant is unread for me when no 'read' receipt row exists for
  // me. The list used to hard-code 0 here, so unread badges and bold
  // names never showed at all.
  const unreadByChatId = new Map<string, number>();
  if (otherMessageIds.length) {
    const readIds = new Set<string>(
      ((readQuery.data ?? []) as { message_id: string }[]).map((r) => r.message_id)
    );
    otherMessageIds.forEach((m) => {
      if (!readIds.has(m.id)) {
        unreadByChatId.set(m.chat_id, (unreadByChatId.get(m.chat_id) ?? 0) + 1);
      }
    });
  }

  const otherByChatId = new Map<string, Profile>();
  otherUserIdByChatId.forEach((otherUserId, chatId) => {
    const profile = profileById.get(otherUserId);
    if (profile) otherByChatId.set(chatId, profile);
  });

  return uniqueMemberships
    .map((m) => {
      const chatForSelf = chatById.get(m.chat_id);
      const otherUser = chatForSelf?.is_self_chat ? profileById.get(userId) : otherByChatId.get(m.chat_id);
      const chat = chatById.get(m.chat_id);
      if (!otherUser || !chat) return null;
      return {
        chatId: m.chat_id,
        otherUser,
        lastMessagePreview: (() => {
          const lm = lastMessageByChatId.get(m.chat_id);
          if (!lm) return "";
          if (lm.deleted_at) return "This message was deleted";
          if (lm.content_type === "image") return "Photo";
          if (lm.content_type === "voice") return "Voice message";
          if (lm.content_type === "file") return "File";
          return lm.content ?? "";
        })(),
        lastMessageAt: chat.last_message_at,
        unreadCount: unreadByChatId.get(m.chat_id) ?? 0,
        isPinned: m.is_pinned,
        isMuted: m.is_muted,
        isArchived: m.is_archived,
        isOnline: otherUser.is_online,
        isSelfChat: chatForSelf?.is_self_chat ?? false,
      } satisfies ChatListItem;
    })
    .filter((c): c is ChatListItem => c !== null)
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
  // are hidden: a closed profile must not be found by anyone.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("profiles") as any)
    .select(PUBLIC_PROFILE_COLUMNS)
    .or(`username.ilike.${pattern},full_name.ilike.${pattern}`)
    .is("deletion_requested_at", null)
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
 * Uploads a new avatar image to the public `avatars` bucket under the
 * user's own folder (required by the bucket's RLS policies), then updates
 * profiles.avatar_url to point at it. Returns the new public URL.
 */
export async function uploadAvatar(userId: string, file: File | Blob): Promise<string> {
  const ext = "jpg";
  const path = `${userId}/avatar.${ext}`;

  const { error: uploadError } = await supabase.storage
    .from("avatars")
    .upload(path, file, { upsert: true, cacheControl: "3600" });

  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from("avatars").getPublicUrl(path);
  const publicUrl = `${data.publicUrl}?t=${Date.now()}`; // cache-bust so the new photo shows immediately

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
  // (migration 0012, T3).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profiles } = await (supabase.from("profiles") as any)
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
