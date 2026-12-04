-- ============================================================================
-- Sparks — Migration 0014: delete_own_account RPC (T13)
-- ─────────────────────────────────────────────────────────────────────────
-- Before this migration, services/account-service.ts deleteOwnAccount()
-- called the RPC `delete_own_account`, and Settings → Account offered
-- deletion with a typed "DELETE" confirmation — but NO migration in
-- this repo defined that function (SYSTEM-ANALYSIS.md §5 T13). The
-- call failed at runtime unless the function had been created by hand
-- in the live dashboard, which is unreviewed and unversioned. A user
-- who wanted their data deleted could not delete it, while the owner
-- believed deletion worked.
--
-- Fix: define the function here, in the repo, SECURITY DEFINER, granted
-- to `authenticated` only. It deletes the caller's own row from
-- auth.users (where id = auth.uid()) and nothing else directly — every
-- other user-owned row goes away through the foreign-key cascades
-- below, which were verified table by table from the migrations.
--
-- ─── Cascade audit (read from 0001–0013, not assumed) ────────────────────
-- Deleting auth.users cascades first to public.profiles
-- (profiles.id references auth.users(id) ON DELETE CASCADE, 0001),
-- and from profiles to everything else — every FK below is
-- ON DELETE CASCADE unless noted:
--   profiles                    -> auth.users CASCADE (0001)
--   chats.created_by            -> profiles CASCADE (0001)
--   chat_members                -> chats CASCADE, profiles CASCADE (0001)
--   blocked_users               -> profiles CASCADE, both sides (0001)
--   messages                    -> chats CASCADE, sender CASCADE (0001);
--                                  reply_to_id is ON DELETE SET NULL (0001)
--   message_receipts            -> messages CASCADE, profiles CASCADE (0001)
--   message_reactions           -> messages CASCADE, profiles CASCADE (0001)
--   typing_status               -> chats CASCADE, profiles CASCADE (0001)
--   user_sessions               -> profiles CASCADE (0001)
--   message_rate_log            -> profiles CASCADE (0001)
--   spark_requests              -> profiles CASCADE, both sides (0005)
--   calls                       -> profiles CASCADE, both sides (0006)
--   notifications.user_id       -> profiles CASCADE (0006);
--                                  related_chat_id / related_user_id are
--                                  ON DELETE SET NULL (0006)
--   call_rate_log               -> profiles CASCADE (0009)
--   profile_private             -> profiles CASCADE (0012)
--   username_availability_checks: NO user FK at all — rows are keyed by
--                                  username text + checked_at (0013), not
--                                  by user, and are pruned to the last
--                                  hour on every is_username_available()
--                                  call. Nothing user-owned to cascade.
-- No ALTER TABLE was needed: no user-owned table in the migrations
-- lacks a cascade. (If a future table references profiles without
-- ON DELETE CASCADE, it must be fixed here first — deletion would
-- otherwise fail on the FK instead of silently orphaning rows.)
--
-- KNOWN CONSEQUENCE, pre-existing schema (not changed here):
-- chats.created_by is ON DELETE CASCADE, so deleting the account also
-- deletes the 1-to-1 chats that user created — and with them the other
-- member's messages in those chats (messages.chat_id CASCADE). A chat
-- whose other member is gone is unusable anyway, and the delete
-- confirmation already says "profile, messages, Sparks, and all
-- data", so this matches what the user agreed to. Chats the OTHER
-- user created survive with the other member's messages in them.
--
-- ─── Tables with NO migration (handled explicitly, guarded) ─────────────
-- Two tables the app reads exist in code but in no migration
-- (SYSTEM-ANALYSIS.md §6), so their FKs cannot be verified from the
-- repo — the function deletes their rows explicitly instead of relying
-- on a cascade that may not exist live:
--   contact_nicknames (owner_id / contact_id, services/chat-service.ts):
--     delete where owner_id = uid OR contact_id = uid — the user's own
--     nicknames AND other users' nicknames for the deleted user.
--   spark_transactions (user_id, services/account-service.ts export):
--     delete where user_id = uid.
-- Both deletes are guarded by to_regclass(): on a fresh database built
-- from these migrations alone neither table exists, and an unguarded
-- DELETE would make the whole function fail. If the table exists live,
-- its rows are deleted; if it does not, the delete is skipped.
--
-- ─── Storage (chat-media + avatars buckets) ──────────────────────────────
-- Storage files do NOT cascade via FKs. The function deletes the
-- caller's storage.objects metadata rows (owner = auth.uid()) in both
-- buckets — chat-media uploads (path {chatId}/{file}, owner = uploader,
-- services/media-service.ts) and avatars ({userId}/avatar.jpg,
-- services/chat-service.ts uploadAvatar). SECURITY DEFINER bypasses
-- Storage RLS — the same basis migration 0006 relies on for
-- get_storage_usage() reading storage.objects.
-- DOCUMENTED RESIDUAL: deleting a storage.objects row removes the
-- metadata, so no URL or signed URL can ever be issued for that file
-- again — but it does NOT delete the underlying file bytes from the
-- storage backend; only the Storage API does that. The bytes of a
-- deleted user's files may therefore remain in the bucket backend,
-- unreachable, until purged via the dashboard / Storage API. Same
-- class of orphan as the T9 orphan uploads; recorded here, not hidden.
-- Files OTHER users sent the deleted user stay owned by their senders
-- and are untouched.
--
-- DEPLOY ORDER — safe either way, but run this FIRST:
--   Run THIS migration in the Supabase SQL Editor, after 0013, then
--   deploy the app code. The client call is unchanged
--   (supabase.rpc("delete_own_account"), no arguments), so old and new
--   code call the same function; until this migration runs, the delete
--   button fails exactly as it does today.
--
-- LOCAL ONLY — like 0006–0013, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner in the
-- order above.
-- ============================================================================

-- ─── 1. delete_own_account: the only way to delete an account ──────────────
-- Caller can delete ONLY their own account: the delete is pinned to
-- auth.uid(), there are no parameters to tamper with, and the grant is
-- `authenticated` only (never anon). Deleting auth.users is what
-- invalidates the user's sessions server-side — no separate sign-out
-- step is needed. The typed "DELETE" confirmation lives in the UI
-- (app/(settings)/settings/account/page.tsx); the database does not
-- re-ask, it just deletes.
create or replace function public.delete_own_account()
returns void as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  -- Storage metadata first: once auth.users is gone the cascades run,
  -- and there is no reason to leave file rows pointing at a deleted
  -- user. See the header for the byte-level residual.
  delete from storage.objects
  where owner = v_uid
    and bucket_id in ('chat-media', 'avatars');

  -- Tables with no migration (guarded — they may not exist on a fresh
  -- database built from these migrations alone).
  if to_regclass('public.contact_nicknames') is not null then
    delete from public.contact_nicknames
    where owner_id = v_uid or contact_id = v_uid;
  end if;

  if to_regclass('public.spark_transactions') is not null then
    delete from public.spark_transactions
    where user_id = v_uid;
  end if;

  -- Everything else cascades from here: auth.users -> profiles ->
  -- chats, chat_members, blocked_users, messages (+ receipts,
  -- reactions, typing), user_sessions, message_rate_log,
  -- spark_requests, calls, notifications, call_rate_log,
  -- profile_private (see the cascade audit in the header).
  delete from auth.users where id = v_uid;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.delete_own_account() to authenticated;

-- No CREATE POLICY in this migration: the function is the access
-- control (auth.uid() + authenticated grant), so the DROP POLICY rule
-- does not apply here.
