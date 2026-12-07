-- ============================================================================
-- Sparks — Migration 0038: upload hardening (H5 + H6, security review
-- 2026-12-07)
-- ─────────────────────────────────────────────────────────────────────────
-- H5 — THE HOLE: the app's upload route (/api/upload) sniffs file types,
-- caps size at 25 MB, and bans executables/HTML/SVG — but any chat
-- member could upload straight to Storage with their own login,
-- skipping the route entirely: no size cap, no type check. An
-- evil.html or script-carrying SVG (or a multi-gigabyte file) could
-- be uploaded directly, then sent as a normal message.
--
-- H5 — THE FIX, three parts:
--   1. The route becomes the ONLY writer: it stores via a service-role
--      client (app/api/upload/route.ts, changed with this migration)
--      and the client INSERT policy on chat-media is DROPPED below,
--      so a direct upload from a user session is refused.
--   2. An upload ledger (new table below) records every file the route
--      stores: who uploaded it, to which chat, the path, the verified
--      MIME, and the size. WHY A LEDGER: service-role uploads carry no
--      user owner in storage.objects (the owner column is set from the
--      caller's JWT, and the service-role key has no user), so the old
--      send_message check `o.owner = auth.uid()` would refuse EVERY
--      media message once the route switches to the service role. The
--      ledger is the ownership record instead — written by the route
--      at upload time, read only by SECURITY DEFINER functions.
--      send_message's media check below is redefined to verify the
--      ledger (this user, this chat, this path) AND that the storage
--      object still exists with a matching MIME. Dropping the owner
--      check without the ledger would let anyone re-attach any file
--      already in the chat — the ledger keeps the original guarantee
--      (only your own uploads are attachable).
--   3. The ledger is pruned by prune_upload_ledger() (24h, unreferenced
--      rows only — same window as cleanup_orphaned_uploads, 0016).
--      The cron route calls it daily (app/api/cron/cleanup/route.ts).
--
-- H6 — THE HOLE: /api/upload had no rate limiting and no per-user
-- quota. Any signed-in user could fire unlimited 25 MB uploads; the
-- message rate limit never applied (uploads never become messages)
-- and orphan cleanup only deletes them after 24 hours. A throwaway
-- account could fill project storage (~150 GB/hour at 100 × 25 MB
-- a minute) until uploads fail for everyone.
--
-- H6 — THE FIX: upload_rate_log + can_upload_file(), mirroring the
-- message_rate_log / can_send_message() pattern exactly (0001, 0003):
-- 10 uploads per rolling 60 seconds per user, enforced in the route
-- (429 past the limit). The quota is a rolling 24-hour window on the
-- ledger (100 MB per user per day — the route sums size_bytes itself;
-- no extra function needed). Both numbers are STARTING POINTS the
-- owner can change (constants in app/api/upload/route.ts). The ledger
-- is also what makes the quota measurable: with service-role uploads,
-- storage.objects.owner carries no user, so only the ledger knows
-- who stored how much.
--
-- LIVE CHECK REQUIRED (do not assume): the policy dropped below must
-- match the policy actually on the live chat-media bucket. Migration
-- 0022's header warns a hand-created live policy with a different
-- name would survive the migration. BEFORE running this migration,
-- list the live storage policies and confirm a policy named
-- "storage_insert_chat_member" exists on storage.objects for the
-- chat-media bucket. If the live bucket has a differently-named
-- INSERT policy, drop that one instead (and tell the reviewer — the
-- migration file must be corrected first).
--
-- DEPLOY ORDER: run this migration BEFORE deploying the app code.
-- The new route code requires the ledger table and the dropped INSERT
-- policy; the old route code (user-session upload) stops working the
-- moment the INSERT policy is dropped — so migration and code deploy
-- together, never one without the other. SUPABASE_SERVICE_ROLE_KEY
-- must be set in Vercel (it already is, from the 4 Dec security work
-- — verify it is still there before deploying).
--
-- LOCAL ONLY — like 0006–0037, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. upload_ledger — who uploaded what ───────────────────────────────────
create table if not exists public.upload_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id uuid not null references public.chats(id) on delete cascade,
  path text not null,
  mime_type text not null,
  size_bytes bigint not null,
  created_at timestamptz not null default now()
);

comment on table public.upload_ledger is
  'Every file the upload route stores (H5, 0038). The ownership record for chat-media files: the route writes it with the service role at upload time, and send_message reads it to prove a file belongs to the sender. No client policy — only the service role and SECURITY DEFINER functions touch it.';

-- One ledger row per stored file.
create unique index if not exists upload_ledger_path_uidx
  on public.upload_ledger (path);

-- The quota query (H6): this user's stored bytes in the last 24 hours.
create index if not exists upload_ledger_user_time_idx
  on public.upload_ledger (user_id, created_at desc);

alter table public.upload_ledger enable row level security;
-- No policies on purpose: clients can neither read nor write ledger
-- rows. The route writes with the service role (bypasses RLS);
-- send_message reads as SECURITY DEFINER (bypasses RLS).

-- ─── 2. upload_rate_log + can_upload_file — H6 rate limit ───────────────────
-- Mirrors message_rate_log (0001) and can_send_message() (0003).
create table if not exists public.upload_rate_log (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  uploaded_at timestamptz not null default now()
);

create index if not exists idx_upload_rate_log_user_time
  on public.upload_rate_log (user_id, uploaded_at desc);

alter table public.upload_rate_log enable row level security;

drop policy if exists "upload_rate_log_select_own" on public.upload_rate_log;
create policy "upload_rate_log_select_own"
  on public.upload_rate_log for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "upload_rate_log_insert_own" on public.upload_rate_log;
create policy "upload_rate_log_insert_own"
  on public.upload_rate_log for insert
  to authenticated
  with check (user_id = auth.uid());

-- Server-side rate-limit backstop (the route also checks before
-- uploading). Sliding 60s window, default cap 10 uploads/minute.
-- 10 × 25 MB a minute is still a lot — the 100 MB/day quota (H6,
-- enforced in the route from the ledger) is the real backstop.
create or replace function public.can_upload_file(p_limit int default 10)
returns boolean as $$
  select count(*) < p_limit
  from public.upload_rate_log
  where user_id = auth.uid()
    and uploaded_at > now() - interval '60 seconds';
$$ language sql security definer stable set search_path = public, pg_temp;

revoke all on function public.can_upload_file(int) from public;
grant execute on function public.can_upload_file(int) to authenticated;

-- ─── 3. Prune functions (cron, service_role only — 0016 pattern) ────────────
create or replace function public.prune_upload_ledger()
returns integer as $$
declare
  v_deleted integer;
begin
  -- Same 24-hour window as cleanup_orphaned_uploads (0016): a
  -- legitimate upload is referenced by its message within seconds,
  -- so anything older with no message pointing at it is an orphan.
  delete from public.upload_ledger l
  where l.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.messages m where m.media_path = l.path
    );
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

create or replace function public.prune_upload_rate_log()
returns integer as $$
declare
  v_deleted integer;
begin
  -- Only the last 60 seconds are ever read; a day of margin is
  -- plenty for a daily cron.
  delete from public.upload_rate_log
  where uploaded_at < now() - interval '1 day';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

revoke execute on function public.prune_upload_ledger() from public;
revoke execute on function public.prune_upload_rate_log() from public;
grant execute on function public.prune_upload_ledger() to service_role;
grant execute on function public.prune_upload_rate_log() to service_role;

-- ─── 4. Drop the client INSERT policy on chat-media ─────────────────────────
-- After this, a direct upload from a user session is refused. The
-- route (service role) is the only writer. SELECT (membership) and
-- DELETE (owner-only) are untouched. See the LIVE CHECK note in the
-- header — confirm this policy name matches the live bucket first.
drop policy if exists "storage_insert_chat_member" on storage.objects;

-- ─── 5. send_message — 0035 body + ledger-based media check ─────────────────
-- The media verification changes: ownership now comes from the ledger
-- (see the header — service-role uploads carry no user owner), while
-- existence + MIME still come from storage.objects. Every other check
-- is exactly as in 0035. DROP FIRST per repo pattern; GRANT re-applied.
drop function if exists public.send_message(uuid, text, text, text, uuid);

create or replace function public.send_message(
  p_chat_id uuid,
  p_content text,
  p_content_type text default 'text',
  p_media_path text default null,
  p_reply_to_id uuid default null
)
returns jsonb as $$
declare
  v_message_id uuid;
  v_mime text;
  v_other_id uuid;
begin
  if not public.is_chat_member(p_chat_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'not_member', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'not_a_member', 'message', 'Not a member of this chat');
  end if;

  -- The other member of this chat, if there is one. A self-chat has
  -- no other member (v_other_id stays null) and is exempt from the
  -- two checks below — it rests on no Spark Request and no block.
  select user_id into v_other_id
  from public.chat_members
  where chat_id = p_chat_id
    and user_id <> auth.uid()
  limit 1;

  -- H2 (0035): a blocked user cannot message you.
  if v_other_id is not null and public.is_blocked_by(v_other_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'blocked_by_other_member', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to message this user');
  end if;

  -- H1 (0034) defence in depth: a message needs an accepted Spark
  -- Request with the other member.
  if v_other_id is not null and not public.has_accepted_spark(v_other_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'no_accepted_spark', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'no_accepted_spark', 'message', 'Send a Spark Request first to message this user');
  end if;

  if not public.can_send_message() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'message_rate_limit', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  -- T15: a reply must quote a message in THIS chat. A NULL
  -- reply_to_id stays allowed (not a reply). Without this, a message
  -- could quote a message from a different chat the sender also
  -- belongs to.
  if p_reply_to_id is not null and not exists (
    select 1 from public.messages
    where id = p_reply_to_id
      and chat_id = p_chat_id
  ) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'reply_cross_chat', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'reply_cross_chat', 'message', 'Reply target is not a message in this chat');
  end if;

  -- T10: 4096 characters, the Telegram standard for chat text.
  if p_content is not null and char_length(p_content) > 4096 then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'message_too_long', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'message_too_long', 'message', 'Message too long — maximum 4096 characters');
  end if;

  -- T9: a media_path must belong to this chat, exist, and be yours.
  if p_media_path is not null then
    if p_content_type = 'text' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'text_with_media', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'text_with_media', 'message', 'Text messages cannot carry a media file');
    end if;

    if split_part(p_media_path, '/', 1) <> p_chat_id::text then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_chat', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_wrong_chat', 'message', 'media_path does not belong to this chat');
    end if;

    -- H5 (0038): ownership comes from the upload ledger, not
    -- storage.objects.owner. The route stores via the service role
    -- (the only writer), and service-role uploads carry no user
    -- owner — so a ledger row for THIS user, THIS chat, THIS path is
    -- the proof the file is theirs. A file with no ledger row (a
    -- direct upload from before this migration, or a forged path)
    -- cannot be attached.
    if not exists (
      select 1 from public.upload_ledger l
      where l.path = p_media_path
        and l.user_id = auth.uid()
        and l.chat_id = p_chat_id
    ) then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_found', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_found', 'message', 'media_path does not exist or was not uploaded by you');
    end if;

    -- The file must still exist in Storage, and its stored MIME
    -- (set by the route to the sniffed type) must match the kind.
    select o.metadata ->> 'mimetype' into v_mime
    from storage.objects o
    where o.bucket_id = 'chat-media'
      and o.name = p_media_path;

    if v_mime is null then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_found', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_found', 'message', 'media_path does not exist or was not uploaded by you');
    end if;

    if p_content_type = 'image' and v_mime not like 'image/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_image', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_image', 'message', 'media_path is not an image');
    end if;

    if p_content_type = 'voice' and v_mime not like 'audio/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_audio', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_audio', 'message', 'media_path is not audio');
    end if;

    if p_content_type = 'file' and (v_mime like 'image/%' or v_mime like 'audio/%') then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_kind', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_wrong_kind', 'message', 'media_path is an image or audio file, not a document');
    end if;
  end if;

  insert into public.messages (chat_id, sender_id, content, ciphertext, iv, content_type, media_path, reply_to_id)
  values (p_chat_id, auth.uid(), p_content, null, null, p_content_type, p_media_path, p_reply_to_id)
  returning id into v_message_id;

  insert into public.message_rate_log (user_id) values (auth.uid());

  update public.chats set last_message_at = now() where id = p_chat_id;

  return jsonb_build_object('ok', true, 'message_id', v_message_id);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_message(uuid, text, text, text, uuid) to authenticated;
