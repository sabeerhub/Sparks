-- ============================================================================
-- Sparks — Migration 0049: T7 call-signalling participant check
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLE (SYSTEM-ANALYSIS.md §5 T7, SECURITY_MODEL.md §3 T7): call
-- signalling travelled over a Supabase Realtime BROADCAST channel named
-- `call-signal:<callId>`. Broadcast has no membership check — any
-- authenticated user who learned a call id could join the channel,
-- read the SDP offer/answer and ICE candidates (which reveal both
-- peers' IP addresses), and inject a fake offer or hangup to hijack
-- or kill the call. The only barrier was the call id being a random
-- UUID that the code never logged or put in a URL. On 2026-12-04 the
-- owner overruled the accepted-risk: UUID secrecy is NOT protection,
-- and server-side authorisation of signalling channels based on
-- actual call participants is a REQUIRED security improvement and a
-- launch blocker. The plan (docs/admin-dashboard-plan-v2.md §1205)
-- left the mechanism open: (a) a server-side membership check, or
-- (b) a signed participant token. This migration implements (a).
--
-- WHY (a) AND NOT BROADCAST RLS: Supabase Realtime does offer
-- broadcast authorisation — RLS policies on `realtime.messages`,
-- checked with `realtime.topic()`, for channels created with
-- `private: true` (Supabase docs, "Realtime Authorization", and the
-- 2024-08-13 release blog). It was NOT chosen as the enforcement,
-- for three reasons, all following this system's own rule that the
-- database is the security boundary and a check that exists only in
-- the client does not exist:
--   1. The policies only run when the client asks for a private
--      channel. A tampered client can open the same topic as a
--      public channel and the RLS never runs — the gate depends on
--      the client behaving.
--   2. It also depends on the dashboard "Allow public access"
--      Realtime setting, which is not in this repo and cannot be
--      verified from here; if it is ever re-enabled, the gate opens
--      silently. A policy that does not run looks identical to one
--      that does.
--   3. The table approach below is enforced by Postgres itself for
--      every read and write, whatever the client asks for, with no
--      flags and no dashboard setting — the same pattern messages
--      already use. Broadcast RLS remains available later as a
--      latency optimisation, never as the control.
--
-- THE FIX — signalling moves from broadcast to a table:
--   1. `call_signals`: one row per signalling message (offer /
--      answer / ice-candidate / ready / hangup), with the sender,
--      the call, the event, and the payload. RLS default-deny:
--      SELECT and INSERT only for the call's two participants
--      (checked against the `calls` row, never against anything the
--      client asserts). A non-participant's subscription receives
--      nothing — Realtime applies the table's SELECT policies to
--      postgres_changes subscriptions, exactly as it already does
--      for `calls` status and `messages`.
--   2. `send_call_signal()`: SECURITY DEFINER RPC — the only path
--      the app uses to send. It checks participation from the
--      `calls` row, the call still being ringing/accepted, the
--      event being one of the five, the payload being a small JSON
--      object (<= 16 KB), and a per-sender rate limit (120 signals
--      per call per minute — a real call sends tens of ICE
--      candidates plus a few SDP messages; 120 is generous). A
--      refusal is RETURNED as a jsonb envelope (the 0025 contract),
--      never raised, so the security_events row written for it
--      persists — and the client throws the same plain-words
--      message. A tampered client that skips the RPC and inserts
--      directly still hits the RLS INSERT policy and fails.
--   3. `authorize_call_signaling()`: SECURITY DEFINER RPC the
--      client calls before subscribing. Same participation + status
--      checks, same refusal envelope, same logging. A non-participant
--      never gets a channel in the app flow; a tampered client that
--      skips it still receives nothing, because the subscription
--      itself is RLS-filtered.
--   4. New event type `call_signal_refused` (severity medium,
--      source 'rpc') — visible in Control → Safety like the
--      existing `call_refused` rows. The log never carries a call
--      id, an SDP, or an ICE candidate (T7 hygiene: a call id is
--      never logged); details hold only the reason.
--   5. Cleanup: signals are deleted when their call reaches a
--      terminal status (trigger), and `prune_call_signals()` drops
--      rows older than 1 hour (orphans from calls stuck ringing) —
--      wired into the cron cleanup route, service_role only.
--
-- WHAT DOES NOT CHANGE: the call state machine (0010) is untouched;
-- `start_call` / accept / decline / end are untouched; the
-- offer/answer/ICE/ready/hangup event set is identical; the
-- ready-handshake (callee sends ready after accepting, caller
-- answers with the offer) works the same over postgres_changes as
-- it did over broadcast — neither replays to late subscribers, and
-- the caller is already subscribed before the callee accepts. The
-- only behavioural difference is latency: postgres_changes delivery
-- is typically sub-second, which signalling tolerates. The sender
-- also receives its own rows (postgres_changes has no `self: false`
-- equivalent) — the client ignores rows whose sender is itself.
--
-- LIVE PROOF (run after applying + deploying — see the header of
-- services/call-service.ts for the client side):
--   1. Two accounts with an accepted Spark start a voice call; the
--      callee accepts; both hear each other (offer/answer/ICE flow
--      works for participants).
--   2. A third account that knows the call id calls
--      authorize_call_signaling(call_id) → {ok:false,
--      error_code:'not_a_participant'}; a `call_signal_refused`
--      row appears in security_events.
--   3. The third account calls send_call_signal(call_id, 'hangup',
--      '{}') → refused the same way, another log row; the live
--      call is NOT interrupted.
--   4. The third account subscribes to postgres_changes on
--      call_signals filtered by the call id → receives zero rows
--      while the participants exchange signals.
--   5. The participants end the call; call_signals holds no rows
--      for the call afterwards (trigger cleanup).
--
-- DEPLOY ORDER: run this migration, then deploy the app code. The
-- new client code calls RPCs that only exist after this migration;
-- the old client code used broadcast, which keeps working (the
-- channel still exists) but is no longer used by the app — so
-- deploying the code first would break calls until the migration
-- runs. Run the migration FIRST.
--
-- LOCAL ONLY — like 0006–0048, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner.
-- ============================================================================

-- ─── 1. call_signals table ──────────────────────────────────────────────────
-- One row per signalling message. Ephemeral by design: rows are
-- deleted when their call ends (trigger, §6) and pruned after 1 hour
-- otherwise (§7). No UPDATE/DELETE policy — signals are history for
-- the length of the call, never edited.
create table public.call_signals (
  id         uuid primary key default gen_random_uuid(),
  call_id    uuid not null references public.calls(id) on delete cascade,
  sender_id  uuid not null references public.profiles(id) on delete cascade,
  event      text not null
    check (event in ('offer', 'answer', 'ice-candidate', 'ready', 'hangup')),
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- The subscription filter (call_id) and the per-sender rate check.
create index idx_call_signals_call_time on public.call_signals (call_id, created_at);
create index idx_call_signals_sender_time on public.call_signals (sender_id, created_at desc);

alter table public.call_signals enable row level security;

-- A signal is readable only by the call's two participants. The
-- subquery runs under the calls SELECT policy too, so a
-- non-participant's EXISTS is false twice over — the explicit
-- caller/callee check is what the policy means, and it is written
-- out so the rule is readable without chasing the calls policy.
drop policy if exists "call_signals_select_participant" on public.call_signals;
create policy "call_signals_select_participant"
  on public.call_signals for select
  to authenticated
  using (
    exists (
      select 1 from public.calls c
      where c.id = call_signals.call_id
        and (c.caller_id = auth.uid() or c.callee_id = auth.uid())
    )
  );

-- Backstop only: the app sends through send_call_signal() (§4), which
-- also logs refusals. A tampered client that inserts directly still
-- fails here — but that failure writes no log row (RLS denials are
-- not logged), which is why the RPC is the path that matters.
drop policy if exists "call_signals_insert_participant" on public.call_signals;
create policy "call_signals_insert_participant"
  on public.call_signals for insert
  to authenticated
  with check (
    sender_id = auth.uid()
    and exists (
      select 1 from public.calls c
      where c.id = call_signals.call_id
        and (c.caller_id = auth.uid() or c.callee_id = auth.uid())
    )
  );

-- postgres_changes subscriptions need the table in the publication
-- (same guarded pattern as 0023 — a plain ADD TABLE fails on re-run).
do $$
declare
  t text;
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'call_signals'
  ) then
    execute 'alter publication supabase_realtime add table public.call_signals';
  end if;
end $$;

-- ─── 2. New event type: call_signal_refused ────────────────────────────────
-- Extends the 0042 allowlist (15 types) in place. The inline CHECK
-- is auto-named security_events_event_type_check (0019, re-added in
-- 0042); DROP IF EXISTS first, per the repo rule.
alter table public.security_events
  drop constraint if exists security_events_event_type_check;

alter table public.security_events
  add constraint security_events_event_type_check
  check (event_type in (
    'send_blocked',
    'rate_limit_hit',
    'call_refused',
    'login_failed',
    'spark_refused',
    'login_pattern_suspicious',
    'account_creation_spike',
    'session_anomaly',
    'bot_like_activity',
    'password_reset_suspicious',
    'admin_access_attempt',
    'policy_violation_repeat',
    'upload_failed',
    'call_abuse',
    'admin_rate_limit',
    'call_signal_refused'
  ));

-- ─── 3. log_security_event — same writer, wider allowlist ──────────────────
-- 0042's 4-argument version, body reproduced exactly with the one new
-- type added. Signature unchanged, so CREATE OR REPLACE is enough
-- (grants survive — no re-grant needed).
create or replace function public.log_security_event(
  p_event_type text,
  p_details jsonb default null,
  p_severity text default 'low',
  p_source text default null
)
returns void as $$
declare
  v_severity text := 'low';
  v_source text := null;
begin
  if p_event_type is null or p_event_type not in (
    'send_blocked',
    'rate_limit_hit',
    'call_refused',
    'login_failed',
    'spark_refused',
    'login_pattern_suspicious',
    'account_creation_spike',
    'session_anomaly',
    'bot_like_activity',
    'password_reset_suspicious',
    'admin_access_attempt',
    'policy_violation_repeat',
    'upload_failed',
    'call_abuse',
    'admin_rate_limit',
    'call_signal_refused'
  ) then
    return;
  end if;

  if p_details is not null and char_length(p_details::text) > 2000 then
    return;
  end if;

  if p_severity in ('informational', 'low', 'medium', 'high', 'critical') then
    v_severity := p_severity;
  end if;

  if p_source in ('rpc', 'middleware', 'client', 'cron', 'layout') then
    v_source := p_source;
  end if;

  insert into public.security_events (user_id, event_type, details, severity, source)
  values (auth.uid(), p_event_type, coalesce(p_details, '{}'::jsonb), v_severity, v_source);
exception when others then
  return;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

-- ─── 4. authorize_call_signaling — join gate ───────────────────────────────
-- Called by the client before subscribing to a call's signals.
-- Returns the 0025 envelope. Success writes no log row (every real
-- call join would otherwise spam the log). Refusals log
-- 'call_signal_refused' (medium, rpc) with the reason only — never
-- the call id, never an SDP, never an ICE candidate. The client
-- message is the same whether the call does not exist or the caller
-- is not a participant, so a stranger cannot probe for live call ids.
create or replace function public.authorize_call_signaling(
  p_call_id uuid
)
returns jsonb as $$
declare
  v_call public.calls;
begin
  select * into v_call
  from public.calls
  where id = p_call_id;

  if not found then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_found'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.caller_id <> auth.uid() and v_call.callee_id <> auth.uid() then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'not_a_participant'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.status not in ('ringing', 'accepted') then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_active'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'call_not_active', 'message', 'This call has ended');
  end if;

  return jsonb_build_object('ok', true);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.authorize_call_signaling(uuid) to authenticated;

-- ─── 5. send_call_signal — the only send path ──────────────────────────────
-- Checks, in order: the call exists and the sender is a participant
-- (from the calls row); the call is still ringing/accepted; the
-- event is one of the five; the payload is a JSON object of at most
-- 16 KB (an SDP offer/answer is a few KB; ICE candidates are a few
-- hundred bytes); the sender has sent fewer than 120 signals for
-- this call in the last minute. Refusals are returned, never raised
-- (0025 contract), and logged before the return so the row commits.
create or replace function public.send_call_signal(
  p_call_id uuid,
  p_event text,
  p_payload jsonb
)
returns jsonb as $$
declare
  v_call public.calls;
  v_signal_id uuid;
begin
  select * into v_call
  from public.calls
  where id = p_call_id;

  if not found then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_found'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.caller_id <> auth.uid() and v_call.callee_id <> auth.uid() then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'not_a_participant'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.status not in ('ringing', 'accepted') then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_active'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'call_not_active', 'message', 'This call has ended');
  end if;

  if p_event not in ('offer', 'answer', 'ice-candidate', 'ready', 'hangup') then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'invalid_event'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'invalid_event', 'message', 'Invalid signal');
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or char_length(p_payload::text) > 16384 then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'invalid_payload'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'invalid_payload', 'message', 'Invalid signal');
  end if;

  if (
    select count(*)
    from public.call_signals
    where call_id = p_call_id
      and sender_id = auth.uid()
      and created_at > now() - interval '1 minute'
  ) >= 120 then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'signal_rate_limit'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  insert into public.call_signals (call_id, sender_id, event, payload)
  values (p_call_id, auth.uid(), p_event, p_payload)
  returning id into v_signal_id;

  return jsonb_build_object('ok', true, 'signal_id', v_signal_id);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_call_signal(uuid, text, jsonb) to authenticated;

-- ─── 6. Delete a call's signals when it ends ───────────────────────────────
-- Terminal statuses only (ended / declined / missed). A ringing call
-- that is accepted keeps its signals — the offer/answer/ICE exchange
-- is still in flight until the call ends.
create or replace function public.cleanup_call_signals_on_call_end()
returns trigger as $$
begin
  if new.status in ('ended', 'declined', 'missed')
    and (old.status is distinct from new.status) then
    delete from public.call_signals where call_id = new.id;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_calls_cleanup_signals on public.calls;
create trigger trg_calls_cleanup_signals
  after update of status on public.calls
  for each row execute function public.cleanup_call_signals_on_call_end();

-- ─── 7. prune_call_signals — orphan rows (calls stuck ringing) ─────────────
-- Signals older than 1 hour cannot belong to a live call: a call
-- that is still ringing after an hour is dead (the ring timeout is
-- 45 seconds), and ended calls are already cleaned by the trigger.
-- Service-role only, called by the cron cleanup route (same pattern
-- as prune_call_rate_log, 0009/0016).
create or replace function public.prune_call_signals()
returns integer as $$
declare
  v_deleted integer;
begin
  delete from public.call_signals
  where created_at < now() - interval '1 hour';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

revoke all on function public.prune_call_signals() from public;
grant execute on function public.prune_call_signals() to service_role;

-- ─── 8. admin_list_security_events — allow the new type as a filter ────────
-- 0042's function, body reproduced exactly with 'call_signal_refused'
-- added to the p_type allowlist only. Signature unchanged, so CREATE
-- OR REPLACE is enough (grants survive — no re-grant needed). Without
-- this, filtering Safety by the new type raises 'Invalid type filter'.
create or replace function public.admin_list_security_events(
  p_type text,
  p_severity text,
  p_status text,
  p_user_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_cursor timestamptz,
  p_limit int
)
returns setof jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_b_rank integer := null;
  v_b_id uuid := null;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_type is not null and p_type not in (
    'send_blocked', 'rate_limit_hit', 'call_refused', 'login_failed',
    'spark_refused', 'login_pattern_suspicious', 'account_creation_spike',
    'session_anomaly', 'bot_like_activity', 'password_reset_suspicious',
    'admin_access_attempt', 'policy_violation_repeat', 'upload_failed',
    'call_abuse', 'admin_rate_limit', 'call_signal_refused') then
    raise exception 'Invalid type filter';
  end if;
  if p_severity is not null and p_severity not in
    ('informational', 'low', 'medium', 'high', 'critical') then
    raise exception 'Invalid severity filter';
  end if;
  if p_status is not null and p_status not in
    ('new', 'investigating', 'resolved', 'false_positive') then
    raise exception 'Invalid status filter';
  end if;

  if p_cursor is not null then
    select
      case e.severity
        when 'critical' then 0 when 'high' then 1 when 'medium' then 2
        when 'low' then 3 else 4 end,
      e.id
    into v_b_rank, v_b_id
    from public.security_events e
    where e.created_at = p_cursor
    order by 1 desc, e.id asc
    limit 1;
  end if;

  return query
  select jsonb_build_object(
    'id', e.id,
    'event_type', e.event_type,
    'severity', e.severity,
    'status', e.status,
    'user_id', e.user_id,
    'details', e.details,
    'source', e.source,
    'created_at', e.created_at,
    'action_taken', e.action_taken
  )
  from public.security_events e
  where (p_type is null or e.event_type = p_type)
    and (p_severity is null or e.severity = p_severity)
    and (p_status is null or e.status = p_status)
    and (p_user_id is null or e.user_id = p_user_id)
    and (p_from is null or e.created_at >= p_from)
    and (p_to is null or e.created_at <= p_to)
    and (
      p_cursor is null
      or (v_b_rank is null and e.created_at < p_cursor)
      or (v_b_rank is not null and (
        (case e.severity
          when 'critical' then 0 when 'high' then 1 when 'medium' then 2
          when 'low' then 3 else 4 end) > v_b_rank
        or ((case e.severity
          when 'critical' then 0 when 'high' then 1 when 'medium' then 2
          when 'low' then 3 else 4 end) = v_b_rank
          and (e.created_at < p_cursor
            or (e.created_at = p_cursor and e.id < v_b_id)))
      ))
    )
  order by
    (case e.severity
      when 'critical' then 0 when 'high' then 1 when 'medium' then 2
      when 'low' then 3 else 4 end),
    e.created_at desc,
    e.id desc
  limit v_limit;
end;
$$;

-- ─── Verify live (run in the Supabase SQL Editor after applying) ───────────
--   select * from public.call_signals limit 0;  -- table exists
--   select tablename from pg_publication_tables
--     where pubname = 'supabase_realtime' and tablename = 'call_signals';
--   select proname from pg_proc
--     where proname in ('authorize_call_signaling','send_call_signal','prune_call_signals');
--   select tgname from pg_trigger where tgname = 'trg_calls_cleanup_signals';
--   select pg_get_constraintdef(oid) from pg_constraint
--     where conrelid = 'public.security_events'::regclass
--       and conname = 'security_events_event_type_check';  -- must list call_signal_refused
