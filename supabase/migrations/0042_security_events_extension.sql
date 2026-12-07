-- ============================================================================
-- Sparks — Migration 0042: Sparks Control Phase 4 — security_events
-- extension (plan docs/admin-dashboard-plan-v2.md §2.4, §3.6, §6.4,
-- §7.5; §12 Phase 4)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. Extends `security_events` (0019) IN PLACE — no second log:
--      severity, source, status (triage workflow), action_taken.
--   2. Extends the event-type allowlist CHECK with the 10 new types
--      the spec requires, and updates log_security_event() to match
--      (same function, wider signature with defaults — old call sites
--      keep working). log_security_event() also gains optional
--      severity/source parameters so a call site can say how bad an
--      event is and where it was detected; both default safely.
--   3. Rewrites the 0020 owner-only SELECT policy to read
--      admin_roles via is_admin(auth.uid()) instead of
--      profiles.is_admin. Owner-only stays owner-only.
--   4. Index (status, created_at desc) for the triage queue.
--   5. RPCs: admin_list_security_events, admin_set_event_status,
--      admin_security_counts.
--
-- DEPENDENCIES: apply after 0039 (Phase 2 — log_admin_action and
-- check_admin_rate_limit; 0039 had not landed on disk when this was
-- written, so verify the signatures match before applying) and after
-- 0041. The CHECK constraint dropped below is the auto-named inline
-- CHECK from 0019 (`security_events_event_type_check`); if a future
-- migration renames it, the DROP is IF EXISTS and the ADD would then
-- fail loudly on a duplicate CHECK — re-check the name in that case.
--
-- NEW EVENT TYPES — ONE CALL SITE EACH (plan §3.6): only
-- 'admin_access_attempt' gets a call site in this phase (the
-- middleware, when a non-admin is refused at the hidden admin path).
-- The other nine types are allowlisted now so future phases can log
-- them; until a type has a call site it simply never appears. The
-- logging rule still holds at every site: never log an identifier, a
-- token, a password, or message content (§2.4).
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No alert wiring. The alert sender (services/alert-service.ts)
--     is built and OFF — no code path calls it until the owner
--     confirms the alert address (INV-2, plan §12.0, decision 9).
--   • No retention prune here. security_events retention (90 days
--     low, 1 year medium+, plan §9.4) is the cron route's job.
--   • No change to who can WRITE security_events: still only
--     log_security_event() (SECURITY DEFINER). No client INSERT
--     policy is created.
--
-- LOCAL ONLY — like 0006–0041, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. New columns ─────────────────────────────────────────────────────────
-- severity: assigned by the logging code, not by the viewer (§2.4).
-- source: where it was detected — 'rpc' | 'middleware' | 'client' |
--   'cron' | 'layout'.
-- status: the triage workflow new → investigating → resolved |
--   false_positive (§6.4).
-- action_taken: what was done about it, in plain words.
alter table public.security_events
  add column if not exists severity text not null default 'low'
    check (severity in ('informational', 'low', 'medium', 'high', 'critical')),
  add column if not exists source text null,
  add column if not exists status text not null default 'new'
    check (status in ('new', 'investigating', 'resolved', 'false_positive')),
  add column if not exists action_taken text null;

comment on column public.security_events.severity is
  'How bad the event is (Phase 4, plan §2.4). Assigned by the logging code, never by the viewer.';
comment on column public.security_events.source is
  'Where the event was detected: rpc | middleware | client | cron | layout.';
comment on column public.security_events.status is
  'Triage state (Phase 4, plan §6.4): new → investigating → resolved | false_positive.';
comment on column public.security_events.action_taken is
  'What was done about the event, in plain words (e.g. "user suspended", "no action — normal signup spike").';

-- ─── 2. Extend the event-type allowlist ─────────────────────────────────────
-- The 5 existing types (0019) PLUS the 10 new ones from plan §3.6.
-- The inline CHECK from 0019 is auto-named
-- security_events_event_type_check.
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
    'admin_rate_limit'
  ));

-- ─── 3. log_security_event — same writer, wider signature ───────────────────
-- Old call sites pass (type, details) and keep working: severity
-- defaults to 'low', source to null. New call sites may pass a
-- severity and a source. Invalid values fall back to the defaults —
-- a logging function that threw would break its callers, so this one
-- still never throws and silently drops invalid types / oversized
-- details, exactly as 0019 specified.
-- DROP FUNCTION first: CREATE OR REPLACE cannot change a signature.
drop function if exists public.log_security_event(text, jsonb);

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
    'admin_rate_limit'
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

comment on function public.log_security_event(text, jsonb, text, text) is
  'The only writer for security_events (0019, extended in 0042). Never throws; invalid types / oversized details are silently dropped. Severity defaults to low, source to null; both are validated against their allowlists. Never log an identifier, a token, a password, or message content.';

grant execute on function public.log_security_event(text, jsonb, text, text) to anon, authenticated;

-- ─── 4. Owner-only SELECT, rewritten onto admin_roles ───────────────────────
-- Same policy as 0020, same name, same owner-only effect — only the
-- check changes: admin_roles via is_admin() (0032) instead of
-- profiles.is_admin. DROP POLICY IF EXISTS first, per the repo rule.
drop policy if exists "security_events_select_admin_only" on public.security_events;
create policy "security_events_select_admin_only"
  on public.security_events for select
  to authenticated
  using (public.is_admin(auth.uid()));
-- No INSERT/UPDATE/DELETE policy on purpose: writes stay through
-- log_security_event() only; status changes go through
-- admin_set_event_status() (SECURITY DEFINER) below.

-- ─── 5. Triage-queue index ──────────────────────────────────────────────────
create index if not exists idx_security_events_status_time
  on public.security_events (status, created_at desc);

-- ─── 6. admin_list_security_events ──────────────────────────────────────────
-- Paged (limit ≤ 100), filtered by type/severity/status/user/date.
-- Critical events sort first, then newest first. The cursor is the
-- created_at of the last row on the previous page; because the sort
-- is (severity rank, created_at desc, id desc), the boundary row is
-- reconstructed first (the latest-in-sort-order row sharing the
-- cursor timestamp) so no row is skipped. When no row shares the
-- cursor timestamp, the filter falls back to created_at < cursor.
-- Returns details as stored (capped at 2000 chars by the 0019
-- CHECK). The logging code must never have stored passwords, tokens,
-- keys, identifiers, or message content — this function cannot
-- un-store what a call site wrongly logged.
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
    'call_abuse', 'admin_rate_limit') then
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

comment on function public.admin_list_security_events(text, text, text, uuid, timestamptz, timestamptz, timestamptz, int) is
  'Safety event list (Phase 4, plan §7.5). Critical first, then newest first, paged (limit ≤ 100), filtered by type/severity/status/user/date. Never returns passwords, tokens, keys, identifiers, or message content — the logging code must never have stored them.';

revoke all on function public.admin_list_security_events(text, text, text, uuid, timestamptz, timestamptz, timestamptz, int) from public;
grant execute on function public.admin_list_security_events(text, text, text, uuid, timestamptz, timestamptz, timestamptz, int) to authenticated;

-- ─── 7. admin_set_event_status ──────────────────────────────────────────────
-- The triage step (§6.4): new → investigating → resolved |
-- false_positive, with action_taken recording what was done. Writes
-- an audit row in the same transaction.
create or replace function public.admin_set_event_status(
  p_event_id uuid,
  p_status text,
  p_action_taken text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_event record;
begin
  if not public.is_admin(v_admin) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(v_admin) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_status is null or p_status not in
    ('investigating', 'resolved', 'false_positive') then
    raise exception 'Choose a status';
  end if;

  select * into v_event
  from public.security_events
  where id = p_event_id
  for update;

  if not found then
    raise exception 'Event not found';
  end if;

  update public.security_events
  set status = p_status,
      action_taken = nullif(btrim(coalesce(p_action_taken, '')), '')
  where id = p_event_id;

  perform public.log_admin_action(
    v_admin,
    'security_event_triage',
    v_event.user_id,
    'security_event:' || p_event_id::text,
    null,
    jsonb_build_object('status', v_event.status, 'action_taken', v_event.action_taken),
    jsonb_build_object('status', p_status, 'action_taken', nullif(btrim(coalesce(p_action_taken, '')), ''))
  );

  return p_event_id;
end;
$$;

comment on function public.admin_set_event_status(uuid, text, text) is
  'Triage a security event (Phase 4, plan §6.4 step 2). Status investigating | resolved | false_positive, with action_taken. Writes an audit row.';

revoke all on function public.admin_set_event_status(uuid, text, text) from public;
grant execute on function public.admin_set_event_status(uuid, text, text) to authenticated;

-- ─── 8. admin_security_counts ───────────────────────────────────────────────
-- Aggregates only, for the Safety dashboard top (§2.4): counts by
-- type/day for p_days (≤ 30), events today, top types, and the count
-- of open critical events (status new/investigating — the ones still
-- needing attention). Day boundaries are UTC; the UI states that.
create or replace function public.admin_security_counts(p_days int)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_days int := least(greatest(coalesce(p_days, 30), 1), 30);
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  return jsonb_build_object(
    'days', v_days,
    'events_today', (
      select count(*) from public.security_events
      where created_at >= date_trunc('day', now())
    ),
    'critical_open_count', (
      select count(*) from public.security_events
      where severity = 'critical'
        and status in ('new', 'investigating')
    ),
    'top_types', coalesce((
      select jsonb_agg(jsonb_build_object(
        'event_type', t.event_type,
        'count', t.n
      ) order by t.n desc)
      from (
        select event_type, count(*)::integer as n
        from public.security_events
        where created_at > now() - (v_days || ' days')::interval
        group by event_type
        order by n desc
        limit 5
      ) t
    ), '[]'::jsonb),
    'by_type_day', coalesce((
      select jsonb_agg(jsonb_build_object(
        'day', d.day,
        'event_type', d.event_type,
        'count', d.n
      ) order by d.day desc, d.n desc)
      from (
        select date_trunc('day', created_at)::date as day,
               event_type, count(*)::integer as n
        from public.security_events
        where created_at > now() - (v_days || ' days')::interval
        group by day, event_type
      ) d
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.admin_security_counts(int) is
  'Safety dashboard counts (Phase 4, plan §7.5). Counts by type/day for p_days (≤ 30) + events today + top types + open critical count. Aggregates only; day boundaries are UTC.';

revoke all on function public.admin_security_counts(int) from public;
grant execute on function public.admin_security_counts(int) to authenticated;
