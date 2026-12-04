-- ============================================================================
-- Sparks — Migration 0018: small gaps (T15) — Spark Request rate limit
-- and cross-chat reply check
-- ─────────────────────────────────────────────────────────────────────────
-- 1. Spark Request spam. send_spark_request (0005) had no rate limit:
--    one account could send requests to unlimited different users.
--    The recommendations doc says 100/week; no code enforced it. Now
--    enforced here, in the database: at most 100 NEW requests per
--    rolling 7 days per sender. The count is rows this sender created
--    in the last 7 days (created_at, not updated_at).
--      • Counted: brand-new requests (the final INSERT below).
--      • NOT counted: re-sends of a declined request and auto-accepts
--        of an incoming request. A re-send reuses the same row (the
--        UPDATE path returns before the INSERT) and is already bounded
--        by the 24-hour rule; an auto-accept sends nothing new. A
--        spammer cannot use re-sends to reach new victims — the only
--        way to reach a new person is the INSERT, and that is what is
--        counted.
--      • The existing index idx_spark_requests_sender (sender_id,
--        0005) serves the count; no new index is needed.
--    All existing checks are unchanged (self, blocked, accepted,
--    pending, 24h re-send) and run before the limit check, in the
--    same order as 0005.
--
-- 2. Cross-chat reply references. send_message (0015, Wave F) did not
--    check that p_reply_to_id belongs to the same chat: a message
--    could quote a message from a different chat the sender also
--    belongs to. Now refused: when p_reply_to_id is set, the target
--    must exist in p_chat_id. A NULL reply_to_id stays allowed (not
--    a reply). Everything Wave F added is kept verbatim — the 4096
--    length check, the media_path belongs-to-chat / exists / owned-by
--    you checks, and the content_type-vs-MIME check — and the
--    signature is unchanged. The KNOWN RESIDUAL from 0015 also
--    stands: editMessage() updates content directly through RLS and
--    still bypasses the 4096 limit; this migration does not touch it.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code. Old and new code call the same signatures;
-- the new checks only reject sends that were already illegitimate
-- (a 101st request in 7 days, a reply quoting another chat's
-- message). Until this migration runs, those sends are still
-- accepted exactly as today.
--
-- LOCAL ONLY — like 0006–0017, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. send_spark_request — 0005 body + the 100 / rolling 7 days limit ────
create or replace function public.send_spark_request(
  p_receiver_id uuid,
  p_message     text default null
)
returns public.spark_requests as $$
declare
  v_existing public.spark_requests;
  v_result   public.spark_requests;
begin
  if p_receiver_id = auth.uid() then
    raise exception 'Cannot send a Spark Request to yourself';
  end if;

  if public.is_blocked_by(p_receiver_id) then
    raise exception 'Unable to send request to this user';
  end if;

  if public.has_accepted_spark(p_receiver_id) then
    raise exception 'Already connected with this user';
  end if;

  select * into v_existing
  from public.spark_requests
  where sender_id = p_receiver_id
    and receiver_id = auth.uid()
    and status = 'pending';

  if found then
    update public.spark_requests
    set status = 'accepted', updated_at = now()
    where id = v_existing.id
    returning * into v_result;
    return v_result;
  end if;

  select * into v_existing
  from public.spark_requests
  where sender_id = auth.uid()
    and receiver_id = p_receiver_id;

  if found then
    if v_existing.status = 'pending' then
      raise exception 'Request already pending';
    end if;
    if v_existing.status = 'declined'
      and v_existing.updated_at > now() - interval '24 hours' then
      raise exception 'Wait 24 hours before resending a request';
    end if;
    update public.spark_requests
    set status = 'pending',
        message = p_message,
        updated_at = now()
    where id = v_existing.id
    returning * into v_result;
    return v_result;
  end if;

  -- T15: at most 100 new Spark Requests per rolling 7 days per sender.
  if (
    select count(*)
    from public.spark_requests
    where sender_id = auth.uid()
      and created_at > now() - interval '7 days'
  ) >= 100 then
    raise exception 'Spark Request limit reached — try again later';
  end if;

  insert into public.spark_requests (sender_id, receiver_id, message)
  values (auth.uid(), p_receiver_id, p_message)
  returning * into v_result;

  return v_result;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_spark_request(uuid, text) to authenticated;

-- ─── 2. send_message — 0015 body (Wave F) + the same-chat reply check ───────
-- 0015 dropped the function first; do the same so a re-run after a
-- partial apply does not fail on the signature.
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

  -- T15: a reply must quote a message in THIS chat. A NULL
  -- reply_to_id stays allowed (not a reply). Without this, a message
  -- could quote a message from a different chat the sender also
  -- belongs to.
  if p_reply_to_id is not null and not exists (
    select 1 from public.messages
    where id = p_reply_to_id
      and chat_id = p_chat_id
  ) then
    raise exception 'Reply target is not a message in this chat';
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

-- No CREATE POLICY in this migration: send_spark_request and
-- send_message are the access control (membership + rate limits +
-- the new checks above), so the DROP POLICY rule does not apply here.
