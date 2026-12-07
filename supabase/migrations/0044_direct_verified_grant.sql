-- ============================================================================
-- Sparks — Migration 0044: company-only verification + business requests
-- ─────────────────────────────────────────────────────────────────────────
-- OWNER DECISIONS (2026-12-07, refined ~20:58 WAT): verification has
-- TWO paths, and no user can obtain the blue tick by doing something
-- in the app or by any client-side action.
--
--   1. PERSONAL accounts: NO request flow. Verification is granted
--      ONLY by the company — the owner, from the admin panel, via
--      the direct grant RPCs in §6–§7 below. A personal user cannot
--      request it and cannot get it by doing anything.
--   2. BUSINESS accounts: CAN request verification. The request
--      flow stays, but only for business accounts. Business
--      verification requires GOVERNMENT documents proving the
--      business is real: CAC certificate, RC number, or similar.
--      Evidence list for business requests: (1) CAC certificate or
--      RC number document, (2) government ID of the business owner
--      or representative, (3) a public business profile link.
--
-- ACCOUNT CATEGORY (§1): no category field existed anywhere (no
-- account_category / account_type / is_business in any migration,
-- type, or screen), so this migration adds it. MODEL (simplest safe
-- option, chosen by the agent and documented here): the column
-- defaults to 'personal' for everyone; the user does NOT pick it at
-- signup (no signup UI change); a guard trigger forces client-role
-- inserts to 'personal' and refuses client-role updates, so only
-- the owner — via admin_set_account_category (§2) — can mark an
-- account as business. A business that signed up as personal asks
-- the owner to mark it; the owner reviews the business first.
-- (Alternative, NOT built: let the user pick Personal/Business once
-- at signup. The document check + owner review is the real gate
-- either way, so this can be added later if the owner wants
-- self-serve.)
--
-- PRICING (recorded here and in the plan doc; NO payment code is
-- built — the subscription is NOT available now):
--   • Blue Verified subscription: ₦1,100/month (Nigeria, DECIDED),
--     $3/month (US, DECIDED 2026-12-07 ~20:59 WAT).
--   • Business review fee (PROPOSED, not decided): one-time
--     ₦2,000 (NG) / $10 (US) when a business requests.
--   • Business discount (follows from the 20% rule): an approved
--     business pays 20% off the monthly price — ₦880/month (NG),
--     $2.40/month (US) — for as long as it stays verified.
-- Premium Diamond stays a separate future subscription and must
-- never be granted manually (approved decision 7).
--
-- SECURITY (already true live, restated so this file stands alone):
--   • user_badges has ONLY a SELECT policy (0033) — no client
--     INSERT/UPDATE/DELETE. Only admin RPCs write it.
--   • profiles.is_verified has the guard trigger
--     trg_profiles_verified_guard (0033) — clients cannot flip it.
--   • admin_decide_verification (0040) already checks is_admin()
--     first and returns 'not_admin' otherwise.
--   • 0 users are currently verified.
--
-- CONTENTS:
--   §1  profiles.account_category + guard trigger
--   §2  admin_set_account_category (owner only)
--   §3  request_verification REDEFINED (business-only gate; full
--       0040 body carried forward, return type unchanged)
--   §4  admin_list_verification_requests REDEFINED (adds
--       account_category to each row; return type CHANGES, so DROP
--       FUNCTION first is required)
--   §5  admin_user_detail_json REDEFINED (adds account_category to
--       the detail object; return type unchanged)
--   §6  admin_grant_verified_direct (company-only grant, no request)
--   §7  admin_revoke_verified_direct (company-only revoke)
--
-- DEPLOY ORDER: run after 0039–0043. No app code change is needed
-- for the RPCs themselves, but deploy together as usual.
-- ============================================================================

-- ─── 1. profiles.account_category + guard ───────────────────────────────────
alter table public.profiles
  add column if not exists account_category text not null default 'personal'
  check (account_category in ('personal', 'business'));

comment on column public.profiles.account_category is
  'Personal or business account (0044). Defaults to personal. Only the owner may change it (admin_set_account_category); a guard trigger refuses client-role writes. Business accounts may request Blue Verified with CAC/RC documents; personal accounts cannot request — the company grants it to them directly.';

-- Guard trigger — clients cannot declare themselves a business.
-- Why a trigger, not a policy: Postgres RLS policies cannot restrict
-- UPDATE by column, and profiles_update_self (0002) lets any user
-- update any column of their own row. Without this trigger, a
-- tampered client could flip their own account_category to
-- 'business' and reach the request flow. Same pattern as the
-- 0033 is_verified guard: client calls run as `authenticated`
-- (or `anon`); SQL in the Supabase dashboard runs as `postgres`,
-- and server-side calls with the service-role key run as
-- `service_role`. Only the last two may set this column.
create or replace function public.prevent_account_category_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if new.account_category is distinct from 'personal'
      and current_user not in ('postgres', 'service_role') then
      new.account_category := 'personal';
    end if;
    return new;
  end if;

  if new.account_category is distinct from old.account_category
    and current_user not in ('postgres', 'service_role') then
    raise exception 'account_category can only be changed by the owner';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_account_category_guard on public.profiles;
create trigger trg_profiles_account_category_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_account_category_change();

-- ─── 2. admin_set_account_category ──────────────────────────────────────────
-- The owner marks an account personal or business. A business that
-- signed up as personal is marked here after the owner checks it.
drop function if exists public.admin_set_account_category(uuid, text);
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

  -- Re-auth: a fresh sign-in within the last 10 minutes (see §6).
  if auth.jwt() is null
    or (auth.jwt() ->> 'auth_time') is null
    or to_timestamp((auth.jwt() ->> 'auth_time')::double precision)
       <= now() - interval '10 minutes' then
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

-- ─── 3. request_verification REDEFINED — business-only ──────────────────────
-- Full 0040 body carried forward verbatim, plus the business gate.
-- Return type unchanged (uuid); DROP first per repo rules.
drop function if exists public.request_verification(text, text);
create or replace function public.request_verification(p_badge_id text, p_note text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid;
begin
  if v_user is null then
    raise exception 'not_authenticated';
  end if;

  -- Premium Diamond is never granted manually (approved decision 7),
  -- so it cannot be requested either. There is no path to it here.
  if p_badge_id = 'premium_diamond' then
    raise exception 'premium_diamond_not_requestable';
  end if;
  if p_badge_id not in ('blue_verified', 'official_spark') then
    raise exception 'unknown_badge';
  end if;

  -- BUSINESS-ONLY (0044, owner decision 2026-12-07): personal
  -- accounts cannot request verification at all — the company
  -- grants it to them directly. Only business accounts may apply,
  -- with CAC/RC documents proving the business is real. A personal
  -- account that reaches this RPC is refused, even if it somehow
  -- opened the request screen.
  if coalesce(
    (select account_category from public.profiles where id = v_user),
    'personal'
  ) <> 'business' then
    raise exception 'personal_accounts_cannot_request';
  end if;

  -- Already holds this badge: nothing to request.
  if exists (
    select 1 from public.user_badges
    where user_id = v_user and badge_id = p_badge_id and revoked_at is null
  ) then
    raise exception 'badge_already_held';
  end if;

  -- One open request per badge (the partial unique index is the
  -- backstop; this check gives the plain error first).
  if exists (
    select 1 from public.verification_requests
    where user_id = v_user and badge_id = p_badge_id
      and status in ('pending', 'more_evidence')
  ) then
    raise exception 'pending_request_exists';
  end if;

  -- A declined user may submit a fresh request after 30 days (§6.2).
  if exists (
    select 1 from public.verification_requests
    where user_id = v_user and badge_id = p_badge_id
      and status = 'declined'
      and decided_at > now() - interval '30 days'
  ) then
    raise exception 'declined_recently_wait_30_days';
  end if;

  insert into public.verification_requests (user_id, badge_id, evidence_note)
  values (v_user, p_badge_id, nullif(btrim(coalesce(p_note, '')), ''))
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.request_verification(text, text) is
  'A user requests a badge (Phase 3, redefined in 0044: BUSINESS-ONLY). Own row only. Refuses premium_diamond, personal accounts (personal_accounts_cannot_request — the company grants personal accounts directly), a second open request for the same badge, a request when the badge is already held, and a fresh request within 30 days of a decline. Returns the request id.';

revoke all on function public.request_verification(text, text) from public;
grant execute on function public.request_verification(text, text) to authenticated;

-- ─── 4. admin_list_verification_requests REDEFINED ──────────────────────────
-- Full 0040 body carried forward verbatim, plus one column:
-- account_category (from the requester's profile row), so the queue
-- shows whether each request is a business request. Return type
-- CHANGES (one more column), so DROP FUNCTION first is REQUIRED —
-- create or replace cannot change a return type.
drop function if exists public.admin_list_verification_requests(text, timestamptz, integer);
create or replace function public.admin_list_verification_requests(
  p_status text, p_cursor timestamptz, p_limit int
)
returns table (
  request_id uuid,
  user_id uuid,
  badge_id text,
  status text,
  evidence_note text,
  decided_by uuid,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz,
  updated_at timestamptz,
  username text,
  full_name text,
  avatar_url text,
  user_created_at timestamptz,
  account_category text,
  evidence_paths text[],
  prior_decisions jsonb
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_limit int;
begin
  -- Admin only, explicit p_user — fails closed for everyone else.
  if v_user is null or not public.is_admin(v_user) then
    raise exception 'not_admin';
  end if;
  if not public._phase3_rate_ok(v_user) then
    raise exception 'rate_limited';
  end if;

  v_limit := least(greatest(coalesce(p_limit, 20), 1), 50);

  return query
  select
    vr.id,
    vr.user_id,
    vr.badge_id,
    vr.status,
    vr.evidence_note,
    vr.decided_by,
    vr.decided_at,
    vr.decision_reason,
    vr.created_at,
    vr.updated_at,
    p.username,
    p.full_name,
    p.avatar_url,
    p.created_at,
    -- 0044: the requester's account type — every request is business
    -- by construction (the §3 gate refuses personal accounts), and
    -- the queue shows it explicitly.
    p.account_category,
    -- Evidence PATHS only — never file contents. Contents are served
    -- separately through a short-expiry admin-only signed URL.
    coalesce((
      select array_agg(ve.storage_path order by ve.uploaded_at)
      from public.verification_evidence ve
      where ve.request_id = vr.id
    ), '{}'::text[]),
    -- Earlier decisions for the same user (not this request), newest
    -- first, so the reviewer sees the history at a glance.
    coalesce((
      select jsonb_agg(d order by d->>'decided_at' desc)
      from (
        select jsonb_build_object(
          'id', pr.id,
          'badge_id', pr.badge_id,
          'status', pr.status,
          'decided_at', pr.decided_at,
          'decision_reason', pr.decision_reason
        ) as d
        from public.verification_requests pr
        where pr.user_id = vr.user_id
          and pr.id <> vr.id
        order by pr.created_at desc
        limit 5
      ) s
    ), '[]'::jsonb)
  from public.verification_requests vr
  join public.profiles p on p.id = vr.user_id
  where (p_status is null or p_status = '' or vr.status = p_status)
    and (p_cursor is null or vr.created_at < p_cursor)
  order by vr.created_at desc
  limit v_limit;
end;
$$;

comment on function public.admin_list_verification_requests(text, timestamptz, integer) is
  'Admin queue for verification requests (Phase 3, redefined in 0044: adds account_category per row). Paged (limit clamped to 1–50), newest first, with requester public info, evidence paths only (never contents), and prior decisions. Join date is context only — account age is never proof.';

revoke all on function public.admin_list_verification_requests(text, timestamptz, integer) from public;
grant execute on function public.admin_list_verification_requests(text, timestamptz, integer) to authenticated;

-- ─── 5. admin_user_detail_json REDEFINED ────────────────────────────────────
-- Full 0039 body carried forward verbatim, plus one field:
-- account_category, so the admin Users detail page (and the
-- email-search result, which shares this builder) shows the
-- account type. Return type unchanged (jsonb); DROP first per
-- repo rules.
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
  'INTERNAL detail builder (Phase 2, 0039; redefined in 0044: adds account_category). Shared by admin_get_user and admin_search_user_by_email. Public profile + status + counts (chats, messages sent, calls) + warnings + security events (last 20). Spark points null (unbuilt). Never DOB, email, tokens, or message content. Not granted to clients.';

revoke all on function public.admin_user_detail_json(uuid) from public;

-- ─── 6. admin_grant_verified_direct ─────────────────────────────────────────
-- Company-only direct Blue Verified grant (owner decision 2026-12-07).
-- Grants WITHOUT a verification request: the personal-account path.
-- Hardcodes badge 'blue_verified' — there is NO badge_id parameter,
-- so no caller can smuggle in 'premium_diamond' or 'official_spark'.
drop function if exists public.admin_grant_verified_direct(uuid, text);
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

  -- Re-auth: a fresh sign-in within the last 10 minutes. auth_time is
  -- epoch seconds in the JWT, so it is converted with to_timestamp.
  -- A missing or stale auth_time refuses (fail closed). This is a
  -- step-up password check, NOT a substitute for MFA (plan §0.5.14).
  if auth.jwt() is null
    or (auth.jwt() ->> 'auth_time') is null
    or to_timestamp((auth.jwt() ->> 'auth_time')::double precision)
       <= now() - interval '10 minutes' then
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

-- ─── 7. admin_revoke_verified_direct ────────────────────────────────────────
drop function if exists public.admin_revoke_verified_direct(uuid, text);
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

  -- Re-auth: a fresh sign-in within the last 10 minutes (see §6).
  if auth.jwt() is null
    or (auth.jwt() ->> 'auth_time') is null
    or to_timestamp((auth.jwt() ->> 'auth_time')::double precision)
       <= now() - interval '10 minutes' then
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
