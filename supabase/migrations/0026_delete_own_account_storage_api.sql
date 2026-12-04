-- ============================================================================
-- Sparks — Migration 0026: delete_own_account rework (T13, Storage API)
-- ─────────────────────────────────────────────────────────────────────────
-- WHY THIS EXISTS: migration 0014 defined `delete_own_account()` with a
-- direct `delete from storage.objects where owner = auth.uid()` to remove
-- the caller's files from the chat-media and avatars buckets. That
-- statement FAILED LIVE on 2026-12-04 (HTTP 403, code 42501:
-- "Direct deletion from storage tables is not allowed. Use the Storage
-- API instead."). Supabase forbids direct DELETE on storage.objects
-- from SQL — the whole function failed and NOTHING was deleted, so a
-- user who asked to delete their account could not delete it. The
-- 0014 implementation was never verified live; the live probe that
-- found this is recorded in docs/SECURITY_MODEL.md (T13).
--
-- Fix: the database function no longer touches storage at all. File
-- deletion moved to the `delete-account` Edge Function, which deletes
-- the caller's files through the Storage API (the only supported way)
-- and then calls this RPC to delete the database rows + the auth user.
-- The Edge Function fails closed: if file deletion fails, the account
-- is NOT deleted. This migration only redefines the RPC — the
-- `delete from auth.users` and the guarded contact_nicknames /
-- spark_transactions deletes are unchanged, and the cascade audit
-- from 0014 still applies (every FK below is ON DELETE CASCADE):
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
-- Known consequence, unchanged from 0014: deleting the account also
-- deletes the 1-to-1 chats that user created — and with them the other
-- member's messages in those chats. A chat whose other member is gone
-- is unusable anyway, and the delete confirmation already says
-- "profile, messages, Sparks, and all data", so this matches what the
-- user agreed to. Chats the OTHER user created survive with the other
-- member's messages in them.
--
-- DOCUMENTED RESIDUAL (files): the Edge Function deletes the files
-- referenced by the user's sent messages (their `media_path` values)
-- plus their avatar. An upload that never became a message (an orphan
-- upload, T9) has no message row pointing at it, so the Edge Function
-- cannot find it by owner — `list()` never returns the owner — and it
-- is left for the 24-hour orphan cleanup job (0016), exactly like any
-- other orphan upload. Files OTHER users sent the deleted user stay
-- owned by their senders and are untouched.
--
-- DEPLOY ORDER — the Edge Function and this migration must land
-- together, before the app code that calls the function:
--   1. Run THIS migration (0026) in the Supabase SQL Editor.
--   2. Deploy the `delete-account` Edge Function
--      (`supabase functions deploy delete-account`).
--   3. Deploy the app code (services/account-service.ts calls the
--      function instead of the RPC directly).
-- Until step 3, the old app code still calls this RPC directly: with
-- 0026 live, that path deletes the account and the database rows but
-- leaves the files behind (orphan job covers chat-media within 24h;
-- the avatar is left until the owner deletes it by hand). Keep the
-- window between steps 1 and 3 short. Do NOT run 0026 before the
-- Edge Function exists — the function is what deletes the files.
--
-- LOCAL ONLY — like 0006–0025, this is written for the project, not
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
-- Storage is deliberately NOT touched here: direct DELETE on
-- storage.objects is forbidden by Supabase (live failure, 2026-12-04)
-- and the delete-account Edge Function owns file deletion through the
-- Storage API. See the header.
create or replace function public.delete_own_account()
returns void as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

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
