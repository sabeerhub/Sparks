-- ============================================================================
-- Sparks — Migration 0021: self-chat + contact nicknames (drift, §6)
-- ─────────────────────────────────────────────────────────────────────────
-- SYSTEM-ANALYSIS.md §6: `chats.is_self_chat`, the
-- `get_or_create_self_chat` RPC, and the `contact_nicknames` table exist
-- in the code / live database but in NO migration. This migration writes
-- them down to match exactly what the code expects. Nothing in the app
-- code changes: services/chat-service.ts already calls all of this.
--
-- ─── 1. chats.is_self_chat ───────────────────────────────────────────────
-- Semantics, read from services/chat-service.ts:
--   • fetchChatList selects is_self_chat and, for a self-chat, shows
--     the user's OWN profile as the "other user" (the Saved Messages
--     row) instead of looking for a second member.
--   • A self-chat has exactly ONE member: the user themselves.
--     (The enforce_max_two_members trigger in 0001 already allows a
--     single-member chat; nothing else needs changing.)
--   • Default false, so every existing 1-to-1 chat is unaffected.
--
-- ─── 2. get_or_create_self_chat() ────────────────────────────────────────
-- Semantics, read from openSavedMessages() (no arguments, returns the
-- chat id as uuid) and fetchChatList:
--   • Return the user's existing self-chat if one exists, else create
--     one (chats row with is_self_chat = true + the single
--     chat_members row) and return its id.
--   • Reuse the MOST RECENTLY ACTIVE self-chat when more than one
--     exists. That matches fetchChatList, which collapses duplicate
--     self-chats to the most recently active one in the list.
--
-- ⚠️ VERIFY LIVE — the live RPC's reuse behaviour cannot be verified
-- from this repo (SYSTEM-ANALYSIS.md §6: the RPC "lives outside the
-- repo migrations, so its reuse behaviour can't be verified here").
-- The live database holds TWO self-chats for the test account
-- (fetchChatList comment, v1.10.0), which is what the client-side
-- dedupe exists for. This migration's version reuses the latest one
-- and never creates a second — but it cannot merge the two rows that
-- already exist live. After applying, check in the SQL Editor that
-- opening Saved Messages returns the same chat id the list shows:
--   select id, last_message_at from public.chats
--   where is_self_chat = true and created_by = '<your user id>'
--   order by last_message_at desc;
-- If two rows come back, the older one is dead weight: it stays
-- reachable by direct link and is harmless, but only a manual
-- cleanup (delete the older chats row — its messages go with it via
-- CASCADE, so back it up first if it holds anything) removes it.
-- A unique partial index (one self-chat per user) is deliberately NOT
-- added here: it would FAIL on the live database while the duplicate
-- exists. Add it only after the live duplicate is cleaned up.
--
-- ─── 3. contact_nicknames ────────────────────────────────────────────────
-- Semantics, read from getNickname / setNickname / getNicknamesMap:
--   • Columns: owner_id, contact_id, nickname, created_at,
--     updated_at. getNickname selects nickname where owner_id = me
--     and contact_id = X; setNickname upserts those four columns on
--     conflict (owner_id, contact_id) and DELETES the row when the
--     nickname is empty; getNicknamesMap selects contact_id, nickname
--     for the owner's rows.
--   • Primary key (owner_id, contact_id) — one nickname per contact
--     per owner, which is also the upsert conflict target the code
--     passes (onConflict: "owner_id,contact_id").
--   • Both ids reference profiles(id) ON DELETE CASCADE, so deleting
--     an account removes its nicknames both ways — matching what
--     delete_own_account (0014) already deletes explicitly as a
--     belt-and-braces guard.
--   • Nickname length: the code only trims; no length limit is
--     enforced client-side. The CHECK caps it at 80 characters
--     (same as full_name, 0001) so a tampered client cannot store an
--     unbounded string. CHECK (owner_id <> contact_id): a nickname
--     for yourself is meaningless and no caller sets one.
--   • RLS owner-only: a user reads/writes ONLY rows where
--     owner_id = auth.uid(). A nickname is private — the contact
--     themselves must never see it, and no other user may read it.
--
-- LOCAL ONLY — like 0006–0020, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. chats.is_self_chat ──────────────────────────────────────────────────
alter table public.chats
  add column if not exists is_self_chat boolean not null default false;

-- ─── 2. get_or_create_self_chat ─────────────────────────────────────────────
-- SECURITY DEFINER, like create_direct_chat (0003): inserting the
-- membership row for yourself is allowed by chat_members RLS, but the
-- reuse-or-create logic (one self-chat per user, latest wins) belongs
-- in the database so two concurrent opens cannot silently diverge.
-- Granted to `authenticated` only; the function pins everything to
-- auth.uid() and takes no arguments, so there is nothing to tamper
-- with. No block check: it is your own chat.
create or replace function public.get_or_create_self_chat()
returns uuid as $$
declare
  v_uid     uuid := auth.uid();
  v_chat_id uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  -- Reuse the most recently active self-chat (matches the client-side
  -- dedupe in fetchChatList, which keeps the latest self-chat row).
  select c.id into v_chat_id
  from public.chats c
  join public.chat_members cm on cm.chat_id = c.id
  where c.is_self_chat = true
    and cm.user_id = v_uid
  order by c.last_message_at desc nulls last, c.created_at desc
  limit 1;

  if v_chat_id is not null then
    return v_chat_id;
  end if;

  insert into public.chats (created_by, is_self_chat)
  values (v_uid, true)
  returning id into v_chat_id;

  insert into public.chat_members (chat_id, user_id)
  values (v_chat_id, v_uid);

  return v_chat_id;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.get_or_create_self_chat() to authenticated;

-- ─── 3. contact_nicknames ───────────────────────────────────────────────────
create table if not exists public.contact_nicknames (
  owner_id   uuid not null references public.profiles(id) on delete cascade,
  contact_id uuid not null references public.profiles(id) on delete cascade,
  nickname   text not null check (char_length(nickname) between 1 and 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (owner_id, contact_id),
  check (owner_id <> contact_id)
);

create index if not exists idx_contact_nicknames_owner
  on public.contact_nicknames (owner_id);

alter table public.contact_nicknames enable row level security;

-- Owner-only, all four operations: nicknames are private to the owner.
drop policy if exists "contact_nicknames_select_own" on public.contact_nicknames;
create policy "contact_nicknames_select_own"
  on public.contact_nicknames for select
  to authenticated
  using (owner_id = auth.uid());

drop policy if exists "contact_nicknames_insert_own" on public.contact_nicknames;
create policy "contact_nicknames_insert_own"
  on public.contact_nicknames for insert
  to authenticated
  with check (owner_id = auth.uid());

drop policy if exists "contact_nicknames_update_own" on public.contact_nicknames;
create policy "contact_nicknames_update_own"
  on public.contact_nicknames for update
  to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

drop policy if exists "contact_nicknames_delete_own" on public.contact_nicknames;
create policy "contact_nicknames_delete_own"
  on public.contact_nicknames for delete
  to authenticated
  using (owner_id = auth.uid());
