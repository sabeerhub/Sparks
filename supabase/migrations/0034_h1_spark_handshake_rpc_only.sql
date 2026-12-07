-- ============================================================================
-- Sparks — Migration 0034: Spark handshake is RPC-only (H1, security
-- review 2026-12-07) + send_message defence in depth
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLE (review H1): Sparks promises "nobody can message you until
-- you accept their Spark request", but that promise lived only in the
-- app's screens. The spark_requests table was directly writable: the
-- INSERT policy (0005) only checked sender_id = auth.uid() with no
-- constraint on status, so anyone could insert a row with
-- status = 'accepted' and skip every check send_spark_request does
-- (self-request, block, already-connected, 24-hour resend, 100/week).
-- The UPDATE policy let the receiver set any status directly (also
-- review M9: accepted-but-no-chat, or flipping accepted back).
-- Once a forged 'accepted' row exists, has_accepted_spark() returns
-- true and create_direct_chat opens a chat with a stranger.
--
-- THE FIX, two parts:
--   1. DROP the direct INSERT and UPDATE policies on spark_requests.
--      All writes now go through send_spark_request() /
--      respond_to_spark_request() — both SECURITY DEFINER, so they
--      bypass RLS and keep working. The app never writes this table
--      directly (verified by grep: only SELECTs and the two RPC calls
--      in services/spark-service.ts, services/chat-service.ts,
--      services/account-service.ts). The SELECT policy stays — the
--      parties still read their own requests, and the Activity page's
--      realtime subscription still works.
--   2. Defence in depth: send_message now refuses when the sender has
--      no accepted Spark with the other chat member (self-chat exempt
--      — it has no other member). This closes the path even if a chat
--      somehow exists without an accepted request.
--
-- ALREADY PRESENT — NO CHANGE: create_direct_chat ALREADY refuses
-- strangers. The review cited 0003's version (no check), but 0005
-- redefined the function WITH the has_accepted_spark check, and no
-- later migration touched it (verified by grep: only 0003, 0004-alter,
-- 0005 mention create_direct_chat). The live function is 0005's.
-- This migration does not redefine it.
--
-- LEGACY-CHAT NOTE: a 1:1 chat created before 0005 ran (under 0003's
-- unchecked create_direct_chat) would have no accepted-spark row, and
-- the new send_message check would refuse sends in it. In practice
-- migrations 0001–0008 were applied together at setup, so no such
-- chat should exist — but VERIFY LIVE before running this migration:
--   select c.id from public.chats c
--   where coalesce(c.is_self_chat, false) = false
--     and not exists (
--       select 1 from public.chat_members cm1
--       join public.chat_members cm2 on cm2.chat_id = cm1.chat_id
--       join public.spark_requests sr
--         on sr.status = 'accepted'
--        and ((sr.sender_id = cm1.user_id and sr.receiver_id = cm2.user_id)
--          or (sr.sender_id = cm2.user_id and sr.receiver_id = cm1.user_id))
--       where cm1.chat_id = c.id and cm1.user_id <> cm2.user_id);
-- If that returns rows, those chats need an accepted-spark row (or a
-- decision from the owner) before this migration runs.
--
-- DEPLOY ORDER: run this migration, then deploy the app code. No app
-- code change is needed for this migration (the client already throws
-- the envelope's message for any refusal — see services/
-- message-service.ts), but deploy together as usual.
--
-- LOCAL ONLY — like 0006–0033, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. spark_requests: no direct writes ────────────────────────────────────
-- DROP POLICY IF EXISTS first (repo rule — a re-run after a partial
-- apply must not fail).
drop policy if exists "spark_requests_insert_sender" on public.spark_requests;
drop policy if exists "spark_requests_update_receiver" on public.spark_requests;
-- The SELECT policy (spark_requests_select_own) stays: the parties
-- still read their own requests. No INSERT/UPDATE policy remains, so
-- a direct PostgREST write is refused; only the SECURITY DEFINER RPCs
-- (which bypass RLS) can create or answer a request.

-- ─── 2. send_message — 0025 body + accepted-Spark check ─────────────────────
-- DROP FIRST: the return type stays jsonb, but the repo pattern (0025,
-- 0028) drops before recreating so a re-run never trips on a
-- signature change. The GRANT below re-applies the execute permission.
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
  -- two checks below — it rests on no Spark Request by design.
  select user_id into v_other_id
  from public.chat_members
  where chat_id = p_chat_id
    and user_id <> auth.uid()
  limit 1;

  -- H1 (2026-12-07) defence in depth: a message needs an accepted
  -- Spark Request with the other member. create_direct_chat already
  -- enforces this at chat creation (0005); this check closes the
  -- path even if a chat somehow exists without one.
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

    select o.metadata ->> 'mimetype' into v_mime
    from storage.objects o
    where o.bucket_id = 'chat-media'
      and o.name = p_media_path
      and o.owner = auth.uid();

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

-- New error code added by this migration (the client throws the
-- envelope's message for any refusal, so no client change is needed):
--   no_accepted_spark — 'Send a Spark Request first to message this user'
