-- ============================================================================
-- Sparks — Migration 0047: gold Business badge
-- ─────────────────────────────────────────────────────────────────────────
-- OWNER DECISION (2026-12-07 ~22:01 WAT): verified BUSINESS accounts get
-- a GOLD badge; personal accounts keep the BLUE tick — like X, where
-- businesses get gold and individuals get blue.
--
-- ONE VERIFICATION, TWO COLOURS. A user holds at most one verified
-- badge: personal = Blue Verified, business = Gold Business Verified
-- (new badge 'business_gold'). The display rule everywhere is:
-- is_business_verified → gold badge; else is_verified → blue badge;
-- else no badge. The category decides the colour — there is NO
-- badge_id parameter anywhere, so Premium Diamond can still never
-- be granted here (approved decision 7).
--
-- CONTENTS:
--   §1  badges: insert 'business_gold'; profiles.is_business_verified
--       + guard trigger extended (0033 function carried forward)
--   §2  admin_grant_verified_direct REDEFINED (0044/0045 body carried
--       forward: category decides blue vs gold)
--   §3  admin_revoke_verified_direct REDEFINED (revokes whichever
--       verified badge is held; clears both mirrors)
--   §4  admin_decide_verification REDEFINED (0040/0045 body carried
--       forward: approving a business Blue Verified request grants gold)
--   §5  admin_revoke_badge REDEFINED (business_gold revocable; clears
--       the gold mirror; premium_diamond still refused)
--   §6  admin_user_detail_json REDEFINED (0044 body + is_business_verified)
--
-- No return type changes, so CREATE OR REPLACE works with no DROP
-- FUNCTION. DEPLOY ORDER: run after 0046.
-- ============================================================================

-- ─── 1. business_gold badge + is_business_verified mirror + guard ──────────
insert into public.badges (id, label, description) values
  ('business_gold', 'Business Gold', 'Gold verification for a verified business account — granted only to business accounts, never to personal accounts.')
on conflict (id) do nothing;

alter table public.profiles
  add column if not exists is_business_verified boolean not null default false;

comment on column public.profiles.is_business_verified is
  'Denormalized mirror of the Business Gold badge (user_badges is the source of truth). Set only by the admin grant RPC; never by client code — see trg_profiles_verified_guard. Business accounts get gold, personal accounts get blue (is_verified); a user holds at most one.';

-- Guard trigger extended (0033 function carried forward, plus the new
-- column): clients cannot flip is_business_verified either. Same role
-- rule as is_verified/is_premium/verified_at — client calls run as
-- `authenticated` (or `anon`); only `postgres` / `service_role` may
-- change these columns (the admin RPCs run security-definer as the
-- function owner, so they pass).
create or replace function public.prevent_verified_badge_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if (new.is_verified is true or new.is_premium is true
        or new.is_business_verified is true or new.verified_at is not null)
      and current_user not in ('postgres', 'service_role') then
      new.is_verified := false;
      new.is_premium := false;
      new.is_business_verified := false;
      new.verified_at := null;
    end if;
    return new;
  end if;

  if (new.is_verified is distinct from old.is_verified
      or new.is_premium is distinct from old.is_premium
      or new.is_business_verified is distinct from old.is_business_verified
      or new.verified_at is distinct from old.verified_at)
    and current_user not in ('postgres', 'service_role') then
    raise exception 'is_verified, verified_at, is_premium and is_business_verified can only be changed by an admin RPC';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_verified_guard on public.profiles;
create trigger trg_profiles_verified_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_verified_badge_change();

-- ─── 2. admin_grant_verified_direct REDEFINED — category decides the colour ─
-- Full 0045 body carried forward, plus: read the TARGET user's
-- account_category. Business → grant 'business_gold' (gold mirror,
-- blue mirror cleared); personal → current blue behaviour (gold
-- mirror cleared). One verification, two colours — no badge_id
-- parameter, so Premium Diamond can never be granted here.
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
  v_category text;
  v_is_business boolean;
  v_badge_id text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public.check_admin_rate_limit(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039).
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  -- A grant must carry a reason — it is written to the audit log and
  -- the user is told why they were verified.
  v_reason := nullif(btrim(coalesce(p_reason, '')), '');
  if v_reason is null then
    return 'reason_required';
  end if;

  -- The target's account type decides the colour of the tick.
  select account_category into v_category
  from public.profiles where id = p_user_id;
  if not found then
    return 'no_such_user';
  end if;
  v_is_business := (v_category = 'business');
  v_badge_id := case when v_is_business then 'business_gold' else 'blue_verified' end;

  -- Already verified? Either badge row or either mirror counts —
  -- a user holds at most one verified badge, so either one refusing
  -- keeps the grant from duplicating. (To switch a user from blue
  -- to gold or back, revoke first, then grant.)
  select exists (
    select 1 from public.user_badges
    where user_id = p_user_id and badge_id in ('blue_verified', 'business_gold')
      and revoked_at is null
  ) or coalesce(
    (select is_verified from public.profiles where id = p_user_id),
    false
  ) or coalesce(
    (select is_business_verified from public.profiles where id = p_user_id),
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
  where user_id = p_user_id and badge_id = v_badge_id
    and revoked_at is not null;
  if not found then
    insert into public.user_badges (user_id, badge_id, granted_by)
    values (p_user_id, v_badge_id, v_user)
    on conflict do nothing;
  end if;

  -- One verification, two colours: set the category's mirror and
  -- clear the other, so the display rule has exactly one flag true.
  if v_is_business then
    update public.profiles
    set is_business_verified = true, is_verified = false, verified_at = now()
    where id = p_user_id;
  else
    update public.profiles
    set is_verified = true, is_business_verified = false, verified_at = now()
    where id = p_user_id;
  end if;

  -- Close any open blue_verified request for this user as approved,
  -- so the queue never shows a pending request for someone who
  -- already holds the tick. (Business requests ask for
  -- blue_verified; the grant gives them gold.)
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
    'badge:' || v_badge_id, v_reason,
    jsonb_build_object('is_verified', false, 'is_business_verified', false),
    jsonb_build_object('is_verified', not v_is_business, 'is_business_verified', v_is_business, 'badge_id', v_badge_id)
  );
  return 'granted';
end;
$$;

comment on function public.admin_grant_verified_direct(uuid, text) is
  'Company-only direct verification grant (0044; redefined in 0047: the target account category decides the colour — business gets Business Gold, personal gets Blue Verified). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Grants without a verification request; hardcodes the badge by category (no badge_id parameter, so Premium Diamond can never be granted here). Writes the user_badges row + profiles mirrors, closes any open request for the user as approved, notifies, audits.';

revoke all on function public.admin_grant_verified_direct(uuid, text) from public;
grant execute on function public.admin_grant_verified_direct(uuid, text) to authenticated;

-- ─── 3. admin_revoke_verified_direct REDEFINED — revokes whichever tick is held ─
-- Full 0045 body carried forward, plus: revoke BOTH verified badge
-- rows if present (history may hold both) and clear BOTH mirrors.
-- Returns 'not_verified' only when the user holds neither.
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
  v_had_blue boolean;
  v_had_gold boolean;
  v_badge_target text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public.check_admin_rate_limit(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039).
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
  v_had_blue := found;

  update public.user_badges
  set revoked_at = now(), reason = v_reason
  where user_id = p_user_id and badge_id = 'business_gold' and revoked_at is null;
  v_had_gold := found;

  if not v_had_blue and not v_had_gold then
    return 'not_verified';
  end if;

  -- Clear both mirrors: the display rule must have no flag true
  -- once the tick is gone.
  update public.profiles
  set is_verified = false, is_business_verified = false, verified_at = null
  where id = p_user_id;

  v_badge_target := case
    when v_had_blue and v_had_gold then 'verified'
    when v_had_gold then 'business_gold'
    else 'blue_verified' end;

  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (p_user_id, 'verification_update', 'Verification removed',
    'Your verification badge was removed. Reason: ' || v_reason, v_user);

  perform public.log_admin_action(
    v_user, 'verification_revoke_direct', p_user_id,
    'badge:' || v_badge_target, v_reason,
    jsonb_build_object('is_verified', v_had_blue, 'is_business_verified', v_had_gold),
    jsonb_build_object('is_verified', false, 'is_business_verified', false)
  );
  return 'revoked';
end;
$$;

comment on function public.admin_revoke_verified_direct(uuid, text) is
  'Company-only direct verification revoke (0044; redefined in 0047: revokes whichever verified badge the user holds — Blue Verified and/or Business Gold — and clears both mirrors). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Notifies, audits. Refuses when the user holds no verified badge.';

revoke all on function public.admin_revoke_verified_direct(uuid, text) from public;
grant execute on function public.admin_revoke_verified_direct(uuid, text) to authenticated;

-- ─── 4. admin_decide_verification REDEFINED — business approval grants gold ─
-- Full 0045 body carried forward, plus: when the approved request is
-- for 'blue_verified' and the requester is a business account, the
-- badge actually granted is 'business_gold' (gold mirror, blue
-- mirror cleared). Personal approvals and Official Spark are
-- unchanged. Decline / more_evidence are unchanged — they reference
-- the requested badge, not the granted one.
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
  v_grant_badge text;
  v_grant_label text;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    return 'not_admin';
  end if;
  if not public._phase3_rate_ok(v_user) then
    return 'rate_limited';
  end if;

  -- Fresh sign-in within 10 minutes, via the shared helper (0039).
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

  -- 0047: the badge actually granted. A business account that asked
  -- for Blue Verified receives Business Gold instead — one
  -- verification, two colours, decided by account category.
  v_grant_badge := v_req.badge_id;
  if v_req.badge_id = 'blue_verified'
    and coalesce(
      (select account_category from public.profiles where id = v_req.user_id),
      'personal'
    ) = 'business' then
    v_grant_badge := 'business_gold';
  end if;
  v_grant_label := case v_grant_badge
    when 'business_gold' then 'Business Gold'
    when 'blue_verified' then 'Blue Verified'
    when 'official_spark' then 'Official Spark'
    else v_grant_badge end;

  if p_decision = 'approved' then
    update public.verification_requests
    set status = 'approved', decided_by = v_user, decided_at = now(),
        decision_reason = v_reason, updated_at = now()
    where id = p_request_id;

    -- Revive a revoked badge row instead of duplicating it; insert
    -- only when the user never held this badge before.
    update public.user_badges
    set revoked_at = null, granted_by = v_user, granted_at = now(), reason = null
    where user_id = v_req.user_id and badge_id = v_grant_badge
      and revoked_at is not null;
    if not found then
      insert into public.user_badges (user_id, badge_id, granted_by)
      values (v_req.user_id, v_grant_badge, v_user)
      on conflict do nothing;
    end if;

    -- The profiles mirrors: Blue Verified has is_verified; Business
    -- Gold has is_business_verified; Official Spark has no mirror
    -- column, and user_badges is its source of truth. Exactly one
    -- verified mirror is true at a time.
    if v_grant_badge = 'business_gold' then
      update public.profiles
      set is_business_verified = true, is_verified = false, verified_at = now()
      where id = v_req.user_id;
    elsif v_grant_badge = 'blue_verified' then
      update public.profiles
      set is_verified = true, is_business_verified = false, verified_at = now()
      where id = v_req.user_id;
    end if;

    insert into public.notifications (user_id, type, title, body, related_user_id)
    values (v_req.user_id, 'verification', 'Verification approved',
      'Your request for ' || v_grant_label || ' was approved.', v_user);

    perform public._phase3_audit(
      v_user, 'verification_approve', v_req.user_id,
      'verification_request:' || p_request_id::text, v_reason,
      jsonb_build_object('status', v_req.status),
      jsonb_build_object('status', 'approved', 'badge_id', v_grant_badge)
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
  'Admin decision on a verification request (Phase 3; redefined in 0047: approving a business Blue Verified request grants Business Gold instead). Admin only, rate-limited, fresh sign-in within 10 minutes required. Reason required for decline and more_evidence. Approving writes the user_badges row (+ profiles mirror for Blue Verified / Business Gold) and notifies the user. Every outcome writes an audit row.';

revoke all on function public.admin_decide_verification(uuid, text, text) from public;
grant execute on function public.admin_decide_verification(uuid, text, text) to authenticated;

-- ─── 5. admin_revoke_badge REDEFINED — Business Gold is revocable ───────────
-- Full 0045 body carried forward, plus: 'business_gold' is an
-- allowed badge to revoke, and revoking it clears the gold mirror
-- (mirroring what already happens for blue_verified/is_verified).
-- Premium Diamond is still refused: it is never granted, so there
-- is nothing to revoke.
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

  -- Fresh sign-in within 10 minutes, via the shared helper (0039).
  if not public.admin_fresh_auth() then
    return 'reauth_required';
  end if;

  -- Premium Diamond is never granted, so there is nothing to revoke
  -- — refused explicitly, never silently.
  if p_badge_id = 'premium_diamond' then
    return 'premium_diamond_never_granted';
  end if;
  if p_badge_id not in ('blue_verified', 'business_gold', 'official_spark') then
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

  -- The profiles mirrors: Blue Verified clears is_verified,
  -- Business Gold clears is_business_verified. Official Spark has
  -- no mirror column.
  if p_badge_id = 'blue_verified' then
    update public.profiles
    set is_verified = false, verified_at = null
    where id = p_user_id;
  elsif p_badge_id = 'business_gold' then
    update public.profiles
    set is_business_verified = false, verified_at = null
    where id = p_user_id;
  end if;

  v_badge_label := case p_badge_id
    when 'blue_verified' then 'Blue Verified'
    when 'business_gold' then 'Business Gold'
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
  'Admin revokes a badge (Phase 3; redefined in 0047: Business Gold is revocable and clears the gold mirror). Admin only, rate-limited, fresh sign-in within 10 minutes required, reason required. Clears the user_badges row (+ profiles mirror for Blue Verified / Business Gold) and notifies the user with the reason. Refuses premium_diamond: it is never granted, so there is nothing to revoke. Writes an audit row.';

revoke all on function public.admin_revoke_badge(uuid, text, text) from public;
grant execute on function public.admin_revoke_badge(uuid, text, text) to authenticated;

-- ─── 6. admin_user_detail_json REDEFINED — adds is_business_verified ────────
-- Full 0044 body carried forward verbatim, plus one field:
-- is_business_verified, so the admin Users detail page shows which
-- badge a user holds (gold for business, blue for personal, none).
-- Return type unchanged (jsonb); DROP first per repo rules.
drop function if exists public.admin_user_detail_json(uuid);
create or replace function public.admin_user_detail_json(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.profiles;
  v_warnings jsonb;
  v_events jsonb;
begin
  select * into v_row from public.profiles where id = p_user_id;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', w.id,
      'reason', w.reason,
      'warned_by', w.warned_by,
      'warned_by_username', wp.username,
      'created_at', w.created_at,
      'acknowledged_at', w.acknowledged_at
    ) order by w.created_at desc
  ), '[]'::jsonb)
  into v_warnings
  from public.user_warnings w
  left join public.profiles wp on wp.id = w.warned_by
  where w.user_id = p_user_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', se.id,
      'event_type', se.event_type,
      'details', se.details,
      'created_at', se.created_at
    ) order by se.created_at desc
  ), '[]'::jsonb)
  into v_events
  from (
    select id, event_type, details, created_at
    from public.security_events
    where user_id = p_user_id
    order by created_at desc
    limit 20
  ) se;

  return jsonb_build_object(
    'id', v_row.id,
    'username', v_row.username,
    'full_name', v_row.full_name,
    'avatar_url', v_row.avatar_url,
    'bio', v_row.bio,
    'location', v_row.location,
    'created_at', v_row.created_at,
    'account_status', v_row.account_status,
    'status_reason', v_row.status_reason,
    'status_changed_at', v_row.status_changed_at,
    -- 0044: account type (personal/business) for the detail page.
    'account_category', v_row.account_category,
    'is_verified', v_row.is_verified,
    -- 0047: gold Business badge mirror, so the detail page shows
    -- which badge a user holds.
    'is_business_verified', v_row.is_business_verified,
    'is_premium', v_row.is_premium,
    'spark_points', null,
    'chats_count', (select count(*) from public.chat_members where user_id = p_user_id),
    'messages_sent', (select count(*) from public.messages where sender_id = p_user_id),
    'calls_count', (select count(*) from public.calls where caller_id = p_user_id or callee_id = p_user_id),
    'warnings', v_warnings,
    'security_events', v_events
  );
end;
$$;

comment on function public.admin_user_detail_json(uuid) is
  'INTERNAL detail builder (Phase 2, 0039; redefined in 0044: adds account_category; redefined in 0047: adds is_business_verified). Shared by admin_get_user and admin_search_user_by_email. Public profile + status + counts (chats, messages sent, calls) + warnings + security events (last 20). Spark points null (unbuilt). Never DOB, email, tokens, or message content. Not granted to clients.';

revoke all on function public.admin_user_detail_json(uuid) from public;
