-- Sparks — Migration 0059: video messages (MOV / MP4) + doc viewers need them
--
-- Why: until now a video could not be sent at all. The composer only
-- offered Photo (image/*) and Document (pdf/doc/docx/zip/rar/txt/csv/
-- xlsx), and the upload route had no video sniffing — an MP4's ftyp
-- brand (isom/mp42) was misread as audio/mp4, so an MP4 arrived as a
-- voice note, and a MOV (ftyp "qt") was refused outright. Mustapha
-- asked for viewers for MOV video from iPhone and for documents, and
-- for tapping a file never to show a raw Supabase URL in a tab.
--
-- This migration adds a real 'video' content_type, so a video is a
-- video all the way through (upload sniff -> send_message MIME check
-- -> client viewer), instead of being squeezed into 'file' or 'voice'.
--
--   1. messages.content_type CHECK gains 'video'.
--   2. send_message (0039 body, carried forward unchanged except the
--      two MIME checks below) accepts 'video' only when the stored
--      MIME is video/*, and refuses 'file' when the stored MIME is
--      video/* — same shape as the existing image/audio checks.
--
-- No other function is redefined. Nothing here touches the F1–F3
-- fixes in 0058. Run this BEFORE deploying the app code that sends
-- video, or send_message will refuse 'video' rows at the CHECK.
--
-- Live verification (after applying, before trusting it):
--   -- A test account sends a MOV: the row must have
--   -- content_type = 'video' and the stored MIME video/quicktime.
--   -- A test account sends an M4A: it must still arrive as 'voice'
--   -- (audio/mp4), not 'video'.
--   -- A direct insert of content_type 'video' with a non-video MIME
--   -- must still be refused by send_message.

-- 1. The CHECK constraint on messages.content_type.
do $$
begin
  if exists (
    select 1 from pg_constraint
    where conname = 'messages_content_type_check'
      and conrelid = 'public.messages'::regclass
  ) then
    alter table public.messages drop constraint messages_content_type_check;
  end if;
end $$;

alter table public.messages
  add constraint messages_content_type_check
  check (content_type in ('text', 'image', 'file', 'voice', 'video'));

-- 2. send_message — 0039 body + video MIME checks.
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
  v_status text;
  v_max_chars integer;
  v_raw jsonb;
begin
  -- Phase 2 (0039): a suspended or banned caller cannot send.
  select account_status into v_status from public.profiles where id = auth.uid();
  if v_status = 'suspended' then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'account_suspended', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_suspended', 'message', 'Your account is suspended and cannot send messages.');
  end if;
  if v_status = 'banned' then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'account_banned', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_banned', 'message', 'Your account is banned and cannot send messages.');
  end if;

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

  -- Phase 2 (0039): the max length is read from platform_settings
  -- (seed 4096, the Telegram standard) instead of hardcoded. A
  -- non-numeric stored value falls back to 4096.
  v_raw := public.get_platform_setting('message_max_chars', '4096'::jsonb);
  v_max_chars := case when (v_raw::text) ~ '^[0-9]+$' then (v_raw::text)::int else 4096 end;
  if v_max_chars < 1 then
    v_max_chars := 4096;
  end if;

  if p_content is not null and char_length(p_content) > v_max_chars then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'message_too_long', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'message_too_long', 'message', 'Message too long — maximum ' || v_max_chars || ' characters');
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

    -- 0059: a video message must carry a video MIME, and a document
    -- must not carry one — same shape as the image/audio checks.
    if p_content_type = 'video' and v_mime not like 'video/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_video', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_video', 'message', 'media_path is not a video');
    end if;

    if p_content_type = 'file' and (v_mime like 'image/%' or v_mime like 'audio/%' or v_mime like 'video/%') then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_kind', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_wrong_kind', 'message', 'media_path is an image, audio or video file, not a document');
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
