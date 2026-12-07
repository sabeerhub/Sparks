-- ============================================================================
-- Sparks — Migration 0043: Sparks Control Phase 5 — audit log read,
-- platform settings, legal holds, retention prunes
-- (plan docs/admin-dashboard-plan-v2.md §2.6, §2.7, §3.7, §3.8, §7.7,
-- §9.4, §12 Phase 5, §13 D10; retention periods approved by the owner
-- 2026-12-07 in docs/investigations-inv3-findings.md)
-- ─────────────────────────────────────────────────────────────────────────
-- DEPENDENCY — READ THIS BEFORE APPLYING:
--   This migration builds ON migration 0039 (Phase 2), which creates
--   `admin_actions`, `log_admin_action()`, `platform_settings`,
--   `get_platform_setting()` and `check_admin_rate_limit()`. At the
--   time this file was written (2026-12-07) 0039 did NOT exist yet in
--   the repo — the highest migration present was 0038. Apply 0039
--   FIRST, then this file. The function BODIES below are plpgsql, so
--   Postgres does not resolve the 0039 objects at CREATE time — the
--   file can be created early — but every admin RPC and prune below
--   FAILS at call time until 0039 is applied, and the seeds are
--   skipped (guarded) if `platform_settings` does not exist yet. If
--   you apply 0043 before 0039, RE-RUN 0043 after 0039 lands so the
--   seeds insert.
--   The Phase 3/4 tables (`verification_requests`,
--   `verification_evidence`, `reports`, `report_evidence`,
--   `user_warnings`, `appeals`) are likewise NOT present yet. Every
--   prune that touches them guards with to_regclass() and returns 0
--   until that table exists — 0043 applies cleanly without them.
--   `admin_home_counts` is REDEFINED here (0039 created it; this
--   file carries 0039's body forward verbatim — same envelope, same
--   rolling windows, same answered-rate and activity definitions —
--   and adds the three Phase 5 counts). Normal migration order
--   (0039 before 0043) means this file's version wins, which is the
--   intended one.
--
-- WHAT IT DOES
--   1. Seeds the platform_settings rows Phase 5 owns (ON CONFLICT DO
--      NOTHING — never overwrites a value the owner already changed).
--      Phase 2 already seeds 'spark_request_weekly_limit' = 100 and
--      'message_max_chars' = 4096; those are NOT re-seeded here.
--   2. `legal_holds` — the per-row hold table (INV-3 §5). A hold
--      PAUSES the retention clock; it does not reset it. Only the
--      owner sets or releases one, through the RPCs below.
--   3. Admin RPCs (all SECURITY DEFINER, owner-only, is_admin +
--      check_admin_rate_limit first, fail closed):
--        admin_get_setting / admin_set_setting (re-auth required,
--        per-key server-side validation, every change writes a
--        log_admin_action row with previous/new state),
--        admin_list_audit_log (read-only, paged, filtered),
--        admin_set_legal_hold / admin_release_legal_hold /
--        admin_list_legal_holds, admin_list_admins,
--        get_verification_policy (public-safe read for ANY
--        authenticated user — returns ONLY the two verification keys).
--   4. `admin_home_counts` (full definition, plan §7.7) plus the
--      three Phase 5 counts: pending_verifications, pending_reports,
--      critical_events_today.
--   5. Retention prunes (all SECURITY DEFINER, service_role ONLY,
--      each returns rows deleted, each checks BOTH the global
--      'legal_hold' switch AND the legal_holds table):
--        prune_security_events (info/low 90 days, medium+ 1 year),
--        prune_admin_actions (2 years),
--        prune_reports / prune_verification_requests (records 1 year;
--        evidence rows are NOT deleted here — the cron route deletes
--        the Storage file first, then the row; see §6 below),
--        prune_user_warnings (1 year), prune_appeals (1 year after
--        decision; open appeals are NEVER deleted),
--        list_expired_evidence (the rows the cron two-step processes).
--   6. Audit-log tamper carve-out (INV-3 §3.3): the trigger below
--      raises on any UPDATE, and on any DELETE except one made by the
--      retention job — recognised either by current_user =
--      'postgres' (the SECURITY DEFINER prune runs as postgres) or
--      by the transaction-local flag 'sparks.retention_prune' =
--      'on', which prune_admin_actions() sets before deleting.
--      If 0039 ships its own trigger under a different name that
--      raises on ALL deletes with no carve-out, that trigger must
--      be given the same carve-out or the 2-year prune can never
--      run — see the note on the trigger below.
--
-- RETENTION PERIODS (INV-3, approved 2026-12-07 — nothing forever):
--   security_events info/low ......... 90 days
--   security_events medium+ .......... 1 year
--   admin_actions (audit log) ........ 2 years
--   platform_settings history ........ 2 years (it IS the admin_actions
--                                      previous/new state — no separate job)
--   reports evidence ................. case close + 90 days
--   reports record ................... 1 year
--   verification evidence ............ decision + 30 days
--   verification request record ...... 1 year
--   user_warnings .................... 1 year
--   appeals .......................... 1 year after decision
--
-- WHAT IT DOES NOT DO (deliberately)
--   • Does NOT recreate admin_actions, log_admin_action(),
--     platform_settings, get_platform_setting() or
--     check_admin_rate_limit() — Phase 2 (0039) owns those.
--   • No edit/delete path for the audit log exists anywhere.
--   • No Spark ID anywhere. No Premium Diamond grant path. No groups.
--   • No storage.objects deletes from SQL — the cron route deletes
--     evidence FILES through the Storage API first, then the row.
-- ============================================================================

create extension if not exists pgcrypto;

-- ─── 1. platform_settings seeds ─────────────────────────────────────────────
-- Guarded: if 0039 has not been applied yet, platform_settings does
-- not exist and the seeds are skipped. Re-run this migration after
-- 0039 lands and the seeds insert (ON CONFLICT DO NOTHING, so a
-- re-run never overwrites a value the owner changed).
do $$
begin
  if to_regclass('public.platform_settings') is not null then
    insert into public.platform_settings (key, value) values
      ('verification_evidence_list', '[
        "Government ID photo",
        "A public profile link (Instagram, LinkedIn or X) showing the same name",
        "An organizational document (for companies and organizations)"
      ]'::jsonb),
      ('verification_review_sla_days', '7'::jsonb),
      ('verification_policy', '"Verification is decided by a human who reviews the evidence you submit. A badge is never granted for payment, follower count, account age, or a profile photo alone. Private users are never forced to expose their real identities publicly. Evidence you submit is private, seen only by the reviewer, and deleted 30 days after the decision."'::jsonb),
      ('maintenance_mode', 'false'::jsonb),
      ('announcement', 'null'::jsonb),
      ('failed_login_alert_threshold', '5'::jsonb),
      ('report_spam_threshold', '5'::jsonb),
      ('legal_hold', 'false'::jsonb)
    on conflict (key) do nothing;
  end if;
end $$;

-- failed_login_alert_threshold = 5 failed logins in 15 minutes before a
-- critical event is raised. report_spam_threshold = 5 reports against
-- one target in 7 days before the queue flags a repeat offender. Both
-- are STARTING POINTS (plan §2.7) — a signal only, never an
-- auto-punishment — and the owner can change them in Settings.

-- ─── 2. legal_holds ─────────────────────────────────────────────────────────
create table if not exists public.legal_holds (
  id uuid primary key default gen_random_uuid(),
  table_name text not null,
  row_id uuid not null,
  reason text not null,
  set_by uuid not null references public.profiles(id),
  set_at timestamptz not null default now(),
  released_at timestamptz null,
  released_by uuid null references public.profiles(id)
);

comment on table public.legal_holds is
  'Sparks Control Phase 5 (INV-3 §5). A hold PAUSES the retention clock for one row; it does not reset it. When released, the original clock resumes. Only the owner sets or releases a hold, through admin_set_legal_hold() / admin_release_legal_hold(). Every prune function skips held rows, and the global platform_settings legal_hold switch pauses ALL retention deletes.';

alter table public.legal_holds enable row level security;
-- No policies on purpose: default-deny. Only the SECURITY DEFINER
-- RPCs below touch this table (same pattern as admin_roles, 0032).

create index if not exists idx_legal_holds_table_row
  on public.legal_holds (table_name, row_id);
create index if not exists idx_legal_holds_released_at
  on public.legal_holds (released_at);

-- Index on platform_settings.updated_at (Phase 5; the table itself
-- and its other indexes are Phase 2's).
do $$
begin
  if to_regclass('public.platform_settings') is not null then
    create index if not exists idx_platform_settings_updated_at
      on public.platform_settings (updated_at);
  end if;
end $$;

-- ─── Helpers ────────────────────────────────────────────────────────────────
-- Is the global legal-hold switch on? True means ALL retention
-- deletes pause (INV-3 §5). Fails closed the safe way for a prune:
-- if the setting cannot be read (0039 not applied yet), the prune
-- treats the switch as OFF and proceeds with its per-row hold
-- checks — the per-row table is the real guard, and a missing
-- platform_settings row means no hold was ever set.
create or replace function public.retention_paused()
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_value jsonb;
begin
  begin
    v_value := public.get_platform_setting('legal_hold', 'false'::jsonb);
  exception when undefined_function or undefined_table then
    return false;
  end;
  return coalesce((v_value)::text = 'true', false);
end;
$$;

comment on function public.retention_paused() is
  'True when the global platform_settings legal_hold switch is on. Every prune function checks this first and returns 0 while it is on. Returns false when the setting cannot be read (0039 not applied yet).';

revoke all on function public.retention_paused() from public;
grant execute on function public.retention_paused() to authenticated, service_role;

-- True when this exact row is under an active (unreleased) hold.
create or replace function public.row_under_legal_hold(p_table_name text, p_row_id uuid)
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.legal_holds
    where table_name = p_table_name
      and row_id = p_row_id
      and released_at is null
  );
$$;

comment on function public.row_under_legal_hold(text, uuid) is
  'True when the given row has an active (unreleased) legal hold. Every prune function skips held rows.';

revoke all on function public.row_under_legal_hold(text, uuid) from public;
grant execute on function public.row_under_legal_hold(text, uuid) to authenticated, service_role;

-- Integer-range check for setting validation (jsonb numbers only).
create or replace function public._jsonb_is_int_in_range(p_value jsonb, p_min int, p_max int)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select jsonb_typeof(p_value) = 'number'
    and (p_value::text) ~ '^-?[0-9]+$'
    and (p_value::text)::int between p_min and p_max;
$$;

-- ─── 3. Audit-log tamper carve-out (INV-3 §3.3) ─────────────────────────────
-- The audit log is append-only: no UPDATE, and DELETE only by the
-- retention job. The retention job is recognised two ways, so the
-- carve-out holds whichever of them the live trigger uses:
--   (a) current_user = 'postgres' — prune_admin_actions() below is
--       SECURITY DEFINER, so it runs as postgres; and
--   (b) the transaction-local flag 'sparks.retention_prune' = 'on',
--       which prune_admin_actions() sets before deleting.
-- "Append-only" still holds: nobody edits history; the retention job
-- is the only deleter, and it deletes whole old rows on schedule,
-- never edits one. If 0039 ships its own trigger under a different
-- name that raises on ALL deletes, that trigger must be given this
-- same carve-out — otherwise the 2-year prune can never run and the
-- rejected "forever" comes back silently through a bug.
create or replace function public.prevent_admin_actions_tamper()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'admin_actions is append-only: rows cannot be updated';
  end if;
  -- DELETE: allowed only for the retention job.
  if current_user = 'postgres' then
    return old;
  end if;
  if current_setting('sparks.retention_prune', true) = 'on' then
    return old;
  end if;
  raise exception 'admin_actions is append-only: rows cannot be deleted except by the retention job';
end;
$$;

do $$
begin
  if to_regclass('public.admin_actions') is not null then
    -- COORDINATOR FIX (2026-12-07): 0039 already created
    -- trg_admin_actions_tamper on this table with the same function.
    -- Drop it so exactly one trigger guards the table (this one).
    drop trigger if exists trg_admin_actions_tamper on public.admin_actions;
    drop trigger if exists trg_admin_actions_no_tamper on public.admin_actions;
    create trigger trg_admin_actions_no_tamper
      before update or delete on public.admin_actions
      for each row execute function public.prevent_admin_actions_tamper();
  end if;
end $$;

-- ─── 4. Admin RPCs ──────────────────────────────────────────────────────────
-- Shared rule (plan §4.1, task contract): every admin RPC below
-- begins with is_admin(auth.uid()) — the explicit p_user argument,
-- never the bare default — then check_admin_rate_limit(auth.uid()),
-- and fails closed (raises) on either failure. Every RPC that
-- changes state writes a log_admin_action() row in the same
-- transaction, with previous_state / new_state, so the change is
-- reversible by writing the old value back.

-- ── admin_get_setting ──────────────────────────────────────────────────────
create or replace function public.admin_get_setting(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;
  if p_key not in (
    'spark_request_weekly_limit', 'message_max_chars',
    'verification_evidence_list', 'verification_review_sla_days',
    'verification_policy', 'maintenance_mode', 'announcement',
    'failed_login_alert_threshold', 'report_spam_threshold',
    'legal_hold'
  ) then
    raise exception 'unknown_setting';
  end if;
  return public.get_platform_setting(p_key, null);
end;
$$;

comment on function public.admin_get_setting(text) is
  'Owner only. Returns one platform setting value (null when unset). Unknown keys are refused.';

revoke all on function public.admin_get_setting(text) from public;
grant execute on function public.admin_get_setting(text) to authenticated;

-- ── admin_set_setting ──────────────────────────────────────────────────────
-- Re-auth required: the caller's JWT auth_time must be within the
-- last 10 minutes (a fresh sign-in). The UI re-authenticates with
-- the password first (services/account-service.ts pattern), which
-- issues a fresh token with a new auth_time. auth_time is a unix
-- timestamp in the JWT, so it goes through to_timestamp() — a plain
-- cast to timestamptz would fail on the numeric value.
create or replace function public.admin_set_setting(p_key text, p_value jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_auth_time timestamptz;
  v_previous jsonb;
  v_elem jsonb;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;

  -- Sensitive-action re-auth (10 minutes). Missing auth_time fails closed.
  v_auth_time := to_timestamp((auth.jwt() ->> 'auth_time')::double precision);
  if v_auth_time is null or v_auth_time < now() - interval '10 minutes' then
    raise exception 'reauth_required';
  end if;

  -- Per-key server-side validation. Unknown keys are refused.
  if p_key = 'spark_request_weekly_limit' then
    if not public._jsonb_is_int_in_range(p_value, 1, 1000) then
      raise exception 'invalid_value: spark_request_weekly_limit must be an integer between 1 and 1000';
    end if;
  elsif p_key = 'message_max_chars' then
    if not public._jsonb_is_int_in_range(p_value, 100, 20000) then
      raise exception 'invalid_value: message_max_chars must be an integer between 100 and 20000';
    end if;
  elsif p_key = 'verification_review_sla_days' then
    if not public._jsonb_is_int_in_range(p_value, 1, 30) then
      raise exception 'invalid_value: verification_review_sla_days must be an integer between 1 and 30';
    end if;
  elsif p_key = 'verification_evidence_list' then
    if jsonb_typeof(p_value) <> 'array'
      or jsonb_array_length(p_value) < 1
      or jsonb_array_length(p_value) > 10 then
      raise exception 'invalid_value: verification_evidence_list must be a JSON array of 1 to 10 items';
    end if;
    for v_elem in select * from jsonb_array_elements(p_value) loop
      if jsonb_typeof(v_elem) <> 'string' or length(btrim(v_elem::text, '"')) = 0 then
        raise exception 'invalid_value: verification_evidence_list items must be non-empty strings';
      end if;
    end loop;
  elsif p_key = 'verification_policy' then
    if jsonb_typeof(p_value) <> 'string' or length(btrim(p_value #>> '{}')) = 0 then
      raise exception 'invalid_value: verification_policy must be a non-empty string';
    end if;
  elsif p_key in ('maintenance_mode', 'legal_hold') then
    if jsonb_typeof(p_value) <> 'boolean' then
      raise exception 'invalid_value: % must be a boolean', p_key;
    end if;
  elsif p_key = 'announcement' then
    if p_value is not null and p_value <> 'null'::jsonb then
      if jsonb_typeof(p_value) <> 'object'
        or (p_value ->> 'text') is null
        or length(btrim(p_value ->> 'text')) = 0 then
        raise exception 'invalid_value: announcement must be null or an object with a non-empty text string';
      end if;
    end if;
  elsif p_key in ('failed_login_alert_threshold', 'report_spam_threshold') then
    if not public._jsonb_is_int_in_range(p_value, 1, 100) then
      raise exception 'invalid_value: % must be an integer between 1 and 100', p_key;
    end if;
  else
    raise exception 'unknown_setting';
  end if;

  v_previous := public.get_platform_setting(p_key, null);

  insert into public.platform_settings (key, value, updated_by, updated_at)
  values (p_key, p_value, auth.uid(), now())
  on conflict (key) do update
    set value = excluded.value,
        updated_by = excluded.updated_by,
        updated_at = now();

  -- Audit row in the same transaction: previous/new state, so the
  -- change is reversible by writing the old value back.
  perform public.log_admin_action(
    auth.uid(),
    'setting_change',
    null,
    'setting:' || p_key,
    'Changed in Settings',
    v_previous,
    p_value
  );

  return p_value;
end;
$$;

comment on function public.admin_set_setting(text, jsonb) is
  'Owner only, fresh sign-in within 10 minutes required. Validates the value server-side per key, writes the setting, and logs the change with previous/new state in the same transaction.';

revoke all on function public.admin_set_setting(text, jsonb) from public;
grant execute on function public.admin_set_setting(text, jsonb) to authenticated;

-- ── admin_list_audit_log ───────────────────────────────────────────────────
-- Read-only: there is no edit/delete path for the audit log anywhere.
-- Paged by created_at cursor (descending); limit is clamped to 1–100.
create or replace function public.admin_list_audit_log(
  p_admin_id uuid default null,
  p_action text default null,
  p_target_user_id uuid default null,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_cursor timestamptz default null,
  p_limit int default 20
)
returns table (
  id uuid,
  admin_id uuid,
  action text,
  target_user_id uuid,
  target_resource text,
  reason text,
  previous_state jsonb,
  new_state jsonb,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 100);
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;

  return query
    select a.id, a.admin_id, a.action, a.target_user_id, a.target_resource,
           a.reason, a.previous_state, a.new_state, a.created_at
    from public.admin_actions a
    where (p_admin_id is null or a.admin_id = p_admin_id)
      and (p_action is null or a.action = p_action)
      and (p_target_user_id is null or a.target_user_id = p_target_user_id)
      and (p_from is null or a.created_at >= p_from)
      and (p_to is null or a.created_at <= p_to)
      and (p_cursor is null or a.created_at < p_cursor)
    order by a.created_at desc, a.id desc
    limit v_limit;
end;
$$;

comment on function public.admin_list_audit_log(uuid, text, uuid, timestamptz, timestamptz, timestamptz, int) is
  'Owner only. Paged, filtered read of the append-only audit log. Read-only — no edit/delete path exists.';

revoke all on function public.admin_list_audit_log(uuid, text, uuid, timestamptz, timestamptz, timestamptz, int) from public;
grant execute on function public.admin_list_audit_log(uuid, text, uuid, timestamptz, timestamptz, timestamptz, int) to authenticated;

-- ── legal holds ────────────────────────────────────────────────────────────
create or replace function public.admin_set_legal_hold(
  p_table_name text,
  p_row_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_hold_id uuid;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;
  if p_table_name not in (
    'security_events', 'admin_actions', 'reports', 'report_evidence',
    'verification_requests', 'verification_evidence',
    'user_warnings', 'appeals'
  ) then
    raise exception 'invalid_value: unknown table for legal hold';
  end if;
  if p_row_id is null then
    raise exception 'invalid_value: row id is required';
  end if;
  if p_reason is null or length(btrim(p_reason)) = 0 then
    raise exception 'invalid_value: a reason is required for a legal hold';
  end if;

  insert into public.legal_holds (table_name, row_id, reason, set_by)
  values (p_table_name, p_row_id, btrim(p_reason), auth.uid())
  returning id into v_hold_id;

  perform public.log_admin_action(
    auth.uid(),
    'legal_hold_set',
    null,
    p_table_name || ':' || p_row_id::text,
    p_reason,
    null,
    jsonb_build_object('table', p_table_name, 'row_id', p_row_id, 'reason', p_reason)
  );

  return v_hold_id;
end;
$$;

comment on function public.admin_set_legal_hold(text, uuid, text) is
  'Owner only. Pauses the retention clock for one row (it does not reset it). Audited.';

revoke all on function public.admin_set_legal_hold(text, uuid, text) from public;
grant execute on function public.admin_set_legal_hold(text, uuid, text) to authenticated;

create or replace function public.admin_release_legal_hold(p_hold_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.legal_holds%rowtype;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;
  if p_hold_id is null then
    raise exception 'invalid_value: hold id is required';
  end if;

  update public.legal_holds
  set released_at = now(), released_by = auth.uid()
  where id = p_hold_id and released_at is null
  returning * into v_row;

  if not found then
    raise exception 'invalid_value: no active hold with that id';
  end if;

  perform public.log_admin_action(
    auth.uid(),
    'legal_hold_released',
    null,
    v_row.table_name || ':' || v_row.row_id::text,
    'Released legal hold',
    jsonb_build_object('table', v_row.table_name, 'row_id', v_row.row_id, 'reason', v_row.reason),
    null
  );

  return true;
end;
$$;

comment on function public.admin_release_legal_hold(uuid) is
  'Owner only. Releases a hold; the original retention clock resumes. Audited.';

revoke all on function public.admin_release_legal_hold(uuid) from public;
grant execute on function public.admin_release_legal_hold(uuid) to authenticated;

create or replace function public.admin_list_legal_holds()
returns table (
  id uuid,
  table_name text,
  row_id uuid,
  reason text,
  set_by uuid,
  set_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;

  return query
    select h.id, h.table_name, h.row_id, h.reason, h.set_by, h.set_at
    from public.legal_holds h
    where h.released_at is null
    order by h.set_at desc;
end;
$$;

comment on function public.admin_list_legal_holds() is
  'Owner only. Lists active (unreleased) legal holds.';

revoke all on function public.admin_list_legal_holds() from public;
grant execute on function public.admin_list_legal_holds() to authenticated;

-- ── admin_list_admins ──────────────────────────────────────────────────────
create or replace function public.admin_list_admins()
returns table (
  user_id uuid,
  role text,
  granted_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;

  return query
    select a.user_id, a.role, a.granted_at
    from public.admin_roles a
    where a.revoked_at is null
    order by a.granted_at asc;
end;
$$;

comment on function public.admin_list_admins() is
  'Owner only. Lists current (unrevoked) admins. Granting and revoking use the existing 0032 RPCs grant_admin_role() / revoke_admin_role().';

revoke all on function public.admin_list_admins() from public;
grant execute on function public.admin_list_admins() to authenticated;

-- ── get_verification_policy (public-safe read) ─────────────────────────────
-- Callable by ANY authenticated user. Returns ONLY the two
-- verification keys as one object — nothing else. The user-facing
-- verification request screen reads this at runtime
-- (lib/verification-policy.ts) and falls back to the hardcoded D3
-- constants when the RPC is unavailable. If 0039 is not applied yet,
-- the exception handler returns the same D3 defaults, so the screen
-- still shows the right values.
create or replace function public.get_verification_policy()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_list jsonb;
  v_sla jsonb;
begin
  begin
    v_list := public.get_platform_setting(
      'verification_evidence_list',
      '["Government ID photo", "A public profile link (Instagram, LinkedIn or X) showing the same name", "An organizational document (for companies and organizations)"]'::jsonb
    );
    v_sla := public.get_platform_setting('verification_review_sla_days', '7'::jsonb);
  exception when undefined_function or undefined_table then
    v_list := '["Government ID photo", "A public profile link (Instagram, LinkedIn or X) showing the same name", "An organizational document (for companies and organizations)"]'::jsonb;
    v_sla := '7'::jsonb;
  end;
  return jsonb_build_object(
    'evidence_list', coalesce(v_list, '[]'::jsonb),
    'review_sla_days', coalesce((v_sla)::text, '7')::int
  );
end;
$$;

comment on function public.get_verification_policy() is
  'Public-safe read for any authenticated user. Returns ONLY verification_evidence_list and verification_review_sla_days — no other setting. Falls back to the approved D3 values when the settings table is unavailable.';

revoke all on function public.get_verification_policy() from public;
grant execute on function public.get_verification_policy() to authenticated;

-- ── get_maintenance_mode (narrow public-safe read for the middleware) ───────
-- COORDINATOR FIX (2026-12-07): the middleware must read the
-- maintenance_mode flag, but get_platform_setting() is deliberately
-- NOT granted to clients (0039: ordinary users never see settings
-- rows). Granting the general getter to every signed-in user would
-- expose all settings. This narrow RPC returns ONLY the one boolean
-- the middleware needs, so the middleware never touches the general
-- getter. Fails closed (false) when the table or row is missing.
create or replace function public.get_maintenance_mode()
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select (value)::boolean from public.platform_settings where key = 'maintenance_mode'),
    false
  );
$$;

comment on function public.get_maintenance_mode() is
  'Narrow public-safe read for the middleware maintenance check. Returns ONLY the maintenance_mode boolean (false when unset or unreadable).';

revoke all on function public.get_maintenance_mode() from public;
grant execute on function public.get_maintenance_mode() to authenticated;

-- ─── 5. admin_home_counts (full definition, plan §7.7) ─────────────────────
-- COORDINATOR REWRITE (2026-12-07): this section originally defined
-- the function fresh (0039 did not exist when Phase 5 was written),
-- but its body DRIFTED from 0039's in four ways that would have
-- broken the live Overview page: (1) it returned no 'ok' envelope,
-- so services/admin-users-service.ts unwrapEnvelope() would throw on
-- every call; (2) new_month used the calendar month, not the rolling
-- 30 days 0039 uses; (3) calls_answered_rate was answered_at/total
-- instead of the spec's accepted/(accepted+declined+missed);
-- (4) DAU/WAU/MAU came from user_sessions.last_active_at instead of
-- the spec's server-observed actions, and storage_bytes was database
-- bytes instead of Storage bucket bytes. This version carries 0039's
-- body forward VERBATIM and adds only the three Phase 5 counts.
-- DROP first: CREATE OR REPLACE cannot change a return type.
drop function if exists public.admin_home_counts(text);

create function public.admin_home_counts(p_tz text default 'UTC')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_tz text := public.admin_valid_tz(p_tz);
  v_today date := (now() at time zone v_tz)::date;
  v_week_ago date := v_today - 6;
  v_month_ago date := v_today - 29;
  v_accepted integer;
  v_declined integer;
  v_missed integer;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  select count(*) filter (where status = 'accepted'),
         count(*) filter (where status = 'declined'),
         count(*) filter (where status = 'missed')
    into v_accepted, v_declined, v_missed
  from public.calls;

  return jsonb_build_object(
    'ok', true,
    'total_users', (select count(*) from public.profiles),
    'new_today', (select count(*) from public.profiles where (created_at at time zone v_tz)::date = v_today),
    'new_week', (select count(*) from public.profiles where (created_at at time zone v_tz)::date >= v_week_ago),
    'new_month', (select count(*) from public.profiles where (created_at at time zone v_tz)::date >= v_month_ago),
    'messages_total', (select count(*) from public.messages),
    'messages_today', (select count(*) from public.messages where (created_at at time zone v_tz)::date = v_today),
    'calls_total', (select count(*) from public.calls),
    'calls_today', (select count(*) from public.calls where (started_at at time zone v_tz)::date = v_today),
    'calls_answered_rate', case
      when (v_accepted + v_declined + v_missed) = 0 then null
      else round(v_accepted::numeric / (v_accepted + v_declined + v_missed), 4)
    end,
    'dau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day = v_today),
    'wau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day >= v_week_ago),
    'mau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day >= v_month_ago),
    'suspended_count', (select count(*) from public.profiles where account_status = 'suspended'),
    'banned_count', (select count(*) from public.profiles where account_status = 'banned'),
    'storage_bytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id in ('chat-media', 'avatars')),
    -- Phase 5 counts (tables/columns exist by 0043: 0040 verification_requests, 0041 reports, 0042 severity).
    'pending_verifications', (select count(*) from public.verification_requests where status = 'pending'),
    'pending_reports', (select count(*) from public.reports where status in ('open', 'investigating')),
    'critical_events_today', (select count(*) from public.security_events where severity = 'critical' and (created_at at time zone v_tz)::date = v_today)
  );
end;
$$;

comment on function public.admin_home_counts(text) is
  'Owner only. Overview counts (plan §7.7) as one jsonb object with the 0039 envelope ({ok, ...}): totals, new users today / last 7 days / last 30 days (rolling, in p_tz), messages, calls + answered rate (accepted / (accepted+declined+missed)), DAU/WAU/MAU by server-observed action only, suspended/banned counts, Storage bucket bytes, plus the three Phase 5 counts: pending_verifications, pending_reports, critical_events_today. Aggregates only — no per-user data, no message content.';

revoke all on function public.admin_home_counts(text) from public;
grant execute on function public.admin_home_counts(text) to authenticated;

-- ─── 6. Retention prunes ────────────────────────────────────────────────────
-- All SECURITY DEFINER, granted to service_role ONLY (the 0016
-- pattern). Each returns the number of rows deleted. Each checks
-- BOTH the global legal_hold switch (retention_paused()) AND the
-- per-row legal_holds table, and returns 0 while the global switch
-- is on. The cron route (app/api/cron/cleanup/route.ts) calls them
-- once a day at 03:00 UTC and reports the counts.

-- ── prune_security_events: info/low 90 days, medium+ 1 year ───────────────
-- INV-3 §3.2 enforcement note: the live security_events table (0019)
-- has NO severity column — only event_type and details. The plan's
-- 0030 adds it, but that migration does not exist in the repo yet, so
-- the function checks whether the column exists: if it does, it
-- classifies by severity; if not, it falls back to classifying by
-- event type (login_failed, call_refused, rate_limit_hit = medium+;
-- send_blocked, spark_refused = low). Never deletes by guessing, and
-- never keeps everything because the column is absent.
create or replace function public.prune_security_events()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
  v_has_severity boolean := false;
begin
  if public.retention_paused() then
    return 0;
  end if;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'security_events'
      and column_name = 'severity'
  ) into v_has_severity;

  if v_has_severity then
    delete from public.security_events
    where (
      (severity in ('informational', 'low') and created_at < now() - interval '90 days')
      or (severity in ('medium', 'high', 'critical') and created_at < now() - interval '1 year')
    )
    and not public.row_under_legal_hold('security_events', id);
  else
    -- Fallback: classify by event type (INV-3 §3.2).
    delete from public.security_events
    where (
      (event_type in ('send_blocked', 'spark_refused') and created_at < now() - interval '90 days')
      or (event_type in ('login_failed', 'call_refused', 'rate_limit_hit') and created_at < now() - interval '1 year')
    )
    and not public.row_under_legal_hold('security_events', id);
  end if;

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_security_events() is
  'Retention (INV-3): security_events informational/low older than 90 days, medium+ older than 1 year. Falls back to event-type classification when the severity column does not exist. Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_security_events() from public;
grant execute on function public.prune_security_events() to service_role;

-- ── prune_admin_actions: 2 years ───────────────────────────────────────────
-- The tamper trigger (§3 above) allows this delete: the function is
-- SECURITY DEFINER so it runs as postgres, and it also sets the
-- transaction-local flag the trigger honours. Without that carve-out
-- the 2-year period would be unenforceable and rows would accumulate
-- forever (INV-3 §3.3).
create or replace function public.prune_admin_actions()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
begin
  if public.retention_paused() then
    return 0;
  end if;
  if to_regclass('public.admin_actions') is null then
    return 0;
  end if;

  -- Mark this transaction as the retention job for the tamper trigger.
  perform set_config('sparks.retention_prune', 'on', true);

  delete from public.admin_actions
  where created_at < now() - interval '2 years'
    and not public.row_under_legal_hold('admin_actions', id);

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_admin_actions() is
  'Retention (INV-3): admin_actions older than 2 years. The tamper trigger carves this job out (SECURITY DEFINER runs as postgres; the sparks.retention_prune flag is also set). Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_admin_actions() from public;
grant execute on function public.prune_admin_actions() to service_role;

-- ── prune_reports: case records 1 year ─────────────────────────────────────
-- Deletes ONLY the case record (status resolved/dismissed, closed
-- more than 1 year ago) AND only when no evidence rows remain for
-- it. Evidence rows are deleted by the cron route's two-step (file
-- first through the Storage API, then the row) — never here — because
-- report_evidence cascades on report delete, and deleting the report
-- first would orphan the Storage file. If a file delete failed, the
-- evidence row stays, and this function keeps the report too (fail
-- closed); the next day's run retries.
create or replace function public.prune_reports()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
begin
  if public.retention_paused() then
    return 0;
  end if;
  if to_regclass('public.reports') is null then
    return 0;
  end if;

  delete from public.reports r
  where r.status in ('resolved', 'dismissed')
    and coalesce(r.resolved_at, r.updated_at, r.created_at) < now() - interval '1 year'
    and not public.row_under_legal_hold('reports', r.id)
    and not exists (
      select 1 from public.report_evidence e where e.report_id = r.id
    );

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_reports() is
  'Retention (INV-3): reports resolved/dismissed more than 1 year ago. Never deletes a report that still has evidence rows — the cron route deletes evidence (file first, then row) before this runs. Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_reports() from public;
grant execute on function public.prune_reports() to service_role;

-- ── prune_verification_requests: request records 1 year ────────────────────
-- Same two-step rule as reports: the request record goes only when no
-- evidence rows remain for it (the cron route deletes the ID file
-- first, then the row). Deleting the request first would cascade the
-- evidence row and orphan the file in the verification-evidence bucket.
create or replace function public.prune_verification_requests()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
begin
  if public.retention_paused() then
    return 0;
  end if;
  if to_regclass('public.verification_requests') is null then
    return 0;
  end if;

  delete from public.verification_requests r
  where r.status in ('approved', 'declined')
    and coalesce(r.decided_at, r.updated_at, r.created_at) < now() - interval '1 year'
    and not public.row_under_legal_hold('verification_requests', r.id)
    and not exists (
      select 1 from public.verification_evidence e where e.request_id = r.id
    );

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_verification_requests() is
  'Retention (INV-3): verification requests approved/declined more than 1 year ago. Never deletes a request that still has evidence rows — the cron route deletes evidence (file first, then row) before this runs. Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_verification_requests() from public;
grant execute on function public.prune_verification_requests() to service_role;

-- ── prune_user_warnings: 1 year ────────────────────────────────────────────
create or replace function public.prune_user_warnings()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
begin
  if public.retention_paused() then
    return 0;
  end if;
  if to_regclass('public.user_warnings') is null then
    return 0;
  end if;

  delete from public.user_warnings
  where created_at < now() - interval '1 year'
    and not public.row_under_legal_hold('user_warnings', id);

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_user_warnings() is
  'Retention (INV-3): user_warnings older than 1 year. Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_user_warnings() from public;
grant execute on function public.prune_user_warnings() to service_role;

-- ── prune_appeals: 1 year after decision ───────────────────────────────────
-- Open appeals are NEVER deleted — they are still live work, and only
-- decided ones age out (INV-3 §3.7). The clock starts at decided_at.
create or replace function public.prune_appeals()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted int := 0;
begin
  if public.retention_paused() then
    return 0;
  end if;
  if to_regclass('public.appeals') is null then
    return 0;
  end if;

  delete from public.appeals
  where status in ('upheld', 'rejected')
    and coalesce(decided_at, created_at) < now() - interval '1 year'
    and not public.row_under_legal_hold('appeals', id);

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

comment on function public.prune_appeals() is
  'Retention (INV-3): appeals decided (upheld/rejected) more than 1 year ago. Open appeals are never deleted. Skips held rows; returns 0 while the global legal_hold switch is on. Service-role only.';

revoke all on function public.prune_appeals() from public;
grant execute on function public.prune_appeals() to service_role;

-- ── list_expired_evidence: the rows the cron two-step processes ─────────────
-- Report evidence: parent report resolved/dismissed more than 90 days
-- ago (case close + 90 days). Verification evidence: parent request
-- decided more than 30 days ago (decision + 30 days). Held rows are
-- excluded here, so the route never deletes a held file. Rows with no
-- storage_path (a text-only evidence copy) are included with a null
-- bucket/path — the route deletes the row directly, no file step.
-- The bucket names are returned per row so the route never hardcodes
-- them: 'verification-evidence' (plan §3.2) and 'report-evidence'
-- (the Phase 4 contract — the report-evidence bucket must use this
-- name when Phase 4 creates it).
create or replace function public.list_expired_evidence()
returns table (
  evidence_kind text,
  evidence_id uuid,
  bucket text,
  storage_path text
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if public.retention_paused() then
    return;
  end if;

  if to_regclass('public.report_evidence') is not null
    and to_regclass('public.reports') is not null then
    return query
      select 'report'::text, e.id, 'report-evidence'::text, e.storage_path
      from public.report_evidence e
      join public.reports r on r.id = e.report_id
      where r.status in ('resolved', 'dismissed')
        and coalesce(r.resolved_at, r.updated_at, r.created_at) < now() - interval '90 days'
        and not public.row_under_legal_hold('report_evidence', e.id);
  end if;

  if to_regclass('public.verification_evidence') is not null
    and to_regclass('public.verification_requests') is not null then
    return query
      select 'verification'::text, e.id, 'verification-evidence'::text, e.storage_path
      from public.verification_evidence e
      join public.verification_requests r on r.id = e.request_id
      where r.status in ('approved', 'declined')
        and r.decided_at is not null
        and r.decided_at < now() - interval '30 days'
        and not public.row_under_legal_hold('verification_evidence', e.id);
  end if;
end;
$$;

comment on function public.list_expired_evidence() is
  'Retention (INV-3): evidence rows whose parent case is closed past its period — report evidence case close + 90 days, verification evidence decision + 30 days. Held rows are excluded. The cron route deletes each file through the Storage API FIRST, then the row; a failed file delete keeps the row for the next run. Service-role only.';

revoke all on function public.list_expired_evidence() from public;
grant execute on function public.list_expired_evidence() to service_role;
