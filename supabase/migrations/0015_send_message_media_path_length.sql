-- ============================================================================
-- Sparks — Migration 0015: send_message gains a length limit and a
-- media_path check (T9 + T10)
-- ─────────────────────────────────────────────────────────────────────────
-- T10 — message length. messages.content had no length check anywhere:
-- the only bound was the 25/minute rate limit, which bounds the COUNT
-- of messages, not their size. 25 huge messages a minute, forever, from
-- any account is database bloat with no ceiling. The limit lives HERE,
-- inside send_message, not as a CHECK constraint on the column:
-- send_message is NOT the only writer of messages.content —
-- services/message-service.ts editMessage() updates content directly
-- through the messages_update_own_message RLS policy — so a column
-- CHECK would also change edit behaviour, which is a separate decision
-- for a later wave. Edits bypassing this 4096 limit is a KNOWN
-- RESIDUAL of this migration, recorded here, not hidden. (New sends,
-- the path that creates rows, are all bounded.)
--   Limit chosen: 4096 characters (the Telegram standard). Messages
--   are chat text, not documents. Media messages store the file's
--   display name as content, so the same limit covers them without
--   any special case.
--
-- T9 — media_path check. Before this migration, send_message accepted
-- any p_media_path string: a member could post a message pointing at
-- a file in ANOTHER chat's folder (path first segment = that chat's
-- id), or at a path that does not exist at all. The checks added:
--   1. The path's first segment must be p_chat_id (the path
--      convention from SYSTEM-ANALYSIS.md §3.4: {chatId}/{file}).
--   2. The object must exist in storage.objects in the chat-media
--      bucket AND be owned by the caller. Owner = the uploader: the
--      upload route (app/api/upload/route.ts) stores with the user's
--      own session, so owner is always the sender for a legitimate
--      send. Referencing another member's file from the same chat is
--      also refused — re-share goes through forwardMessage(), which
--      re-uploads into the target chat instead of referencing.
--   3. content_type must match the object's real MIME family
--      (image/* → 'image', audio/* → 'voice', anything else →
--      'file'), so a tampered client cannot label a PDF as an image
--      or vice versa. A media_path with content_type 'text' is
--      refused — text messages never carry a file.
-- Membership + rate-limit checks and the signature are UNCHANGED
-- from 0006 (p_chat_id, p_content, p_content_type, p_media_path,
-- p_reply_to_id). storage.objects is schema-qualified, so the
-- existing search_path (public, pg_temp) needs no change.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code. Old and new code call the same signature; the
-- new checks only reject sends that were already illegitimate
-- (foreign-chat paths, non-existent paths, >4096 chars). Until this
-- migration runs, those sends are still accepted exactly as today.
--
-- LOCAL ONLY — like 0006–0014, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- Replace send_message (0006 version) with the same signature plus
-- the T9 media_path checks and the T10 length check.
drop function if exists public.send_message(uuid, text, text, text, uuid);

create or replace function public.send_message(
  p_chat_id uuid,
  p_content text,
  p_content_type text default 'text',
  p_media_path text default null,
  p_reply_to_id uuid default null
)
returns uuid as $$
declare
  v_message_id uuid;
  v_mime text;
begin
  if not public.is_chat_member(p_chat_id) then
    raise exception 'Not a member of this chat';
  end if;

  if not public.can_send_message() then
    raise exception 'Rate limit exceeded — please slow down' using errcode = '42901';
  end if;

  -- T10: 4096 characters, the Telegram standard for chat text.
  if p_content is not null and char_length(p_content) > 4096 then
    raise exception 'Message too long — maximum 4096 characters' using errcode = '22001';
  end if;

  -- T9: a media_path must belong to this chat, exist, and be yours.
  if p_media_path is not null then
    if p_content_type = 'text' then
      raise exception 'Text messages cannot carry a media file';
    end if;

    if split_part(p_media_path, '/', 1) <> p_chat_id::text then
      raise exception 'media_path does not belong to this chat';
    end if;

    select o.metadata ->> 'mimetype' into v_mime
    from storage.objects o
    where o.bucket_id = 'chat-media'
      and o.name = p_media_path
      and o.owner = auth.uid();

    if v_mime is null then
      raise exception 'media_path does not exist or was not uploaded by you';
    end if;

    if p_content_type = 'image' and v_mime not like 'image/%' then
      raise exception 'media_path is not an image';
    end if;

    if p_content_type = 'voice' and v_mime not like 'audio/%' then
      raise exception 'media_path is not audio';
    end if;

    if p_content_type = 'file' and (v_mime like 'image/%' or v_mime like 'audio/%') then
      raise exception 'media_path is an image or audio file, not a document';
    end if;
  end if;

  insert into public.messages (chat_id, sender_id, content, ciphertext, iv, content_type, media_path, reply_to_id)
  values (p_chat_id, auth.uid(), p_content, null, null, p_content_type, p_media_path, p_reply_to_id)
  returning id into v_message_id;

  insert into public.message_rate_log (user_id) values (auth.uid());

  update public.chats set last_message_at = now() where id = p_chat_id;

  return v_message_id;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

-- No CREATE POLICY in this migration: send_message is the access
-- control (membership + rate limit + the new checks above), so the
-- DROP POLICY rule does not apply here.
