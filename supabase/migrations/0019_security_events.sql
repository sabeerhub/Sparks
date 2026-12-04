-- ============================================================================
-- Sparks — Migration 0019: security_events log (T11)
-- ─────────────────────────────────────────────────────────────────────────
-- T11 — there was no logging of refused tries, no audit trail, no alert.
-- message_rate_log records sends, not refusals. This migration adds the
-- log itself and wires log calls into the three RPCs at their exact
-- refusal points: start_call (0009), send_message (0015/0018), and
-- send_spark_request (0018). Client-side, services/auth-service.ts logs
-- failed sign-ins through the same function (best-effort only).
--
-- ⚠️ KNOWN LIMITATION — READ BEFORE DEPLOYING: a log row written by a
-- SECURITY DEFINER function inside the same transaction as a refusal
-- does NOT survive the refusal. PostgreSQL rolls back the whole
-- transaction when the function raises, including the security_events
-- insert made one line earlier. So the log_security_event() calls
-- added to start_call / send_message / send_spark_request below are
-- wired in the right places but will produce NO rows while refusals
-- are delivered by RAISE. They are kept here deliberately — the call
-- sites are correct and must not be re-found later — but the durable
-- fix is a follow-up decision, not this migration:
--   (a) change the three RPCs to RETURN refusals as data (e.g. a JSON
--       envelope { ok, error_code }) instead of raising, with the
--       client throwing from the envelope — a small, explicit contract
--       change; the log calls below then persist, because the
--       transaction commits; OR
--   (b) accept client-side logging of RPC errors as the record
--       (best-effort: a tampered client simply won't log).
-- Until (a) or (b) lands, the part of this migration that DOES produce
-- rows today is the client-side login_failed logging (a separate
-- transaction that commits) and any future direct calls to
-- log_security_event() from code paths that do not raise afterwards.
-- Do not treat the in-RPC log calls as working monitoring until the
-- follow-up lands. This limitation is recorded here, not hidden.
--
-- What this migration does:
--   1. `security_events` table: id, user_id (NULL for anonymous
--      events), event_type (CHECK against a fixed allowlist), details
--      jsonb (CHECK-capped at 2000 chars of JSON text), created_at.
--      RLS on, NO policies at all: default-deny for every client
--      (including SELECT). The only writer is the SECURITY DEFINER
--      function below, which bypasses RLS. The owner reads the log
--      with SQL in the Supabase dashboard (bypasses RLS) — see the
--      read-SQL at the bottom of this file. No UI page is built.
--   2. `log_security_event(p_event_type, p_details)` SECURITY
--      DEFINER, granted to anon + authenticated. Validates the type
--      against the allowlist and drops invalid types / oversized
--      details SILENTLY (returns void, never throws) — a logging
--      function that threw would break its callers. Records
--      auth.uid(), NULL when anon.
--   3. CREATE OR REPLACE of start_call, send_message and
--      send_spark_request — bodies reproduced exactly from 0009 /
--      0018, with a log_security_event() call before each raise.
--      Signatures, check order, error messages and successful
--      behaviour are UNCHANGED.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code. The new log calls only add a (rolled-back, see
-- above) insert before existing raises; successful calls are
-- unaffected. Until this migration runs, nothing logs.
--
-- LOCAL ONLY — like 0006–0018, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. security_events table ───────────────────────────────────────────────
create table public.security_events (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid null references public.profiles(id) on delete set null,
  event_type text not null
    check (event_type in (
      'send_blocked',
      'rate_limit_hit',
      'call_refused',
      'login_failed',
      'spark_refused'
    )),
  details    jsonb null
    check (details is null or char_length(details::text) <= 2000),
  created_at timestamptz not null default now()
);

create index idx_security_events_created_at on public.security_events (created_at desc);
create index idx_security_events_type_time on public.security_events (event_type, created_at desc);

alter table public.security_events enable row level security;

-- Deliberately NO policies: default-deny for every client role. Rows
-- are written only by log_security_event() below (SECURITY DEFINER
-- bypasses RLS), and read only by the owner in the SQL Editor
-- (dashboard access bypasses RLS). No direct client INSERT policy is
-- created on purpose — a client that could insert its own rows could
-- flood or forge the log.

-- ─── 2. log_security_event — the only writer ────────────────────────────────
-- Never throws: an invalid event type or oversized details is silently
-- dropped (RETURN with no insert), and any unexpected error is caught
-- the same way. Callers (including the RPCs below, which raise right
-- after logging) must never fail because logging failed.
create or replace function public.log_security_event(
  p_event_type text,
  p_details jsonb default null
)
returns void as $$
begin
  if p_event_type is null or p_event_type not in (
    'send_blocked',
    'rate_limit_hit',
    'call_refused',
    'login_failed',
    'spark_refused'
  ) then
    return;
  end if;

  if p_details is not null and char_length(p_details::text) > 2000 then
    return;
  end if;

  insert into public.security_events (user_id, event_type, details)
  values (auth.uid(), p_event_type, coalesce(p_details, '{}'::jsonb));
exception when others then
  return;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.log_security_event(text, jsonb) to anon, authenticated;

-- ─── 3a. start_call — 0009 body + a log call before each raise ─────────────
-- Checks, order, messages and successful behaviour are unchanged from
-- 0009. See the header of this file: these log calls do not persist
-- while the refusal is delivered by RAISE (transaction rollback).
-- They are the correct call sites for the follow-up that returns
-- refusals as data instead of raising.
create or replace function public.start_call(
  p_callee_id uuid,
  p_call_type text
)
returns public.calls as $$
declare
  v_call public.calls;
begin
  if p_callee_id = auth.uid() then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'self_call'));
    raise exception 'Cannot call yourself';
  end if;

  if p_call_type not in ('voice', 'video') then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'invalid_call_type'));
    raise exception 'Invalid call type';
  end if;

  if public.is_blocked_by(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'blocked_by_callee', 'callee_id', p_callee_id::text));
    raise exception 'Unable to call this user';
  end if;

  if not public.has_accepted_spark(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'no_accepted_spark', 'callee_id', p_callee_id::text));
    raise exception 'Send a Spark Request first to call this user';
  end if;

  if not public.can_start_call() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'call_rate_limit', 'callee_id', p_callee_id::text));
    raise exception 'Rate limit exceeded — please slow down' using errcode = '42901';
  end if;

  insert into public.calls (caller_id, callee_id, call_type, status)
  values (auth.uid(), p_callee_id, p_call_type, 'ringing')
  returning * into v_call;

  insert into public.call_rate_log (user_id) values (auth.uid());

  return v_call;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.start_call(uuid, text) to authenticated;

-- ─── 3b. send_spark_request — 0018 body + a log call before each raise ─────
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
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'self_request'));
    raise exception 'Cannot send a Spark Request to yourself';
  end if;

  if public.is_blocked_by(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'blocked_by_receiver', 'receiver_id', p_receiver_id::text));
    raise exception 'Unable to send request to this user';
  end if;

  if public.has_accepted_spark(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'already_connected', 'receiver_id', p_receiver_id::text));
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
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'already_pending', 'receiver_id', p_receiver_id::text));
      raise exception 'Request already pending';
    end if;
    if v_existing.status = 'declined'
      and v_existing.updated_at > now() - interval '24 hours' then
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'resend_too_soon', 'receiver_id', p_receiver_id::text));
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
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'spark_request_limit', 'receiver_id', p_receiver_id::text));
    raise exception 'Spark Request limit reached — try again later';
  end if;

  insert into public.spark_requests (sender_id, receiver_id, message)
  values (auth.uid(), p_receiver_id, p_message)
  returning * into v_result;

  return v_result;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_spark_request(uuid, text) to authenticated;

-- ─── 3c. send_message — 0018 body + a log call before each raise ───────────
-- 0018 dropped the function first; do the same so a re-run after a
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
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'not_member', 'chat_id', p_chat_id::text));
    raise exception 'Not a member of this chat';
  end if;

  if not public.can_send_message() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'message_rate_limit', 'chat_id', p_chat_id::text));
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
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'reply_cross_chat', 'chat_id', p_chat_id::text));
    raise exception 'Reply target is not a message in this chat';
  end if;

  -- T10: 4096 characters, the Telegram standard for chat text.
  if p_content is not null and char_length(p_content) > 4096 then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'message_too_long', 'chat_id', p_chat_id::text));
    raise exception 'Message too long — maximum 4096 characters' using errcode = '22001';
  end if;

  -- T9: a media_path must belong to this chat, exist, and be yours.
  if p_media_path is not null then
    if p_content_type = 'text' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'text_with_media', 'chat_id', p_chat_id::text));
      raise exception 'Text messages cannot carry a media file';
    end if;

    if split_part(p_media_path, '/', 1) <> p_chat_id::text then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_chat', 'chat_id', p_chat_id::text));
      raise exception 'media_path does not belong to this chat';
    end if;

    select o.metadata ->> 'mimetype' into v_mime
    from storage.objects o
    where o.bucket_id = 'chat-media'
      and o.name = p_media_path
      and o.owner = auth.uid();

    if v_mime is null then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_found', 'chat_id', p_chat_id::text));
      raise exception 'media_path does not exist or was not uploaded by you';
    end if;

    if p_content_type = 'image' and v_mime not like 'image/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_image', 'chat_id', p_chat_id::text));
      raise exception 'media_path is not an image';
    end if;

    if p_content_type = 'voice' and v_mime not like 'audio/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_audio', 'chat_id', p_chat_id::text));
      raise exception 'media_path is not audio';
    end if;

    if p_content_type = 'file' and (v_mime like 'image/%' or v_mime like 'audio/%') then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_kind', 'chat_id', p_chat_id::text));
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
-- The security_events table intentionally has NO policies at all
-- (default-deny; only the SECURITY DEFINER function writes).

-- ─── Owner read-SQL (run in the Supabase SQL Editor — no UI page) ──────────
-- Latest 100 events, newest first:
--   select created_at, user_id, event_type, details
--   from public.security_events
--   order by created_at desc
--   limit 100;
--
-- Count by type (what to watch: a spike in any one type):
--   select event_type, count(*) as n
--   from public.security_events
--   where created_at > now() - interval '24 hours'
--   group by event_type
--   order by n desc;
--
-- Failed logins in the last 24 hours, by account (user_id is NULL for
-- anonymous failures — the identifier is never logged):
--   select user_id, count(*) as n
--   from public.security_events
--   where event_type = 'login_failed'
--     and created_at > now() - interval '24 hours'
--   group by user_id
--   order by n desc;
--
-- ALERTING — owner decision still open: there is no alert channel yet.
-- The log exists; nothing watches it. The owner must choose ONE:
-- email (e.g. a Supabase Edge Function + Resend on a threshold) or an
-- uptime/status check. Until the owner chooses, the log is read
-- manually with the SQL above.
