/**
 * services/account-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Account-level actions from Settings → Account: name/username/email/
 * password changes, data export, and account deletion.
 */

import { createClient } from "@/lib/supabase";
import { checkUsernameAvailableForMe } from "@/services/auth-service";
import { normalizeUsername, validateUsername } from "@/lib/username";
import { PUBLIC_PROFILES_VIEW } from "@/types";

const supabase = createClient();

export async function updateFullName(newName: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const trimmed = newName.trim();
  if (!trimmed) throw new Error("Name can't be empty");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("profiles") as any)
    .update({ full_name: trimmed })
    .eq("id", user.id);
  if (error) throw error;
}

/**
 * Username change (Settings → Account). The shape is checked with the
 * shared rule (lib/username.ts), availability with the for-me RPC
 * (migration 0048 — a name you gave up within 14 days is still yours
 * to take back). The hard rules live in the database, not here: the
 * 0048 guard trigger refuses a change within 30 days of the last one
 * and refuses a name held by someone else, and the CHECK constraints
 * refuse a bad shape — a tampered client cannot get around any of
 * them. The trigger's plain-words refusal passes through as the error
 * message, so the settings page shows it as-is.
 */
export async function updateUsername(newUsername: string): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");
  const cleaned = normalizeUsername(newUsername);
  const formatError = validateUsername(cleaned);
  if (formatError) throw new Error(formatError);

  const available = await checkUsernameAvailableForMe(cleaned);
  if (!available) throw new Error("That username is already taken");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("profiles") as any)
    .update({ username: cleaned })
    .eq("id", user.id);
  if (error) {
    // Unique-index race: someone took the name between the check and
    // the write. Say so plainly instead of showing a raw DB error.
    if ((error as { code?: string }).code === "23505") {
      throw new Error("That username is already taken");
    }
    throw error;
  }
}

/**
 * T8 — Re-authentication before a password or email change.
 *
 * updateUser() alone trusts only the current session, so a stolen
 * session used to become a permanent account takeover in one call:
 * change the password and the real owner is locked out. Both
 * updatePassword() and requestEmailChange() now re-authenticate first
 * with signInWithPassword() using the user's own email (from getUser(),
 * never from client input) + the current password the user types —
 * the same signInWithPassword pattern services/auth-service.ts uses
 * for login. A wrong current password throws a generic error that does
 * not leak whether the email exists (the email is the caller's own,
 * read server-side from their session).
 *
 * Google-only accounts: an account that signs in with Google has no
 * password, so there is nothing to re-authenticate with. Rather than
 * silently skipping the check for those accounts, re-authentication
 * refuses with a clear message telling the user to set a password
 * first via "Forgot password" on the login screen — after that, the
 * email provider is present and this check works. Google OAuth is
 * "kept for future use" in app/auth/callback/route.ts, so this path
 * may never be hit today; it is here so a future OAuth account is
 * never silently exempt from re-auth.
 */
async function reauthenticateWithCurrentPassword(currentPassword: string): Promise<string> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user || !user.email) throw new Error("Not authenticated");

  // Only block when the provider list is known and has no email
  // provider; if Supabase ever omits the list, fall through to the
  // sign-in attempt below instead of locking the user out.
  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  if (providers.length > 0 && !providers.includes("email")) {
    throw new Error("Your account signs in with Google and has no password yet. Use “Forgot password” on the login screen to set one first, then change it here.");
  }

  if (!currentPassword) throw new Error("Enter your current password.");
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (error) throw new Error("Current password is incorrect.");
  return user.email;
}

/**
 * Requests an email change. Supabase sends a confirmation link to the new
 * address; the email doesn't actually change until that link is clicked.
 * T8: the current password is required first (see above).
 *
 * Old-address notice is a dashboard setting, not code: by default
 * Supabase sends the confirmation link to BOTH the current and the new
 * address ("Secure email change", on by default — Supabase docs,
 * auth.update). The owner must verify in the dashboard that it has not
 * been turned off: Authentication → Providers → Email → "Secure email
 * change" ON. Separately, the "Email changed" security notification
 * (Authentication → Emails) is only sent if enabled at project level.
 */
export async function requestEmailChange(newEmail: string, currentPassword: string): Promise<void> {
  const cleaned = newEmail.trim();
  if (!cleaned || !cleaned.includes("@")) throw new Error("Enter a valid email address.");

  const currentEmail = await reauthenticateWithCurrentPassword(currentPassword);
  if (cleaned.toLowerCase() === currentEmail.toLowerCase()) {
    throw new Error("That is already your email address.");
  }

  const { error } = await supabase.auth.updateUser({ email: cleaned });
  if (error) throw error;
}

export async function updatePassword(newPassword: string, currentPassword: string): Promise<void> {
  if (newPassword.length < 8) throw new Error("Password must be at least 8 characters.");
  await reauthenticateWithCurrentPassword(currentPassword);
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw error;
}

/**
 * Asks to delete the current user's account — the 90-DAY GRACE PERIOD
 * (owner decision 2026-12-04, migration 0027). This does NOT delete
 * anything yet: it calls the `request_account_deletion` RPC, which
 * closes the account immediately (sets `deletion_requested_at`) and
 * returns the date it will be permanently deleted (requested_at +
 * 90 days). The permanent step runs later, from the cron job, through
 * the `delete-account` Edge Function. Inside the 90 days the user can
 * come back by signing in again — but signing in only ASKS first
 * ("Come back" / "Keep it deleted", owner decision 2026-12-06), and
 * only once a year (migration 0028). See handleClosedAccountOnSignIn.
 *
 * The old path called the `delete_own_account` RPC directly, but the
 * 0014 version of that RPC deleted `storage.objects` rows from SQL —
 * which Supabase forbids, so the whole delete failed live on
 * 2026-12-04 (HTTP 403). Files are now deleted by the Edge Function
 * through the Storage API at the permanent step. Irreversible after
 * the 90 days. Returns the permanent-deletion date (ISO string).
 */
export async function deleteOwnAccount(): Promise<string> {
  const { data, error } = await supabase.rpc("request_account_deletion");
  if (error) throw error;
  if (typeof data !== "string" || !data) {
    throw new Error("Couldn't delete account. Please try again.");
  }
  return data;
}

/**
 * What `cancel_account_deletion()` can return (migration 0028 — the
 * 0027 version returned a plain boolean, which could not say WHY a
 * restore was refused). The server decides; the UI only explains it.
 */
export type CancelDeletionResult =
  | "restored"
  | "nothing_to_cancel"
  | "expired"
  | "restore_used_this_year";

/**
 * Whether a restore was already used within the last 365 days, from
 * the profile's `last_account_restored_at`. One place for the maths —
 * the login page and the delete screen both use it, and the RPC
 * enforces the same rule in the database as the backstop.
 */
export function restoreUsedThisYear(lastRestoredAt: string | null): boolean {
  if (!lastRestoredAt) return false;
  const restoredAt = new Date(lastRestoredAt).getTime();
  return Date.now() < restoredAt + 365 * 24 * 60 * 60 * 1000;
}

/**
 * Cancels a pending deletion (restores the account). Only works
 * inside the 90 days AND only once a year (owner decision
 * 2026-12-06): if the account was already restored within the last
 * 365 days, the server refuses with 'restore_used_this_year' and the
 * deletion request stays in place. Returns the explicit result so
 * the UI can explain a refusal in plain words.
 */
export async function cancelAccountDeletion(): Promise<CancelDeletionResult> {
  const { data, error } = await supabase.rpc("cancel_account_deletion");
  if (error) throw error;
  const result = data as CancelDeletionResult | null;
  if (
    result === "restored" ||
    result === "nothing_to_cancel" ||
    result === "expired" ||
    result === "restore_used_this_year"
  ) {
    return result;
  }
  throw new Error("Couldn't restore account. Please try again.");
}

export type ClosedAccountSignIn =
  | { status: "active" }
  | {
      status: "closed";
      /** ISO date the account will be permanently deleted (requested + 90 days). */
      deleteOn: string;
      /** False when the one restore for the year is already used. */
      restoreAvailable: boolean;
    };

/**
 * Runs right after sign-in (useAuth.signIn). If the account is
 * closed and inside the 90 days, it does NOT restore anything — it
 * only reports the state, so the login page can ASK first ("Come
 * back" / "Keep it deleted"). This is the fix for the flaw the owner
 * found live on 2026-12-06: the old version restored the account on
 * the spot, so a curious login cancelled the deletion with no
 * warning. After the 90 days the grace period is over: the sign-in
 * is refused, the session is signed out, and the account stays
 * closed for the cron job to erase.
 *
 * Fail-open: if the flag cannot be read (the migration has not run
 * yet, or the row is missing), the account is treated as active —
 * a missing column must never lock a user out.
 */
export async function handleClosedAccountOnSignIn(): Promise<ClosedAccountSignIn> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { status: "active" };

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("profiles") as any)
    .select("deletion_requested_at, last_account_restored_at")
    .eq("id", user.id)
    .maybeSingle();
  if (error || !data) return { status: "active" };

  const requested = (data as { deletion_requested_at?: string | null }).deletion_requested_at;
  if (!requested) return { status: "active" };

  const expiresAt = new Date(requested).getTime() + 90 * 24 * 60 * 60 * 1000;
  if (Date.now() >= expiresAt) {
    // Grace period over — the account cannot come back. Sign out so
    // the closed session cannot be used, and say so plainly.
    await supabase.auth.signOut();
    throw new Error("Your account was closed and is being permanently deleted.");
  }

  // Closed, inside the 90 days — report, do not restore. The login
  // page asks; only an explicit "Come back" calls
  // cancelAccountDeletion(). Whether a restore is still available
  // this year comes from the last restore timestamp (0028).
  const lastRestored = (data as { last_account_restored_at?: string | null }).last_account_restored_at ?? null;
  return {
    status: "closed",
    deleteOn: new Date(expiresAt).toISOString(),
    restoreAvailable: !restoreUsedThisYear(lastRestored),
  };
}

/**
 * Gathers the user's own data into a single JSON export, triggering a
 * browser download. The owner downloaded their data on 2026-12-06 and
 * found the old export incomplete — it had only sent messages, no
 * received messages, no calls, no chat names, file names instead of
 * the files themselves, and no email or devices. This version exports
 * the full picture:
 *
 *   profile (incl. DOB from profile_private, T3) · email from the
 *   auth session · chats (with the other person's name, so a chat_id
 *   can be told apart from the next) · messages_sent · messages_received
 *   · calls · spark_requests · spark_transactions · sessions ·
 *   media_failures.
 *
 * Privacy guard (hard rule): the export contains ONLY the owner's own
 * data, the other party's PUBLIC profile info (username / full name —
 * never their date of birth, email, or anything from profile_private),
 * and messages in chats the owner is a member of. Every query below
 * is checked against RLS before use:
 *   - messages: "messages_select_chat_member" — a member may read any
 *     message in their own chats, sent or received.
 *   - calls: "calls_select_participant" — caller or callee only.
 *   - chat_members: select is scoped to the caller's own chats; the
 *     explicit user_id filter is what makes it "only my chats"
 *     (see fetchChatList in services/chat-service.ts).
 *   - profiles (other party): only "id, username, full_name" — the
 *     public columns, never select("*").
 *   - user_sessions: "sessions_select_own" — owner only. The select
 *     names its columns explicitly and NEVER includes
 *     refresh_token_hash (T2: a token hash must never leave the DB
 *     in a download).
 *
 * Media: image/file/voice messages carry a real downloadable signed
 * URL (media_download_url) instead of just the file name. The URL
 * lives 7 days (MEDIA_DOWNLOAD_TTL_SECONDS = 604800) — the longest
 * window Supabase Storage allows; larger values are clamped. That
 * gives the owner time to save their files before the account is
 * deleted, and the expiry is stamped on every URL
 * (media_download_expires_at) so the owner can see it. A signed URL
 * is a bearer link: anyone who holds it can download that one file
 * until it expires — the export file itself must be kept private.
 * If a signed URL cannot be made for a file, the file name stays in
 * the export and the failure is recorded in media_failures — one bad
 * file never fails the whole export. Deleted messages (deleted_at
 * set) get no URL: their content is already wiped and the file is
 * due for orphan cleanup.
 */
const MEDIA_DOWNLOAD_TTL_SECONDS = 7 * 24 * 60 * 60; // 604800 — 7 days

export async function exportAccountData(): Promise<void> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  const MESSAGE_COLUMNS =
    "id, chat_id, sender_id, content, content_type, media_path, created_at, edited_at, deleted_at";

  // Step 1 — the user's own chats. chat_members select is scoped to
  // chats the caller belongs to; the explicit user_id filter is what
  // makes it "only my memberships" (fetchChatList pattern).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: memberships, error: membershipsError } = await (supabase.from("chat_members") as any)
    .select("chat_id")
    .eq("user_id", user.id);
  if (membershipsError) throw membershipsError;
  const chatIds = [...new Set(((memberships ?? []) as { chat_id: string }[]).map((m) => m.chat_id))];

  // An empty .in() list is not a valid query, so the chat-scoped
  // reads resolve to empty lists when the user has no chats yet.
  const emptyList = Promise.resolve({ data: [] as never[], error: null });

  // Step 2 — everything else, in parallel. RLS notes are in the
  // docstring above; each query stays inside its own policy.
  const [
    { data: profile },
    { data: privateData },
    { data: sentMessages },
    { data: receivedMessages },
    { data: chatRows },
    { data: otherMembers },
    { data: calls },
    { data: sparkRequests },
    { data: sparkTransactions },
    { data: sessions },
  ] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("profiles") as any).select("*").eq("id", user.id).maybeSingle(),
    // Owner-only table (migration 0012, T3): the export is the owner's
    // own data, so their birth date belongs in it — read it from
    // profile_private, where RLS restricts it to the owner. A missing
    // row (pre-0008 or OAuth account) exports as null, as before.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("profile_private") as any).select("date_of_birth").eq("user_id", user.id).maybeSingle(),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("messages") as any).select(MESSAGE_COLUMNS).eq("sender_id", user.id).order("created_at", { ascending: true }),
    chatIds.length > 0
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? (supabase.from("messages") as any).select(MESSAGE_COLUMNS).in("chat_id", chatIds).neq("sender_id", user.id).order("created_at", { ascending: true })
      : emptyList,
    chatIds.length > 0
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? (supabase.from("chats") as any).select("id, is_self_chat, created_at, last_message_at").in("id", chatIds)
      : emptyList,
    chatIds.length > 0
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? (supabase.from("chat_members") as any).select("chat_id, user_id").in("chat_id", chatIds).neq("user_id", user.id)
      : emptyList,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("calls") as any).select("id, caller_id, callee_id, call_type, status, started_at, answered_at, ended_at").or(`caller_id.eq.${user.id},callee_id.eq.${user.id}`).order("started_at", { ascending: true }),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("spark_requests") as any).select("*").or(`sender_id.eq.${user.id},receiver_id.eq.${user.id}`),
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("spark_transactions") as any).select("*").eq("user_id", user.id),
    // Owner-only (sessions_select_own). Columns named explicitly —
    // refresh_token_hash is NEVER exported (T2).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (supabase.from("user_sessions") as any).select("id, device_label, created_at, last_active_at, revoked_at").eq("user_id", user.id).order("last_active_at", { ascending: false }),
  ]);

  type ExportMessage = {
    id: string;
    chat_id: string;
    sender_id: string;
    content: string | null;
    content_type: string;
    media_path: string | null;
    created_at: string;
    edited_at: string | null;
    deleted_at: string | null;
  };
  type CallRow = {
    id: string;
    caller_id: string;
    callee_id: string;
    call_type: string;
    status: string;
    started_at: string;
    answered_at: string | null;
    ended_at: string | null;
  };

  const sent = ((sentMessages ?? []) as ExportMessage[]);
  const received = ((receivedMessages ?? []) as ExportMessage[]);
  const callList = ((calls ?? []) as CallRow[]);

  // Step 3 — the other party's PUBLIC profile info only (username /
  // full name), for chats and for calls. One lookup over the union of
  // counterpart ids, so a call with someone you never chatted with
  // still resolves.
  const counterpartIds = [
    ...new Set([
      ...(((otherMembers ?? []) as { user_id: string }[]).map((m) => m.user_id)),
      ...callList.map((c) => (c.caller_id === user.id ? c.callee_id : c.caller_id)),
    ]),
  ];
  let counterpartById = new Map<string, { username: string; full_name: string }>();
  if (counterpartIds.length > 0) {
    // The other people in the export: names only, read through the
    // profiles_public view (migration 0063, F6) — the profiles table
    // itself is owner-only for SELECT now.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: counterparts } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
      .select("id, username, full_name")
      .in("id", counterpartIds);
    counterpartById = new Map(
      (((counterparts ?? []) as { id: string; username: string; full_name: string }[]).map((p) => [
        p.id,
        { username: p.username, full_name: p.full_name },
      ])),
    );
  }

  const otherMemberByChat = new Map(
    (((otherMembers ?? []) as { chat_id: string; user_id: string }[]).map((m) => [m.chat_id, m.user_id])),
  );
  const chats = (((chatRows ?? []) as { id: string; is_self_chat: boolean; created_at: string; last_message_at: string }[]).map((chat) => {
    // A self-chat has no other member — the other party is the owner.
    const otherId = otherMemberByChat.get(chat.id) ?? null;
    const other = otherId ? counterpartById.get(otherId) : null;
    return {
      chat_id: chat.id,
      is_self_chat: chat.is_self_chat,
      other_user_id: otherId,
      other_username: other ? other.username : null,
      other_full_name: other ? other.full_name : null,
      created_at: chat.created_at,
      last_message_at: chat.last_message_at,
    };
  }));

  const callsWithOther = callList.map((call) => {
    const otherId = call.caller_id === user.id ? call.callee_id : call.caller_id;
    const other = counterpartById.get(otherId);
    return {
      ...call,
      is_outgoing: call.caller_id === user.id,
      other_user_id: otherId,
      other_username: other ? other.username : null,
      other_full_name: other ? other.full_name : null,
    };
  });

  // Step 4 — downloadable signed URLs for media, 7-day window. One
  // bad file never fails the export: the failure is recorded in
  // media_failures and the message keeps its file name + storage path.
  const mediaMessages = [...sent, ...received].filter((m) => m.media_path && !m.deleted_at);
  const mediaExpiresAt = new Date(Date.now() + MEDIA_DOWNLOAD_TTL_SECONDS * 1000).toISOString();
  const mediaFailures: { message_id: string; file_name: string | null; error: string }[] = [];
  const mediaUrlByMessage = new Map<string, string>();
  await Promise.all(
    mediaMessages.map(async (m) => {
      try {
        const { data, error } = await supabase.storage
          .from("chat-media")
          .createSignedUrl(m.media_path as string, MEDIA_DOWNLOAD_TTL_SECONDS);
        if (error || !data?.signedUrl) throw new Error(error?.message ?? "Could not create a download link.");
        mediaUrlByMessage.set(m.id, data.signedUrl);
      } catch (err) {
        mediaFailures.push({
          message_id: m.id,
          file_name: m.content,
          error: err instanceof Error ? err.message : "Could not create a download link.",
        });
      }
    }),
  );
  const withMediaLinks = (messages: ExportMessage[]) =>
    messages.map((m) => ({
      ...m,
      media_download_url: mediaUrlByMessage.get(m.id) ?? null,
      media_download_expires_at: mediaUrlByMessage.has(m.id) ? mediaExpiresAt : null,
    }));

  const exportData = {
    exported_at: new Date().toISOString(),
    email: user.email ?? null,
    profile: profile
      ? { ...profile, date_of_birth: (privateData as { date_of_birth: string | null } | null)?.date_of_birth ?? null }
      : profile,
    chats,
    messages_sent: withMediaLinks(sent),
    messages_received: withMediaLinks(received),
    calls: callsWithOther,
    spark_requests: sparkRequests ?? [],
    spark_transactions: sparkTransactions ?? [],
    sessions: sessions ?? [],
    media_failures: mediaFailures,
  };

  const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sparks-account-data-${new Date().toISOString().split("T")[0]}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
