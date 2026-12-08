-- ============================================================================
-- Sparks — Migration 0054: Activity notification triggers (Spark Requests, accepts, mentions)
-- ─────────────────────────────────────────────────────────────────────────
-- The gap: the Activity page has an Instagram-style allowlist
-- (services/notification-service.ts: spark_request, spark_accepted,
-- mention, verification, verification_update, warning, report_update,
-- appeal_update, account_status) and the notifications type CHECK
-- already allows all three new types (0039) — but NO server trigger
-- wrote spark_request / spark_accepted / mention rows. New Spark
-- Requests only appeared in the "Received" tab; accepts and mentions
-- appeared nowhere. This migration closes that gap with three triggers.
--
--   1. notify_spark_request — AFTER INSERT on spark_requests (a fresh
--      request) and AFTER UPDATE declined → pending (a re-send after a
--      decline: send_spark_request updates the row instead of
--      inserting, so INSERT alone would miss re-sends). Writes to the
--      RECEIVER: "X wants to connect with you".
--   2. notify_spark_accepted — AFTER UPDATE OF status on
--      spark_requests, only on the pending → accepted transition
--      (mirrors the points trigger trg_award_request_accepted, so both
--      accept paths are covered: respond_to_spark_request and the
--      auto-accept inside send_spark_request). Writes to the SENDER:
--      "X accepted your Spark Request".
--   3. notify_mention — AFTER INSERT on messages. Mentions are not
--      stored anywhere (no mentions table/column, no @ parsing in the
--      client — verified by grep): the trigger parses @username out of
--      plain-text message content and notifies each mentioned user who
--      is a member of that chat.
--
-- Shared rules (same as the existing notification triggers in 0006/0007):
-- every insert addresses the AFFECTED user, never the actor; blocked
-- senders never notify; self-mentions and self-requests never notify;
-- plain-words titles and bodies, no emoji, no message content beyond
-- a name; SECURITY DEFINER so the insert bypasses RLS. Mentions break
-- through mute (WhatsApp behaviour — a mention is a direct poke at
-- you, not a chat message), so muted chats are NOT skipped here,
-- unlike the 'message' trigger in 0007.
--
-- Idempotency — the same guard pattern the existing triggers use:
-- event/transition guards, not existence checks. A Postgres trigger
-- fires once per event and never replays; re-running this file only
-- replaces the functions and recreates the triggers (DROP TRIGGER IF
-- EXISTS first, as in 0007) and never re-fires on existing rows. The
-- client also collapses exact duplicates (notification-service.ts
-- dedupeExact), so a re-sent request whose old row is still unread
-- shows once. No new table, no new index, no CHECK change: the three
-- types are already in notifications_type_check (0039).
--
-- 11 statements, all re-runnable.
-- ============================================================================

-- ─── 1. Spark Request sent (fresh insert + re-send) ───────────────────────
create or replace function public.notify_spark_request()
returns trigger as $$
declare
  v_sender_name text;
begin
  -- INSERT: a fresh request, which is always pending. UPDATE: only a
  -- re-send (declined -> pending) — every other status change is
  -- someone else's business (accept/decline have their own trigger).
  if tg_op = 'INSERT' then
    if new.status <> 'pending' then
      return new;
    end if;
  elsif tg_op = 'UPDATE' then
    if old.status <> 'declined' or new.status <> 'pending' then
      return new;
    end if;
  else
    return new;
  end if;

  -- Self-requests are impossible (spark_requests_no_self_request), but
  -- guard anyway: never notify yourself about your own action.
  if new.sender_id = new.receiver_id then
    return new;
  end if;

  -- Blocked senders never notify — even though send_spark_request
  -- already refuses blocked senders, the trigger does not trust it.
  if exists (
    select 1 from public.blocked_users
    where blocker_id = new.receiver_id
      and blocked_id = new.sender_id
  ) then
    return new;
  end if;

  select full_name into v_sender_name
  from public.profiles where id = new.sender_id;

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (
    new.receiver_id,
    'spark_request',
    coalesce(v_sender_name, 'New Spark Request'),
    'wants to connect with you',
    new.sender_id
  );

  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_notify_spark_request on public.spark_requests;
create trigger trg_notify_spark_request
  after insert on public.spark_requests
  for each row execute function public.notify_spark_request();

drop trigger if exists trg_notify_spark_request_resend on public.spark_requests;
create trigger trg_notify_spark_request_resend
  after update of status on public.spark_requests
  for each row execute function public.notify_spark_request();

-- ─── 2. Spark Request accepted ────────────────────────────────────────────
create or replace function public.notify_spark_accepted()
returns trigger as $$
declare
  v_receiver_name text;
begin
  -- Only the pending -> accepted transition (mirrors the points
  -- trigger trg_award_request_accepted). Covers respond_to_spark_request
  -- and the auto-accept inside send_spark_request. Re-marking an
  -- already-accepted row notifies nobody twice.
  if old.status <> 'pending' or new.status <> 'accepted' then
    return new;
  end if;

  if new.sender_id = new.receiver_id then
    return new;
  end if;

  -- If the sender blocked the receiver after sending, the accept still
  -- happened — but the sender asked never to hear from the receiver,
  -- so no notification. (The accept itself is unaffected, and the chat
  -- still exists.) The Activity filter would hide this row anyway
  -- (notification-service.ts checks related_user_id against blocks).
  if exists (
    select 1 from public.blocked_users
    where blocker_id = new.sender_id
      and blocked_id = new.receiver_id
  ) then
    return new;
  end if;

  select full_name into v_receiver_name
  from public.profiles where id = new.receiver_id;

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (
    new.sender_id,
    'spark_accepted',
    coalesce(v_receiver_name, 'Spark Request accepted'),
    'accepted your Spark Request',
    new.receiver_id
  );

  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_notify_spark_accepted on public.spark_requests;
create trigger trg_notify_spark_accepted
  after update of status on public.spark_requests
  for each row execute function public.notify_spark_accepted();

-- ─── 3. Mention in a message ──────────────────────────────────────────────
-- How mentions work here: there is no mention feature in the client
-- yet, so the trigger is the feature. It reads @username out of the
-- plain-text message and notifies each mentioned user.
--
-- Parsing rules (usernames are lowercase letters, numbers, dots and
-- underscores, 1-30 chars, at least one letter — 0048):
--   * The @ must start the message or follow a character that cannot
--     be part of a username, so an email address (name@domain) never
--     counts as a mention.
--   * The whole run of username characters after the @ is one
--     candidate; a run longer than 30 chars is not a username and is
--     skipped (this also stops a 30-char prefix of a longer token
--     from falsely matching a real user).
--   * A trailing dot is sentence punctuation, not part of the name,
--     so it is trimmed before the lookup.
--   * The profile lookup is the real validation: a candidate that
--     matches no username notifies nobody.
-- Known negligible edge: a candidate of exactly 30 chars that is the
-- start of a longer token AND an existing username would falsely
-- notify that user. It needs a 31+ char @-token starting with a real
-- username; the worst outcome is one stray mention row.
create or replace function public.notify_mention()
returns trigger as $$
declare
  v_candidate text;
  v_mentioned_id uuid;
  v_sender_name text;
begin
  -- Only plain-text messages carry @mentions. Media, file and voice
  -- rows store a file name in content — an @ there is not a mention.
  -- Deleted rows never notify. The position() check skips the regex
  -- entirely for the common case (most messages mention nobody).
  if new.content_type <> 'text'
    or new.content is null
    or new.deleted_at is not null
    or position('@' in new.content) = 0 then
    return new;
  end if;

  select full_name into v_sender_name
  from public.profiles where id = new.sender_id;

  for v_candidate in
    select distinct lower(rtrim(m[2], '.')) as name
    from regexp_matches(new.content, '(^|[^a-zA-Z0-9_])@([a-zA-Z0-9._]+)', 'g') as m
    where char_length(rtrim(m[2], '.')) between 1 and 30
  loop
    select id into v_mentioned_id
    from public.profiles
    where username = v_candidate;

    if not found then
      continue;
    end if;

    -- Never notify yourself about your own message.
    if v_mentioned_id = new.sender_id then
      continue;
    end if;

    -- Only members of this chat can be mentioned in it.
    if not exists (
      select 1 from public.chat_members
      where chat_id = new.chat_id
        and user_id = v_mentioned_id
    ) then
      continue;
    end if;

    -- Blocked senders never notify.
    if exists (
      select 1 from public.blocked_users
      where blocker_id = v_mentioned_id
        and blocked_id = new.sender_id
    ) then
      continue;
    end if;

    insert into public.notifications (user_id, type, title, body, related_chat_id, related_user_id)
    values (
      v_mentioned_id,
      'mention',
      coalesce(v_sender_name, 'Mention'),
      'Mentioned you',
      new.chat_id,
      new.sender_id
    );
  end loop;

  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_notify_mention on public.messages;
create trigger trg_notify_mention
  after insert on public.messages
  for each row execute function public.notify_mention();

-- ─── Verification (run live after applying; expect) ─────────────────────
-- select tgname from pg_trigger where tgname in
--   ('trg_notify_spark_request', 'trg_notify_spark_request_resend',
--    'trg_notify_spark_accepted', 'trg_notify_mention');  -- 4 rows
-- select proname from pg_proc where proname in
--   ('notify_spark_request', 'notify_spark_accepted', 'notify_mention');  -- 3 rows
-- Live test, in order: (1) test account sends a Spark Request to the
-- owner -> the owner's Activity shows it; (2) owner accepts -> the
-- test account's Activity shows it; (3) test account sends "@<owner
-- username> hello" in their chat -> the owner's Activity shows it;
-- (4) owner sends "@<test username> hi" back -> the test account's
-- Activity shows it; (5) a message with an email address and no real
-- mention creates no mention row.
