-- ============================================================================
-- Sparks — Migration 0025: RPC refusal envelope (T11 follow-up, Wave J)
-- ─────────────────────────────────────────────────────────────────────────
-- THE PROBLEM (SYSTEM-ANALYSIS.md §5 T11, verified by Wave H):
-- migration 0019 wired log_security_event() calls into start_call,
-- send_message and send_spark_request immediately before each RAISE.
-- When the function raises, PostgreSQL rolls back the whole
-- transaction — the security_events insert made one line earlier
-- included. So refusal rows were NEVER written, and the log only ever
-- saw client-side login_failed rows (a separate transaction that
-- commits). The call sites in 0019 were correct; the delivery
-- mechanism (RAISE) was what destroyed the rows.
--
-- THE FIX: refusals are now RETURNED as data instead of raised. The
-- function returns a jsonb envelope and the transaction COMMITS, so
-- the log row persists. The client reads the envelope and throws the
-- same human-readable message the UI already handles — users see
-- exactly the same errors as before; only the transport changed.
--
--   Success: {"ok": true, "call": <call row>}
--            {"ok": true, "message_id": "<uuid>"}
--            {"ok": true, "request": <spark request row>}
--   Refusal: {"ok": false, "error_code": "<stable snake_case code>",
--             "message": "<the same message the raise used>"}
--
-- WHAT CHANGED vs 0019 (and ONLY this): the return type of the three
-- functions (public.calls / uuid / public.spark_requests → jsonb),
-- each `raise exception ...` → `return jsonb_build_object('ok',
-- false, 'error_code', ..., 'message', ...)`, and each success
-- `return <value>` → the matching success envelope. Check ORDER,
-- check LOGIC, success behaviour, and every log_security_event()
-- call (still immediately before each refusal return) are EXACTLY as
-- in 0019. No new event types, no change to security_events or to
-- log_security_event().
--
-- ERROR CODES (stable, one per refusal point — the client throws on
-- `message` and never shows the code; the code is for the log reader
-- and for future client handling):
--   start_call:
--     self_call          — 'Cannot call yourself'
--     invalid_call_type  — 'Invalid call type'
--     blocked            — 'Unable to call this user'
--     no_accepted_spark  — 'Send a Spark Request first to call this user'
--     rate_limited       — 'Rate limit exceeded — please slow down'
--   send_spark_request:
--     self_request       — 'Cannot send a Spark Request to yourself'
--     blocked            — 'Unable to send request to this user'
--     already_connected  — 'Already connected with this user'
--     already_pending    — 'Request already pending'
--     resend_too_soon    — 'Wait 24 hours before resending a request'
--     spark_limit_reached — 'Spark Request limit reached — try again later'
--   send_message:
--     not_a_member         — 'Not a member of this chat'
--     rate_limited         — 'Rate limit exceeded — please slow down'
--     reply_cross_chat     — 'Reply target is not a message in this chat'
--     message_too_long     — 'Message too long — maximum 4096 characters'
--     text_with_media      — 'Text messages cannot carry a media file'
--     media_path_wrong_chat — 'media_path does not belong to this chat'
--     media_path_not_found — 'media_path does not exist or was not uploaded by you'
--     media_path_not_image — 'media_path is not an image'
--     media_path_not_audio — 'media_path is not audio'
--     media_path_wrong_kind — 'media_path is an image or audio file, not a document'
--
-- WHY DROP FIRST: CREATE OR REPLACE cannot change a function's return
-- type, so each function is dropped before being recreated (as 0018
-- already did for send_message). Dropping also drops the GRANT, so
-- each function is re-granted to authenticated below, exactly as
-- before. No other object depends on these three functions (verified
-- by grep: no other migration or function calls them), so the drop is
-- safe.
--
-- OUT OF SCOPE (deliberately NOT fixed here): every other RPC still
-- raises on refusal — create_direct_chat, respond_to_spark_request,
-- and the rest. Their refusals are not logged by 0019 either, and
-- changing them is a separate contract change per function, not part
-- of this wave.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code. The new client code is backward-compatible
-- with the pre-0025 server (it treats a non-envelope return as the
-- old success shape), so deploying the code first would not break
-- sends — but the refusal log rows only start persisting once THIS
-- migration has run. Until it runs, refusals are still delivered by
-- RAISE and still roll back their log rows, exactly as in 0019.
--
-- LOCAL ONLY — like 0006–0024, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. start_call — 0019 body, refusals returned, not raised ───────────────
drop function if exists public.start_call(uuid, text);

create or replace function public.start_call(
  p_callee_id uuid,
  p_call_type text
)
returns jsonb as $$
declare
  v_call public.calls;
begin
  if p_callee_id = auth.uid() then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'self_call'));
    return jsonb_build_object('ok', false, 'error_code', 'self_call', 'message', 'Cannot call yourself');
  end if;

  if p_call_type not in ('voice', 'video') then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'invalid_call_type'));
    return jsonb_build_object('ok', false, 'error_code', 'invalid_call_type', 'message', 'Invalid call type');
  end if;

  if public.is_blocked_by(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'blocked_by_callee', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to call this user');
  end if;

  if not public.has_accepted_spark(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'no_accepted_spark', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'no_accepted_spark', 'message', 'Send a Spark Request first to call this user');
  end if;

  if not public.can_start_call() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'call_rate_limit', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  insert into public.calls (caller_id, callee_id, call_type, status)
  values (auth.uid(), p_callee_id, p_call_type, 'ringing')
  returning * into v_call;

  insert into public.call_rate_log (user_id) values (auth.uid());

  return jsonb_build_object('ok', true, 'call', to_jsonb(v_call));
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.start_call(uuid, text) to authenticated;

-- ─── 2. send_spark_request — 0019 body, refusals returned, not raised ───────
drop function if exists public.send_spark_request(uuid, text);

create or replace function public.send_spark_request(
  p_receiver_id uuid,
  p_message     text default null
)
returns jsonb as $$
declare
  v_existing public.spark_requests;
  v_result   public.spark_requests;
begin
  if p_receiver_id = auth.uid() then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'self_request'));
    return jsonb_build_object('ok', false, 'error_code', 'self_request', 'message', 'Cannot send a Spark Request to yourself');
  end if;

  if public.is_blocked_by(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'blocked_by_receiver', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to send request to this user');
  end if;

  if public.has_accepted_spark(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'already_connected', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'already_connected', 'message', 'Already connected with this user');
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
    return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
  end if;

  select * into v_existing
  from public.spark_requests
  where sender_id = auth.uid()
    and receiver_id = p_receiver_id;

  if found then
    if v_existing.status = 'pending' then
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'already_pending', 'receiver_id', p_receiver_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'already_pending', 'message', 'Request already pending');
    end if;
    if v_existing.status = 'declined'
      and v_existing.updated_at > now() - interval '24 hours' then
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'resend_too_soon', 'receiver_id', p_receiver_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'resend_too_soon', 'message', 'Wait 24 hours before resending a request');
    end if;
    update public.spark_requests
    set status = 'pending',
        message = p_message,
        updated_at = now()
    where id = v_existing.id
    returning * into v_result;
    return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
  end if;

  -- T15: at most 100 new Spark Requests per rolling 7 days per sender.
  if (
    select count(*)
    from public.spark_requests
    where sender_id = auth.uid()
      and created_at > now() - interval '7 days'
  ) >= 100 then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'spark_request_limit', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'spark_limit_reached', 'message', 'Spark Request limit reached — try again later');
  end if;

  insert into public.spark_requests (sender_id, receiver_id, message)
  values (auth.uid(), p_receiver_id, p_message)
  returning * into v_result;

  return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_spark_request(uuid, text) to authenticated;

-- ─── 3. send_message — 0019 body, refusals returned, not raised ─────────────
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
begin
  if not public.is_chat_member(p_chat_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'not_member', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'not_a_member', 'message', 'Not a member of this chat');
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

-- No CREATE POLICY in this migration: the three RPCs are the access
-- control (membership + rate limits + the checks above), so the DROP
-- POLICY rule does not apply here. No change to security_events or
-- log_security_event().
