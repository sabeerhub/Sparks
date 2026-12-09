-- ============================================================================
-- Sparks — Migration 0060: F4 + F5 + F13 (Cloudflare security-audit run,
-- 2026-12-09)
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLES (audit F4, F5, F13 — all CONFIRMED in code, see
-- research_notes/cloudflare-security-audit-20261209/NOTES.md):
--
--   F4 — Message edits are unrestricted. The messages UPDATE policy
--   (0002, redefined in 0058 with only the F3 status block) checks
--   only "you are the sender". A tampered client can update ANY column
--   of its own message: chat_id (move it to another chat), created_at
--   (backdate), content (far over the 4,096 limit send_message
--   enforces), media_path (repoint its file), reply_to_id, sender_id,
--   content_type, deleted_at, is_forwarded. No BEFORE UPDATE trigger
--   on messages exists in migrations 0001–0059 (verified by grep).
--
--   F5 — Any user can self-join any under-full chat. The
--   chat_members INSERT policy (0002, redefined in 0058 with only the
--   F3 status block) checks only user_id = auth.uid(). Two-person
--   chats are protected only because they are already full — but a
--   self-chat ("Saved Messages", 1 member, 0021) and any chat where
--   the other person deleted it for themselves have one free seat.
--   Joining makes you a member, so message history and stored media
--   become readable. No later migration drops this policy (verified
--   by grep).
--
--   F13 — The 30-day username/full-name limit can be bypassed by
--   resetting its own timestamp columns. The 0048 guard trigger only
--   acts when the NAME itself changes, and stamps
--   new.username_updated_at := now(). Nothing stops the user from
--   rewriting that timestamp itself: update
--   {username_updated_at: null} (name unchanged, trigger silent) then
--   update {username: 'new-name'} (old timestamp null, check passes).
--   Same for full name. The sibling guards — prevent_deletion_flag_
--   change (0036), prevent_account_status_change (0039),
--   prevent_verified_badge_change (0033/0047) — all explicitly raise
--   on direct changes to their protected columns. The name-change
--   guard is the only one that does not protect its own timestamp
--   columns.
--
-- THE FIXES, in this migration:
--
--   F4 — a BEFORE UPDATE trigger on messages (guard_message_update).
--   The audit's one-liner says "only content + edited_at", but the
--   app has THREE legitimate client update paths, all verified in
--   services/message-service.ts, and the trigger allows exactly those
--   three — everything else is immutable:
--     • editMessage (line 246): content + edited_at.
--     • deleteMessage (line 310): content + deleted_at (soft delete:
--       wipes content, keeps the tombstone row). deleted_at may only
--       be SET, never cleared — no un-delete — and once a message is
--       deleted its content cannot be edited back in.
--     • markForwarded (line 326): is_forwarded, false -> true only.
--   content is capped at 4,096 characters, the same limit and the
--   same error text as send_message (0015). Immutable: chat_id,
--   sender_id, created_at, media_path, reply_to_id, content_type,
--   ciphertext, iv. No role exemption: no server path updates
--   message rows — zero `update public.messages` in any migration,
--   the delete-account Edge Function only SELECTs from messages, and
--   /api/push/send only SELECTs. (A future admin-moderation RPC that
--   edits a message would need to account for this trigger.)
--
--   F5 — the chat_members INSERT policy is dropped. Memberships are
--   created only inside the SECURITY DEFINER RPCs, so they are
--   unaffected by the drop: create_direct_chat (0003, block-checked,
--   reuses an existing chat) and get_or_create_self_chat (0021,
--   Saved Messages). Verified by grep: no direct `.insert(` on
--   chat_members exists anywhere in the app code or in
--   supabase/functions — the only chat_members writes in
--   services/chat-service.ts are UPDATEs (pin/mute/archive, lines
--   146/155/164) and a DELETE (leave chat, line 174), whose own
--   policies stay untouched. There is no group-chat creation path in
--   the code (is_group is only ever read).
--
--   F13 — guard_profile_name_change (0048) is redefined with two new
--   checks at the top, in the sibling guards' style
--   (current_user not in ('postgres', 'service_role')): a client-role
--   change to username_updated_at / full_name_updated_at WITHOUT a
--   name change is refused. The two-step bypass (reset the timestamp,
--   then rename) is now blocked at step one. The one-statement
--   variant (rename + reset the timestamp together) was never a
--   bypass: the 30-day branch reads OLD.username_updated_at, the
--   value stored before the update, so a client-supplied timestamp
--   in the same statement is ignored and the guard stamps now()
--   itself. Legitimate name changes are unaffected: the guard stamps
--   the timestamp only when the name changed, which is exactly the
--   case the new checks exempt.
--
-- Live verification (after applying, before trusting it):
--   -- F4: as a test user, edit your own message to 5,000 chars — must
--   --   fail; edit it to 100 chars — must work and show edited_at;
--   --   try updating chat_id / created_at / media_path / sender_id on
--   --   your own message — must fail; delete a message — must work.
--   -- F5: as a test user, insert into chat_members for a 1-member
--   --   chat you are not in — must fail; start a new direct chat and
--   --   open Saved Messages — both must still work.
--   -- F13: as a test user, update {username_updated_at: null} with no
--   --   name change — must fail; change your username after 30 days
--   --   — must work and stamp the new timestamp.
-- ============================================================================

-- ─── F4 — BEFORE UPDATE trigger on messages ────────────────────────────────
create or replace function public.guard_message_update()
returns trigger as $$
begin
  -- Identity / placement / file columns are immutable after insert.
  -- A message cannot be moved to another chat, backdated, repointed
  -- at another file, re-typed, or re-attributed to another sender.
  if new.chat_id is distinct from old.chat_id
     or new.sender_id is distinct from old.sender_id
     or new.created_at is distinct from old.created_at
     or new.media_path is distinct from old.media_path
     or new.reply_to_id is distinct from old.reply_to_id
     or new.content_type is distinct from old.content_type
     or new.ciphertext is distinct from old.ciphertext
     or new.iv is distinct from old.iv then
    raise exception 'Only message content, edit time, delete time and the forwarded flag can change.';
  end if;

  -- Soft delete is one-way: deleted_at may only be set, never cleared,
  -- and a deleted message's content cannot be edited back in.
  -- (deleteMessage sets content + deleted_at together while
  -- old.deleted_at is null, so it passes both checks below.)
  if old.deleted_at is not null
     and new.deleted_at is distinct from old.deleted_at then
    raise exception 'A deleted message cannot be restored.';
  end if;
  if old.deleted_at is not null
     and new.content is distinct from old.content then
    raise exception 'A deleted message cannot be edited.';
  end if;

  -- The forwarded flag is one-way too: false -> true only
  -- (markForwarded, services/message-service.ts:326).
  if new.is_forwarded is distinct from old.is_forwarded
     and not (old.is_forwarded is not true and new.is_forwarded is true) then
    raise exception 'The forwarded flag can only be set, never cleared.';
  end if;

  -- Same 4,096-character limit (and error text) as send_message (0015).
  -- Edits used to bypass it entirely (SECURITY_MODEL.md T10 residual).
  if new.content is not null and char_length(new.content) > 4096 then
    raise exception 'Message too long — maximum 4096 characters' using errcode = '22001';
  end if;

  return new;
end;
$$ language plpgsql set search_path = public, pg_temp;

drop trigger if exists trg_messages_update_guard on public.messages;
create trigger trg_messages_update_guard
  before update on public.messages
  for each row execute function public.guard_message_update();

-- ─── F5 — drop direct INSERT on chat_members ───────────────────────────────
-- Memberships are created only inside the SECURITY DEFINER RPCs
-- create_direct_chat (0003) and get_or_create_self_chat (0021).
-- The SELECT / UPDATE (pin/mute/archive) / DELETE (leave chat)
-- policies stay exactly as they are.
drop policy if exists "chat_members_insert_self_only" on public.chat_members;

-- ─── F13 — guard the name-change timestamps in the 0048 trigger ───────────
-- Redefines guard_profile_name_change in full (the 0048 body, plus the
-- two new checks at the top). The existing trigger
-- trg_profiles_name_change_guard keeps working — it is dropped and
-- recreated below for idempotency, matching 0048's own style.
create or replace function public.guard_profile_name_change()
returns trigger as $$
declare
  v_holder uuid;
begin
  -- F13: the 30-day clock is the guard's own memory. A client that
  -- rewrites the timestamp column resets the clock, so any client-role
  -- change to the timestamp WITHOUT a name change is refused — the
  -- same pattern as prevent_deletion_flag_change (0036) and
  -- prevent_account_status_change (0039). The guard's own stamping
  -- below only runs when the name changed, so legitimate renames
  -- never trip this check; and a rename + timestamp reset in one
  -- statement still reads OLD.username_updated_at in the 30-day
  -- branch, so it cannot bypass either.
  if new.username_updated_at is distinct from old.username_updated_at
     and new.username is not distinct from old.username
     and current_user not in ('postgres', 'service_role') then
    raise exception 'username_updated_at can only be changed by the name-change guard';
  end if;
  if new.full_name_updated_at is distinct from old.full_name_updated_at
     and new.full_name is not distinct from old.full_name
     and current_user not in ('postgres', 'service_role') then
    raise exception 'full_name_updated_at can only be changed by the name-change guard';
  end if;

  -- Username change: 30-day limit, then the 14-day hold.
  if new.username is distinct from old.username then
    if old.username_updated_at is not null
       and old.username_updated_at > now() - interval '30 days' then
      raise exception 'You can change your username once every 30 days.';
    end if;
    -- Held for its owner for 14 days: anyone else is refused.
    select user_id into v_holder
    from public.username_history
    where old_username = lower(new.username)
      and changed_at > now() - interval '14 days'
    order by changed_at desc
    limit 1;
    if v_holder is not null and v_holder <> old.id then
      raise exception 'That username was used recently. Try a different one.';
    end if;
    new.username_updated_at := now();
    -- Record the old name, so it is held for 14 days.
    insert into public.username_history (user_id, old_username)
    values (old.id, old.username);
  end if;

  -- Full-name change: same 30-day limit, own stamp. The name's
  -- format (1–80 chars, 0001 CHECK) is unchanged.
  if new.full_name is distinct from old.full_name then
    if old.full_name_updated_at is not null
       and old.full_name_updated_at > now() - interval '30 days' then
      raise exception 'You can change your name once every 30 days.';
    end if;
    new.full_name_updated_at := now();
  end if;

  return new;
end;
$$ language plpgsql set search_path = public, pg_temp;

drop trigger if exists trg_profiles_name_change_guard on public.profiles;
create trigger trg_profiles_name_change_guard
  before update on public.profiles
  for each row execute function public.guard_profile_name_change();
