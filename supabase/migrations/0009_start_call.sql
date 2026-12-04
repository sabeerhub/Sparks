-- ============================================================================
-- Sparks — Migration 0009: start_call RPC (T1)
-- ─────────────────────────────────────────────────────────────────────────
-- Before this migration, services/call-service.ts initiateCall() inserted a
-- `calls` row directly. The only RLS check was calls_insert_caller_self
-- (caller_id = auth.uid()), so ANY authenticated user could ring ANY other
-- user — no accepted-Spark check, no block check, no rate limit. A blocked
-- user could ring the person who blocked them, and a stranger could ring
-- anyone repeatedly. The Spark handshake protected messages; it did not
-- protect calls (SYSTEM-ANALYSIS.md §5 T1).
--
-- Fix, mirroring send_spark_request (0005) and send_message (0003/0006):
--   - `start_call` is the ONLY way to create a call row. It is SECURITY
--     DEFINER, re-checks everything server-side, and inserts the row with
--     status 'ringing'.
--   - The client-side insert policy `calls_insert_caller_self` is dropped
--     below, so a tampered client can no longer insert a call row at all.
--     Verified by grep before this migration: the only direct inserter of
--     `calls` rows in the app was initiateCall() in services/call-service.ts,
--     which now calls this RPC instead. No other writer exists.
--   - Rate limit: max 10 call initiations per 10 minutes per user
--     (product default chosen for this migration — calls are rarer and
--     more intrusive than messages, so the limit is stricter than the
--     25/minute message limit). Enforced in the database via
--     `call_rate_log`, mirroring `can_send_message()` / `message_rate_log`.
--   - Call state AFTER creation is enforced by migration 0010
--     (state-machine trigger); this migration only gates creation.
-- ============================================================================

-- ─── 1. call_rate_log: mirrors message_rate_log (0001/0002) ─────────────────
create table public.call_rate_log (
  user_id     uuid not null references public.profiles(id) on delete cascade,
  started_at  timestamptz not null default now()
);

create index idx_call_rate_log_user_time on public.call_rate_log (user_id, started_at desc);

alter table public.call_rate_log enable row level security;

-- Clients can only ever see/insert their own rate-log rows. The actual
-- enforcement check lives in can_start_call() below, which runs as
-- security definer so the limit can't be bypassed by a client simply
-- not checking it.
drop policy if exists "call_rate_log_select_own" on public.call_rate_log;
create policy "call_rate_log_select_own"
  on public.call_rate_log for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "call_rate_log_insert_own" on public.call_rate_log;
create policy "call_rate_log_insert_own"
  on public.call_rate_log for insert
  to authenticated
  with check (user_id = auth.uid());

-- ─── 2. can_start_call: server-side rate-limit check ────────────────────────
-- Sliding 10-minute window, default cap 10 initiations. Mirrors
-- can_send_message() (0003): messages allow 25/minute; calls are stricter
-- because an unwanted call is more intrusive than an unwanted message and
-- a ringing phone demands immediate attention.
create or replace function public.can_start_call(p_limit int default 10)
returns boolean as $$
  select count(*) < p_limit
  from public.call_rate_log
  where user_id = auth.uid()
    and started_at > now() - interval '10 minutes';
$$ language sql security definer stable set search_path = public, pg_temp;

-- ─── 3. start_call: the only way to create a call row ───────────────────────
-- Checks, in order (same order and wording style as send_spark_request):
--   1. not yourself (also enforced by the calls_no_self_call CHECK)
--   2. call_type is voice or video (also enforced by the table CHECK)
--   3. the callee has NOT blocked the caller (is_blocked_by, as in 0005)
--   4. an accepted Spark exists between the two (has_accepted_spark, as in
--      create_direct_chat) — calls now enforce the same handshake as chats
--   5. per-user rate limit (can_start_call)
-- Then inserts the row as 'ringing' and logs the initiation, in one
-- transaction, and returns the inserted row to the caller.
create or replace function public.start_call(
  p_callee_id uuid,
  p_call_type text
)
returns public.calls as $$
declare
  v_call public.calls;
begin
  if p_callee_id = auth.uid() then
    raise exception 'Cannot call yourself';
  end if;

  if p_call_type not in ('voice', 'video') then
    raise exception 'Invalid call type';
  end if;

  if public.is_blocked_by(p_callee_id) then
    raise exception 'Unable to call this user';
  end if;

  if not public.has_accepted_spark(p_callee_id) then
    raise exception 'Send a Spark Request first to call this user';
  end if;

  if not public.can_start_call() then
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

-- ─── 4. Remove the client-side insert path ──────────────────────────────────
-- With start_call() in place, no client code may insert into `calls`
-- directly. Dropping this policy closes the bypass: the RPC is SECURITY
-- DEFINER so it bypasses RLS, and nothing else can write a call row.
drop policy if exists "calls_insert_caller_self" on public.calls;

-- ─── 5. prune_call_rate_log: mirrors prune_rate_log (0003) ──────────────────
-- Keeps call_rate_log from growing unbounded; only the last 10-minute
-- window is ever read, so anything older than an hour is safe to drop.
-- Same status as prune_rate_log: no cron route calls it yet (see
-- SYSTEM-ANALYSIS.md §5 T10) — call it from the same cleanup job when
-- one exists.
create or replace function public.prune_call_rate_log()
returns void as $$
  delete from public.call_rate_log where started_at < now() - interval '1 hour';
$$ language sql security definer set search_path = public, pg_temp;
