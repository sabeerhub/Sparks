-- ============================================================================
-- Sparks — Migration 0040: Sparks Control Phase 3 — verification requests
-- + evidence (plan docs/admin-dashboard-plan-v2.md §2.3, §3.2, §6.2,
-- §7.4, §10 Verification acceptance; D3 decided and approved by the
-- owner 2026-12-07 — see lib/verification-policy.ts for the evidence
-- list and the 7-day review SLA)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. `verification_requests` — one row per verification application:
--      who asked, which badge, status (pending / more_evidence /
--      approved / declined), the note the user wrote, and who decided
--      it, when, and why. A partial unique index allows only ONE open
--      request per user per badge. RLS: a user may SELECT and INSERT
--      only their own rows; NO client UPDATE/DELETE — status changes
--      go through the admin RPCs below only.
--   2. `verification_evidence` — one row per uploaded evidence file:
--      which request it belongs to and its path in the private bucket.
--      RLS is ON with NO policies (default-deny): clients can neither
--      read nor write rows. The requester registers a file they just
--      uploaded through add_verification_evidence(); the admin reads
--      the paths through admin_list_verification_requests().
--   3. Private bucket `verification-evidence` (public = false):
--      INSERT/UPDATE only by the requester at their own path
--      {user_id}/{request_id}/{file}; SELECT and DELETE admin-only.
--      There is NO public read policy — evidence is never a public
--      URL. Files are viewed by the admin through a short-expiry
--      signed URL made client-side (services/admin-verification-
--      service.ts). Never in chat-media. Pattern copied from the
--      avatars bucket, migration 0022.
--   4. `notifications` gains one more allowed type, 'verification',
--      so the decision RPCs can notify the user in-app (approved /
--      declined with the reason / more evidence / revoked). The old
--      CHECK listed only message, spark_request, spark_accepted and
--      mention, so a verification notification would have been
--      refused by the database.
--   5. RPCs (all SECURITY DEFINER, set search_path = public, pg_temp):
--        request_verification(p_badge_id, p_note) — the user asks for
--          a badge. Refuses premium_diamond (it is never granted
--          manually — approved decision 7 — so it cannot be
--          requested either), refuses a second open request for the
--          same badge, refuses when the user already holds the badge,
--          and refuses a fresh request within 30 days of a decline
--          for the same badge. Returns the request id.
--        add_verification_evidence(p_request_id, p_storage_path) —
--          registers one file the requester just uploaded. The path
--          must start with {caller}/{request_id}/, and the request
--          must be the caller's own open request. Needed because
--          verification_evidence has no client INSERT policy by
--          design. Returns the evidence row id.
--        admin_list_verification_requests(p_status, p_cursor, p_limit)
--          — the admin queue, paged (limit clamped to 1–50), newest
--          first. Each row carries the requester's public info
--          (username, full name, avatar, join date), the evidence
--          PATHS only (never file contents — those are served
--          separately through a short-expiry admin-only signed URL),
--          and the requester's prior decisions. Join date is context
--          only: account age is never proof (approved decision 4).
--        admin_decide_verification(p_request_id, p_decision, p_reason)
--          — approve / decline / more_evidence. Reason required for
--          decline and for more_evidence (the user must be told what
--          is missing). Only blue_verified and official_spark can be
--          decided — a premium_diamond request cannot exist (refused
--          at request time) and is refused here too. On approve: the
--          request is marked decided, a user_badges row is written
--          (reviving a revoked one instead of duplicating it), the
--          profiles.is_verified mirror is set for Blue Verified
--          only, and the user is notified. Re-auth required: a fresh
--          sign-in within the last 10 minutes.
--        admin_revoke_badge(p_user_id, p_badge_id, p_reason) — clears
--          the badge (and the profiles mirror for Blue Verified),
--          notifies the user with the reason. Re-auth required.
--          Refuses premium_diamond explicitly: it is never granted,
--          so there is nothing to revoke.
--      Every admin RPC re-checks is_admin() with the EXPLICIT p_user
--      argument (auth.uid() passed in, never the default) and fails
--      closed. Every state change writes a log_admin_action row in
--      the same transaction.
--
-- DEPLOY ORDER — READ THIS BEFORE APPLYING
--   Migration 0039 (Phase 2) creates log_admin_action() and
--   check_admin_rate_limit(). At the time this file was written,
--   0039 was NOT in the repo yet (Phase 2 was still in progress),
--   so this migration does NOT assume those functions exist: the
--   audit and rate-limit calls are guarded (see _phase3_audit() and
--   _phase3_rate_ok() below) so 0040 applies cleanly on its own and
--   the RPCs keep working — the admin check still fails closed
--   either way. The moment 0039 is applied, the guards start calling
--   the real functions with NO change to this file, and audit rows
--   and rate limiting go live. APPLY 0039 BEFORE 0040 in production
--   so the audit trail and the rate limit are live from day one;
--   do not treat a 0040-only database as fully audited.
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No appeal RPC. Verification appeals belong to Phase 4: the
--     appeals table (migration 0041) does not exist yet at 0040, and
--     this migration must not reference it. A declined user is told
--     on the request screen that they can appeal once the appeal
--     flow exists, and may submit a fresh request after 30 days.
--   • No grant path for Premium Diamond anywhere — no RPC in this
--     file can set it, and request/decide/revoke all refuse it.
--   • No evidence retention job. Evidence is deleted 30 days after
--     the decision (plan §2.3, retention starting point under review
--     per approved decision 10); the prune job lands with the
--     retention work, not here.
--   • No client UPDATE/DELETE on either new table, no public bucket
--     read, no message-content access, no impersonation.
--
-- LOCAL ONLY — like 0006–0038, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner, after migration 0039.
-- ============================================================================

create extension if not exists pgcrypto;

-- ─── 0. notifications: allow the 'verification' type ─────────────────────────
-- The CHECK in 0006 listed only message / spark_request /
-- spark_accepted / mention. The decision RPCs below notify the user
-- in-app, so the type must exist or the insert is refused. DROP +
-- re-ADD (not a blind ADD) so a re-run after a partial apply works.
-- COORDINATOR FIX (2026-12-07): the list MUST also keep the five
-- types migration 0039 added ('warning', 'report_update',
-- 'verification_update', 'appeal_update', 'account_status') — the
-- original version of this block dropped them, which would have made
-- every Phase 2 warning notification (and Phase 4's report/appeal
-- notifications) fail after 0040 ran.
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check
  check (type in ('message', 'spark_request', 'spark_accepted', 'mention', 'missed_call', 'warning', 'report_update', 'verification_update', 'appeal_update', 'account_status', 'verification'));

-- ─── 1. verification_requests ───────────────────────────────────────────────
create table if not exists public.verification_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  badge_id text not null references public.badges(id),
  status text not null default 'pending'
    check (status in ('pending', 'more_evidence', 'approved', 'declined')),
  evidence_note text null,
  decided_by uuid references public.profiles(id),
  decided_at timestamptz null,
  decision_reason text null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.verification_requests is
  'Verification applications (Phase 3, migration 0040). One open request per user per badge (partial unique index below). Status changes go through the admin RPCs only — no client UPDATE/DELETE policy exists on purpose.';

-- One pending / more_evidence request per user per badge.
create unique index if not exists verification_requests_one_open_uidx
  on public.verification_requests (user_id, badge_id)
  where status in ('pending', 'more_evidence');

-- The queue reads by status, newest first.
create index if not exists verification_requests_status_created_idx
  on public.verification_requests (status, created_at desc);

alter table public.verification_requests enable row level security;

drop policy if exists "verification_requests_select_own" on public.verification_requests;
create policy "verification_requests_select_own"
  on public.verification_requests for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "verification_requests_insert_own" on public.verification_requests;
create policy "verification_requests_insert_own"
  on public.verification_requests for insert
  to authenticated
  with check (user_id = auth.uid());
-- No UPDATE/DELETE policy on purpose: only the admin RPCs change a
-- request (SECURITY DEFINER, bypasses RLS).

-- ─── 2. verification_evidence ───────────────────────────────────────────────
create table if not exists public.verification_evidence (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.verification_requests(id) on delete cascade,
  storage_path text not null,
  uploaded_at timestamptz not null default now()
);

comment on table public.verification_evidence is
  'Evidence files for a verification request (Phase 3). storage_path is the path in the private verification-evidence bucket. RLS is ON with NO policies: only the SECURITY DEFINER RPCs read/write it.';

create index if not exists verification_evidence_request_idx
  on public.verification_evidence (request_id);

alter table public.verification_evidence enable row level security;
-- No policies on purpose: default-deny. The requester registers a
-- file through add_verification_evidence(); the admin reads paths
-- through admin_list_verification_requests().

-- ─── 3. Private bucket 'verification-evidence' ──────────────────────────────
-- public = false: there is no public read. Pattern copied from the
-- avatars bucket (0022), with the read side narrowed to admins only.
insert into storage.buckets (id, name, public)
values ('verification-evidence', 'verification-evidence', false)
on conflict (id) do nothing;

-- Requester-only write, own path only: the first folder must be the
-- caller's own id (path is {user_id}/{request_id}/{file}).
drop policy if exists "verification_evidence_insert_own_path" on storage.objects;
create policy "verification_evidence_insert_own_path"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'verification-evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Same check for UPDATE: a re-upload with upsert is an update, not
-- an insert.
drop policy if exists "verification_evidence_update_own_path" on storage.objects;
create policy "verification_evidence_update_own_path"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'verification-evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'verification-evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Admin-only read: only an admin may open an evidence file (through
-- a short-expiry signed URL made client-side). No public SELECT
-- policy exists anywhere for this bucket.
drop policy if exists "verification_evidence_select_admin" on storage.objects;
create policy "verification_evidence_select_admin"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'verification-evidence'
    and public.is_admin(auth.uid())
  );

-- Admin-only delete: the retention job (decision + 30 days) deletes
-- through the admin path. The requester never deletes evidence.
drop policy if exists "verification_evidence_delete_admin" on storage.objects;
create policy "verification_evidence_delete_admin"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'verification-evidence'
    and public.is_admin(auth.uid())
  );

-- ─── 4. Phase 2 contract guards ─────────────────────────────────────────────
-- Migration 0039 (Phase 2) owns log_admin_action() and
-- check_admin_rate_limit(). These two helpers call them ONLY when
-- they exist (to_regproc), so this migration applies cleanly before
-- 0039 lands and the audit/rate-limit go live the moment 0039 is
-- applied, with no change here. The admin check itself is NOT
-- guarded — it always runs and always fails closed.
create or replace function public._phase3_audit(
  p_admin uuid, p_action text, p_target_user uuid, p_target_resource text,
  p_reason text, p_previous jsonb, p_new jsonb)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if to_regproc('public.log_admin_action') is not null then
    perform public.log_admin_action(
      p_admin, p_action, p_target_user, p_target_resource,
      p_reason, p_previous, p_new
    );
  end if;
end;
$$;

comment on function public._phase3_audit(uuid, text, uuid, text, text, jsonb, jsonb) is
  'Internal Phase 3 helper: writes a log_admin_action row (migration 0039) when that function exists, and does nothing when 0039 has not been applied yet. Remove the guard only after 0039 is confirmed live.';

create or replace function public._phase3_rate_ok(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if to_regproc('public.check_admin_rate_limit') is not null then
    return public.check_admin_rate_limit(p_user);
  end if;
  -- 0039 not applied yet: no rate limit to enforce. The admin check
  -- in the caller still runs and still fails closed.
  return true;
end;
$$;

comment on function public._phase3_rate_ok(uuid) is
  'Internal Phase 3 helper: check_admin_rate_limit (migration 0039) when it exists, true when 0039 has not been applied yet.';

-- ─── 5. request_verification ────────────────────────────────────────────────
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
  'A user requests a badge (Phase 3). Own row only. Refuses premium_diamond, a second open request for the same badge, a request when the badge is already held, and a fresh request within 30 days of a decline. Returns the request id.';

revoke all on function public.request_verification(text, text) from public;
grant execute on function public.request_verification(text, text) to authenticated;

-- ─── 6. add_verification_evidence ───────────────────────────────────────────
drop function if exists public.add_verification_evidence(uuid, text);
create or replace function public.add_verification_evidence(p_request_id uuid, p_storage_path text)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_req_user uuid;
  v_req_status text;
  v_id uuid;
begin
  if v_user is null then
    raise exception 'not_authenticated';
  end if;

  select user_id, status into v_req_user, v_req_status
  from public.verification_requests
  where id = p_request_id;

  if not found then
    raise exception 'request_not_found';
  end if;
  if v_req_user <> v_user then
    raise exception 'not_your_request';
  end if;
  if v_req_status not in ('pending', 'more_evidence') then
    raise exception 'request_not_open';
  end if;

  -- The path must be exactly this user's file for this request:
  -- {user_id}/{request_id}/{file}. Anything else is refused, so one
  -- user can never register another user's upload as their evidence.
  if p_storage_path is null
    or position(v_user::text || '/' || p_request_id::text || '/' in p_storage_path) <> 1
    or p_storage_path like '%..%' then
    raise exception 'bad_storage_path';
  end if;

  insert into public.verification_evidence (request_id, storage_path)
  values (p_request_id, p_storage_path)
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.add_verification_evidence(uuid, text) is
  'Registers one evidence file the requester just uploaded to the private bucket (Phase 3). Own open request only, and the path must start with {caller}/{request_id}/. Returns the evidence row id.';

revoke all on function public.add_verification_evidence(uuid, text) from public;
grant execute on function public.add_verification_evidence(uuid, text) to authenticated;

-- ─── 7. admin_list_verification_requests ────────────────────────────────────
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
  'Admin queue for verification requests (Phase 3). Paged (limit clamped to 1–50), newest first, with requester public info, evidence paths only (never contents), and prior decisions. Join date is context only — account age is never proof.';

revoke all on function public.admin_list_verification_requests(text, timestamptz, integer) from public;
grant execute on function public.admin_list_verification_requests(text, timestamptz, integer) to authenticated;

-- ─── 8. admin_decide_verification ───────────────────────────────────────────
drop function if exists public.admin_decide_verification(uuid, text, text);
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

-- ─── 9. admin_revoke_badge ──────────────────────────────────────────────────
drop function if exists public.admin_revoke_badge(uuid, text, text);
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

  -- Re-auth: a fresh sign-in within the last 10 minutes (see §8).
  if auth.jwt() is null
    or (auth.jwt() ->> 'auth_time') is null
    or to_timestamp((auth.jwt() ->> 'auth_time')::double precision)
       <= now() - interval '10 minutes' then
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
