-- ─────────────────────────────────────────────────────────────────────────────
-- 0045_fix_admin_reauth_check.sql — fix the broken fresh-sign-in check
-- in the five sensitive admin RPCs (0040 x2, 0044 x3).
--
-- THE BUG (proven live 2026-12-07 ~21:30 WAT): GoTrue NEVER puts an
-- `auth_time` claim in the access token. A fresh password sign-in token
-- has auth_time = null, but it DOES carry `amr: [{method: 'password',
-- timestamp: <unix seconds>}]` and `session_id`. The five RPCs below
-- checked freshness with an inline block that ONLY read auth_time, so
-- they ALWAYS returned 'reauth_required' and could never succeed — the
-- owner hit this live trying to grant himself Blue Verified (the app
-- said "Your sign-in is older than 10 minutes" right after he entered
-- his correct password). The 10-minute re-auth rule itself is fine;
-- the signal it read was wrong.
--
-- THE FIX: each RPC now calls the shared helper public.admin_fresh_auth()
-- (migration 0039), which is CORRECT — it checks auth_time, then the amr
-- password timestamp, then the current session row's created_at via
-- session_id, whichever signal the token carries. Nothing else changes:
-- every function body is carried forward EXACTLY from its source
-- migration, with ONLY the inline re-auth block replaced. Same
-- parameters, same `returns text`, same is_admin + rate-limit checks in
-- the same order (before the fresh-auth check), same audit writes, same
-- notifications. Because no return type changes, CREATE OR REPLACE works
-- with no DROP FUNCTION. 0041 already calls admin_fresh_auth() and is
-- untouched.
--
-- NOTE (out of scope, same bug): public.admin_set_setting (0043) has an
-- equivalent inline auth_time check (raises exception instead of
-- returning 'reauth_required'). It is NOT fixed here — it needs its own
-- decision because its failure mode differs (exception, not a code).
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── admin_decide_verification — re-auth via admin_fresh_auth() (was: inline auth_time) ───
create or replace function public.admin_decide_verification(
  p_request_id uuid, p_decision text, p_reason text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_req record;
  v_reason text;
  v_badge_label text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public._phase3_rate_ok(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so these RPCs could never succeed.
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  if p_decision not in ('approved', 'declined', 'more_evidence') then
    return 'invalid_decision';
  end if;

  -- A decline must carry a reason the user can see, and a
  -- more-evidence decision must say what is missing.
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if p_decision in ('declined', 'more_evidence') and v_reason is null then
    return 'reason_required';
  end if;

  select * into v_req
  from public.verification_requests
  where id = p_request_id;

  if not found then
    return 'not_found';
  end if;
  -- Only blue_verified and official_spark can be decided. A
  -- premium_diamond request cannot exist (refused at request time),
  -- and it is refused here too — there is no approve path for it.
  if v_req.badge_id not in ('blue_verified', 'official_spark') then
    return 'invalid_badge';
  end if;
  if v_req.status not in ('pending', 'more_evidence') then
    return 'not_pending';
  end if;

  v_badge_label := case v_req.badge_id
    when 'blue_verified' then 'Blue Verified'
    when 'official_spark' then 'Official Spark'
    else v_req.badge_id end;

  if p_decision = 'approved' then
    update public.verification_requests
    set status = 'approved', decided_by = v_user, decided_at = now(),
        decision_reason = v_reason, updated_at = now()
    where id = p_request_id;

    -- Revive a revoked badge row instead of duplicating it; insert
    -- only when the user never held this badge before.
    update public.user_badges
    set revoked_at = null, granted_by = v_user, granted_at = now(), reason = null
    where user_id = v_req.user_id and badge_id = v_req.badge_id
      and revoked_at is not null;
    if not found then
      insert into public.user_badges (user_id, badge_id, granted_by)
      values (v_req.user_id, v_req.badge_id, v_user)
      on conflict do nothing;
    end if;

    -- The profiles mirror is Blue Verified only: Official Spark has
    -- no mirror column, and user_badges is its source of truth.
    if v_req.badge_id = 'blue_verified' then
      update public.profiles
      set is_verified = true, verified_at = now()
      where id = v_req.user_id;
    end if;

    insert into public.notifications (user_id, type, title, body, related_user_id)
    values (v_req.user_id, 'verification', 'Verification approved',
      'Your request for ' || v_badge_label || ' was approved.', v_user);

    perform public._phase3_audit(
      v_user, 'verification_approve', v_req.user_id,
      'verification_request:' || p_request_id::text, v_reason,
      jsonb_build_object('status', v_req.status),
      jsonb_build_object('status', 'approved', 'badge_id', v_req.badge_id)
    );
    return 'approved';

  elsif p_decision = 'declined' then
    update public.verification_requests
    set status = 'declined', decided_by = v_user, decided_at = now(),
        decision_reason = v_reason, updated_at = now()
    where id = p_request_id;

    insert into public.notifications (user_id, type, title, body, related_user_id)
    values (v_req.user_id, 'verification', 'Verification declined',
      'Your request for ' || v_badge_label || ' was declined. Reason: ' || v_reason
      || ' You can submit a fresh request after 30 days, and you can appeal once the appeal flow is available.',
      v_user);

    perform public._phase3_audit(
      v_user, 'verification_decline', v_req.user_id,
      'verification_request:' || p_request_id::text, v_reason,
      jsonb_build_object('status', v_req.status),
      jsonb_build_object('status', 'declined', 'badge_id', v_req.badge_id)
    );
    return 'declined';

  else -- more_evidence: the request stays open, the user is told
       -- what is missing, and decided_by/decided_at record who asked.
    update public.verification_requests
    set status = 'more_evidence', decided_by = v_user, decided_at = now(),
        decision_reason = v_reason, updated_at = now()
    where id = p_request_id;

    insert into public.notifications (user_id, type, title, body, related_user_id)
    values (v_req.user_id, 'verification', 'More evidence needed',
      'We need more evidence for your ' || v_badge_label
      || ' request. What is missing: ' || v_reason, v_user);

    perform public._phase3_audit(
      v_user, 'verification_more_evidence', v_req.user_id,
      'verification_request:' || p_request_id::text, v_reason,
      jsonb_build_object('status', v_req.status),
      jsonb_build_object('status', 'more_evidence', 'badge_id', v_req.badge_id)
    );
    return 'more_evidence';
  end if;
end;
$$;

comment on function public.admin_decide_verification(uuid, text, text) is
  'Admin decision on a verification request (Phase 3): approved / declined / more_evidence. Admin only, rate-limited, fresh sign-in within 10 minutes required. Reason required for decline and more_evidence. Approving writes the user_badges row (+ profiles mirror for Blue Verified) and notifies the user. Every outcome writes an audit row.';

revoke all on function public.admin_decide_verification(uuid, text, text) from public;
grant execute on function public.admin_decide_verification(uuid, text, text) to authenticated;


-- ─── admin_revoke_badge — re-auth via admin_fresh_auth() (was: inline auth_time) ───
create or replace function public.admin_revoke_badge(
  p_user_id uuid, p_badge_id text, p_reason text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_reason text;
  v_badge_label text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public._phase3_rate_ok(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so these RPCs could never succeed.
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  -- Premium Diamond is never granted, so there is nothing to revoke
  -- — refused explicitly, never silently.
  if p_badge_id = 'premium_diamond' then
    return 'premium_diamond_never_granted';
  end if;
  if p_badge_id not in ('blue_verified', 'official_spark') then
    return 'invalid_badge';
  end if;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return 'reason_required';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 'no_such_user';
  end if;

  update public.user_badges
  set revoked_at = now(), reason = v_reason
  where user_id = p_user_id and badge_id = p_badge_id and revoked_at is null;

  if not found then
    return 'badge_not_held';
  end if;

  -- The profiles mirror is Blue Verified only.
  if p_badge_id = 'blue_verified' then
    update public.profiles
    set is_verified = false, verified_at = null
    where id = p_user_id;
  end if;

  v_badge_label := case p_badge_id
    when 'blue_verified' then 'Blue Verified'
    when 'official_spark' then 'Official Spark'
    else p_badge_id end;

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (p_user_id, 'verification', 'Verification revoked',
    'Your ' || v_badge_label || ' badge was removed. Reason: ' || v_reason, v_user);

  perform public._phase3_audit(
    v_user, 'badge_revoke', p_user_id,
    'badge:' || p_badge_id, v_reason,
    jsonb_build_object('badge_id', p_badge_id, 'held', true),
    jsonb_build_object('badge_id', p_badge_id, 'held', false)
  );
  return 'revoked';
end;
$$;

comment on function public.admin_revoke_badge(uuid, text, text) is
  'Admin revokes a badge (Phase 3). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Clears the user_badges row (+ profiles mirror for Blue Verified) and notifies the user with the reason. Refuses premium_diamond: it is never granted, so there is nothing to revoke. Writes an audit row.';

revoke all on function public.admin_revoke_badge(uuid, text, text) from public;
grant execute on function public.admin_revoke_badge(uuid, text, text) to authenticated;


-- ─── admin_set_account_category — re-auth via admin_fresh_auth() (was: inline auth_time) ───
create or replace function public.admin_set_account_category(
  p_user_id uuid, p_category text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_old text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public.check_admin_rate_limit(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so these RPCs could never succeed.
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  if p_category not in ('personal', 'business') then
    return 'invalid_category';
  end if;

  select account_category into v_old
  from public.profiles where id = p_user_id;
  if not found then
    return 'no_such_user';
  end if;
  if v_old = p_category then
    return 'already_' || p_category;
  end if;

  update public.profiles
  set account_category = p_category
  where id = p_user_id;

  perform public.log_admin_action(
    v_user, 'account_category_change', p_user_id,
    'profile:account_category', null,
    jsonb_build_object('account_category', v_old),
    jsonb_build_object('account_category', p_category)
  );
  return 'changed';
end;
$$;

comment on function public.admin_set_account_category(uuid, text) is
  'Owner marks an account personal or business (0044). Admin only, rate-limited, fresh sign-in within 10 minutes required. Writes an audit row. The guard trigger refuses client-role writes, so this RPC is the only path.';

revoke all on function public.admin_set_account_category(uuid, text) from public;
grant execute on function public.admin_set_account_category(uuid, text) to authenticated;


-- ─── admin_grant_verified_direct — re-auth via admin_fresh_auth() (was: inline auth_time) ───
create or replace function public.admin_grant_verified_direct(
  p_user_id uuid, p_reason text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_reason text;
  v_already boolean;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public.check_admin_rate_limit(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so these RPCs could never succeed.
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  -- A grant must carry a reason — it is written to the audit log and
  -- the user is told why they were verified.
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return 'reason_required';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 'no_such_user';
  end if;

  -- Already verified? Either the mirror flag or an active badge row
  -- counts — both must agree, and either one refusing keeps the
  -- grant from duplicating.
  select exists (
    select 1 from public.user_badges
    where user_id = p_user_id and badge_id = 'blue_verified'
      and revoked_at is null
  ) or coalesce(
    (select is_verified from public.profiles where id = p_user_id),
    false
  ) into v_already;
  if v_already then
    return 'already_verified';
  end if;

  -- Revive a revoked badge row instead of duplicating it; insert
  -- only when the user never held this badge before. (Same pattern
  -- as admin_decide_verification's approve path in 0040.)
  update public.user_badges
  set revoked_at = null, granted_by = v_user, granted_at = now(), reason = null
  where user_id = p_user_id and badge_id = 'blue_verified'
    and revoked_at is not null;
  if not found then
    insert into public.user_badges (user_id, badge_id, granted_by)
    values (p_user_id, 'blue_verified', v_user)
    on conflict do nothing;
  end if;

  -- The profiles mirror is Blue Verified only.
  update public.profiles
  set is_verified = true, verified_at = now()
  where id = p_user_id;

  -- Close any open blue_verified request for this user as approved,
  -- so the queue never shows a pending request for someone who
  -- already holds the tick.
  update public.verification_requests
  set status = 'approved', decided_by = v_user, decided_at = now(),
      decision_reason = 'Granted directly by Sparks. ' || v_reason,
      updated_at = now()
  where user_id = p_user_id and badge_id = 'blue_verified'
    and status in ('pending', 'more_evidence');

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (p_user_id, 'verification_update', 'You are verified',
    'Sparks verified your account. Reason: ' || v_reason, v_user);

  perform public.log_admin_action(
    v_user, 'verification_grant_direct', p_user_id,
    'badge:blue_verified', v_reason,
    jsonb_build_object('is_verified', false),
    jsonb_build_object('is_verified', true, 'badge_id', 'blue_verified')
  );
  return 'granted';
end;
$$;

comment on function public.admin_grant_verified_direct(uuid, text) is
  'Company-only direct Blue Verified grant (0044, owner decision 2026-12-07). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Grants without a verification request; hardcodes blue_verified (no badge_id parameter, so Premium Diamond can never be granted here). Writes the user_badges row + profiles mirror, closes any open request for the user as approved, notifies, audits.';

revoke all on function public.admin_grant_verified_direct(uuid, text) from public;
grant execute on function public.admin_grant_verified_direct(uuid, text) to authenticated;


-- ─── admin_revoke_verified_direct — re-auth via admin_fresh_auth() (was: inline auth_time) ───
create or replace function public.admin_revoke_verified_direct(
  p_user_id uuid, p_reason text
)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_reason text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public.check_admin_rate_limit(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039):
  -- it reads auth_time, the amr password timestamp, and the current
  -- session row — whichever signal the token carries. The old inline
  -- check read ONLY auth_time, which GoTrue never puts in the token
  -- (proven live 2026-12-07), so these RPCs could never succeed.
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return 'reason_required';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 'no_such_user';
  end if;

  update public.user_badges
  set revoked_at = now(), reason = v_reason
  where user_id = p_user_id and badge_id = 'blue_verified' and revoked_at is null;

  if not found then
    return 'not_verified';
  end if;

  -- The profiles mirror is Blue Verified only.
  update public.profiles
  set is_verified = false, verified_at = null
  where id = p_user_id;

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (p_user_id, 'verification_update', 'Verification removed',
    'Your Blue Verified badge was removed. Reason: ' || v_reason, v_user);

  perform public.log_admin_action(
    v_user, 'verification_revoke_direct', p_user_id,
    'badge:blue_verified', v_reason,
    jsonb_build_object('is_verified', true, 'badge_id', 'blue_verified'),
    jsonb_build_object('is_verified', false)
  );
  return 'revoked';
end;
$$;

comment on function public.admin_revoke_verified_direct(uuid, text) is
  'Company-only direct Blue Verified revoke (0044, owner decision 2026-12-07). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Clears the user_badges row + profiles mirror, notifies, audits. Refuses when the user does not hold the badge.';

revoke all on function public.admin_revoke_verified_direct(uuid, text) from public;
grant execute on function public.admin_revoke_verified_direct(uuid, text) to authenticated;

