-- ─────────────────────────────────────────────────────────────────────────────
-- 0046_fix_admin_set_setting_reauth.sql — fix the broken fresh-sign-in
-- check in the last remaining admin RPC with an inline auth_time check.
--
-- THE BUG (same class as 0045, proven live 2026-12-07 ~21:30 WAT):
-- GoTrue NEVER puts an `auth_time` claim in the access token. A fresh
-- password sign-in token has auth_time = null, but it DOES carry
-- `amr: [{method: 'password', timestamp: <unix seconds>}]` and
-- `session_id`. public.admin_set_setting (0043) checked freshness with
-- an inline block that ONLY read auth_time, so changing ANY platform
-- setting (limits, verification policy, maintenance mode, announcement,
-- legal hold) always raised 'reauth_required' and could never succeed.
-- The 10-minute re-auth rule itself is fine; the signal it read was
-- wrong.
--
-- THE FIX: the function now calls the shared helper
-- public.admin_fresh_auth() (migration 0039), which is CORRECT — it
-- checks auth_time, then the amr password timestamp, then the current
-- session row's created_at via session_id, whichever signal the token
-- carries. Nothing else changes: the body is carried forward EXACTLY
-- from 0043, with ONLY the inline re-auth block replaced (plus the
-- now-dead `v_auth_time` declaration it used, and the corrected
-- comment above the function). Same parameters, same `returns jsonb`,
-- same is_admin + rate-limit checks in the same order (before the
-- fresh-auth check), same per-key validation, same settings write,
-- same audit row. Failure mode is UNCHANGED: this function raises an
-- exception on refusal (it never returns a code), so a stale sign-in
-- still raises 'reauth_required'. Because the return type does not
-- change, CREATE OR REPLACE works with no DROP FUNCTION.
--
-- This was the LAST inline auth_time-only re-auth check in the admin
-- RPCs: 0045 fixed the other five (0040 x2, 0044 x3). After this
-- migration, every sensitive admin action goes through
-- admin_fresh_auth().
-- ─────────────────────────────────────────────────────────────────────────────

-- ── admin_set_setting — re-auth via admin_fresh_auth() (was: inline auth_time) ───
-- Re-auth required: a fresh sign-in within the last 10 minutes.
-- The UI re-authenticates with the password first, which issues a
-- fresh token. The old check read ONLY the JWT's auth_time claim —
-- but GoTrue never puts auth_time in the token (proven live
-- 2026-12-07), so every settings change raised 'reauth_required'.
-- The shared helper (0039) reads whichever freshness signal the
-- token carries instead.
create or replace function public.admin_set_setting(p_key text, p_value jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_previous jsonb;
  v_elem jsonb;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'admin_rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so changing any setting always raised
  -- 'reauth_required'. Failure mode is unchanged: this function
  -- raises an exception (it never returns a code), so a stale
  -- sign-in still raises 'reauth_required'.
  if not public.admin_fresh_auth() then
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
