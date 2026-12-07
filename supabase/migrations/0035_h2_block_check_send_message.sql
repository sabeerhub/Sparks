-- ============================================================================
-- Sparks — Migration 0035: send_message refuses blocked users (H2,
-- security review 2026-12-07)
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLE (review H2): blocking only stopped notifications. The app
-- sends exclusively through the SECURITY DEFINER send_message RPC,
-- which bypasses RLS — so the direct-insert policy's block check
-- (messages_insert_member_and_sender_is_self, 0002, which DOES check
-- is_blocked_by) never runs. The RPC checked membership, rate limit,
-- reply-in-same-chat, 4096 chars, and media-path ownership, but never
-- whether the other chat member blocked the caller. A blocked harasser
-- kept messaging; the victim saw every message (just no notification).
--
-- THE FIX: send_message now looks up the other member of the chat
-- (the same lookup 0034 added for the Spark check) and refuses with
-- envelope error_code 'blocked' when is_blocked_by(other_member) is
-- true — exactly as start_call and send_spark_request already do.
-- The check sits before the Spark check, matching start_call's order
-- (blocked first, then handshake). Self-chat is exempt (no other
-- member). Every other check is untouched.
--
-- This migration carries the FULL send_message body forward from 0034
-- (repo pattern: 0015 → 0018 → 0019 → 0025 each carried the whole
-- function). The only change vs 0034 is the block check below.
--
-- No client change is needed: the client throws the envelope's
-- message for any refusal (services/message-service.ts), so the new
-- error_code 'blocked' ("Unable to message this user") surfaces
-- through the existing path.
--
-- DEPLOY ORDER: run after 0034, then deploy the app code (no app
-- code change is needed for this migration — deploy together as
-- usual).
--
-- LOCAL ONLY — like 0006–0034, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- DROP FIRST: the return type stays jsonb, but the repo pattern (0025,
-- 0028, 0034) drops before recreating so a re-run never trips on a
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
  -- two checks below — it rests on no Spark Request and no block.
  select user_id into v_other_id
  from public.chat_members
  where chat_id = p_chat_id
    and user_id <> auth.uid()
  limit 1;

  -- H2 (2026-12-07): a blocked user cannot message you. Same check
  -- start_call and send_spark_request already do — the RPC is the
  -- only send path, so the check must live here, not only in the
  -- direct-insert RLS policy it bypasses.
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

-- New error code added by this migration (no client change needed):
--   blocked — 'Unable to message this user'
