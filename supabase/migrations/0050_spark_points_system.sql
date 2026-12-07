-- ============================================================================
-- Sparks — Migration 0050: Sparks points system (build)
-- ──────────────────────────────────────────────────────────────────────────
-- DECIDED amounts (owner, 2026-12-07 — "too short... make it the way
-- user will enjoy it"). The old draft amounts (20/5/2/5/10) are GONE:
--   profile complete  +100 once   | verified 5x = +500
--   accept Spark      +25         | verified 5x = +125
--   daily chat        +10 /day    | verified 5x = +50
--   voice call        +50         | verified 5x = +250
--   video call        +100        | verified 5x = +500
-- NO streak reward — the owner confirmed no streaks (they push people
-- to open the app just for the count; that is not the Sparks way).
--
-- DECISIONS (from the build brief, all decided, all built here):
--   1. Calls count only when answered AND at least 60 seconds long.
--      Both people earn. Missed / declined / under 60s = nothing.
--   2. Daily conversation +10 is once per day per person you talk to
--      (per chat), only when BOTH people sent at least one real
--      (not deleted) message that day. A "day" is an Africa/Lagos day.
--   3. Existing users with a complete profile get the +100 once at
--      launch (backfill below), recorded in the ledger so the history
--      shows why.
--
-- DESIGN (docs/points-system-design.md, updated with this build):
--   • Ledger = public.spark_transactions, adopted from the 0024 stub
--     (the stub's own header said the points build would either adopt
--     it or replace it — adopted). Extended with reason_code, ref ids
--     and earned_day. Append-only: owner-only SELECT, NO client
--     INSERT/UPDATE/DELETE policy (0024).
--   • Balance = NEW public.spark_point_balances (user_id, total).
--     The total does NOT live on profiles: profile rows are publicly
--     readable, so a total there would leak everyone's score. The
--     design doc says a user sees only their own total — this table
--     enforces exactly that (owner-or-admin SELECT, no client writes).
--   • ONE writer: SECURITY DEFINER award_sparks(). It verifies the
--     underlying fact from the real tables (profile complete? request
--     really accepted? both really chatted today? call really lasted
--     60s?) — the parameters are only pointers. It is NOT granted to
--     authenticated: only the triggers below and the backfill call it.
--     A tampered client cannot mint points.
--   • Idempotency: partial unique indexes make every award once-only,
--     even under races and retries. The balance bumps only when the
--     ledger row really inserted.
--   • Fraud guard: at most 20 call awards per user per Lagos day
--     (voice + video combined). A real day of calls never hits this;
--     a farming loop does.
--
-- LIVE CHECK OWED (not in the repo — flag for the owner before the
-- live run): two triggers exist live on profiles but in NO repo
-- migration — trg_award_profile_complete_sparks and
-- trg_award_signup_sparks. Their provenance is unknown. If they are
-- an earlier points attempt, they must be inspected (and dropped if
-- they write points) before running this migration, or a user could
-- get two ledger rows for one profile completion. This migration's
-- balance is safe either way — it only ever bumps on ITS OWN ledger
-- inserts — but the history could show a duplicate row.
--
-- DEPLOY ORDER: run this migration, then deploy the app code.
-- ============================================================================

-- ─── 1. Ledger: adopt spark_transactions (0024 stub) ────────────────────────
alter table public.spark_transactions
  add column if not exists reason_code text,
  add column if not exists ref_chat_id uuid,
  add column if not exists ref_call_id uuid,
  add column if not exists ref_request_id uuid,
  add column if not exists earned_day date;

-- reason_code is one of the five earning reasons. NULL is allowed
-- only for pre-points rows (none should exist — nothing ever wrote
-- to this table before this migration).
alter table public.spark_transactions
  add constraint spark_transactions_reason_code_check
  check (reason_code is null
     or reason_code in ('profile_complete', 'request_accepted',
                        'daily_conversation', 'voice_call', 'video_call'));

-- One award per event, ever. Partial unique indexes: a retry, a
-- double trigger fire, or a duplicate call can never mint twice.
create unique index if not exists uq_points_profile_complete
  on public.spark_transactions (user_id)
  where reason_code = 'profile_complete';

create unique index if not exists uq_points_request
  on public.spark_transactions (user_id, ref_request_id)
  where reason_code = 'request_accepted';

create unique index if not exists uq_points_daily
  on public.spark_transactions (user_id, ref_chat_id, earned_day)
  where reason_code = 'daily_conversation';

create unique index if not exists uq_points_call
  on public.spark_transactions (user_id, ref_call_id)
  where reason_code in ('voice_call', 'video_call');

create index if not exists idx_spark_transactions_user_reason
  on public.spark_transactions (user_id, reason_code, created_at desc);

comment on table public.spark_transactions is
  'Sparks points ledger (adopted from the 0024 stub). Append-only: one row per award, written only by award_sparks(). Owner-only SELECT; no client writes.';

-- ─── 2. Balances: the total lives here, NOT on profiles ─────────────────────
create table if not exists public.spark_point_balances (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  total      integer not null default 0 check (total >= 0),
  updated_at timestamptz not null default now()
);

alter table public.spark_point_balances enable row level security;

drop policy if exists "spark_point_balances_select_own_or_admin"
  on public.spark_point_balances;
create policy "spark_point_balances_select_own_or_admin"
  on public.spark_point_balances for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin(auth.uid()));

-- No INSERT/UPDATE/DELETE policy: only award_sparks() writes.

comment on table public.spark_point_balances is
  'Sparks points totals, one row per user. Written only by award_sparks(). Kept off profiles on purpose: profile rows are publicly readable, so a total there would leak everyone''s score.';

-- ─── 3. award_sparks(): the ONLY writer ────────────────────────────────────
create or replace function public.award_sparks(
  p_user_id uuid,
  p_reason_code text,
  p_ref_chat_id uuid default null,
  p_ref_call_id uuid default null,
  p_ref_request_id uuid default null,
  p_earned_day date default null
)
returns integer as $$
declare
  v_base integer;
  v_verified boolean;
  v_amount integer;
  v_reason text;
  v_other_name text;
  v_inserted_id uuid;
  v_call record;
  v_request record;
  v_today date := (now() at time zone 'Africa/Lagos')::date;
  v_call_awards_today integer;
begin
  -- Amounts decided by the owner 2026-12-07 (new scheme):
  -- profile 100, accept 25, daily chat 10, voice 50, video 100.
  v_base := case p_reason_code
    when 'profile_complete' then 100
    when 'request_accepted' then 25
    when 'daily_conversation' then 10
    when 'voice_call' then 50
    when 'video_call' then 100
    else 0 end;
  if v_base = 0 then return 0; end if;

  select (is_verified or is_business_verified) into v_verified
  from public.profiles where id = p_user_id;
  if not found then return 0; end if;
  -- Verified users (blue tick or gold business) earn 5x everything.
  v_amount := v_base * (case when v_verified then 5 else 1 end);

  -- Anti-cheat: verify the underlying fact from the real tables.
  -- The parameters are only pointers; the facts decide.
  if p_reason_code = 'profile_complete' then
    if not exists (
      select 1 from public.profiles
      where id = p_user_id
        and btrim(full_name) <> '' and btrim(username) <> ''
        and avatar_url is not null and btrim(avatar_url) <> ''
    ) then return 0; end if;
    v_reason := 'You completed your profile';

  elsif p_reason_code = 'request_accepted' then
    select * into v_request
    from public.spark_requests where id = p_ref_request_id;
    if not found
      or v_request.receiver_id <> p_user_id
      or v_request.status <> 'accepted' then
      return 0;
    end if;
    select full_name into v_other_name
    from public.profiles where id = v_request.sender_id;
    v_reason := 'You accepted ' || coalesce(v_other_name, 'someone')
      || '''s Spark Request';

  elsif p_reason_code = 'daily_conversation' then
    if p_ref_chat_id is null or p_earned_day is null then return 0; end if;
    -- Both members sent at least one real (not deleted) message in
    -- this chat on that Lagos day.
    if (select count(distinct sender_id) from public.messages
        where chat_id = p_ref_chat_id and deleted_at is null
          and (created_at at time zone 'Africa/Lagos')::date = p_earned_day) < 2 then
      return 0;
    end if;
    select p.full_name into v_other_name
    from public.profiles p
    join public.chat_members cm on cm.user_id = p.id
    where cm.chat_id = p_ref_chat_id and cm.user_id <> p_user_id
    limit 1;
    v_reason := 'Daily chat with ' || coalesce(v_other_name, 'someone');

  elsif p_reason_code in ('voice_call', 'video_call') then
    select * into v_call from public.calls where id = p_ref_call_id;
    if not found
      or v_call.status <> 'ended'
      or v_call.answered_at is null or v_call.ended_at is null
      or v_call.ended_at - v_call.answered_at < interval '60 seconds'
      or v_call.call_type <> (case when p_reason_code = 'voice_call' then 'voice' else 'video' end)
      or (p_user_id <> v_call.caller_id and p_user_id <> v_call.callee_id) then
      return 0;
    end if;
    -- Fraud guard: at most 20 call awards per user per Lagos day,
    -- voice and video combined. A real day of calls never hits this;
    -- a farming loop does.
    select count(*) into v_call_awards_today
    from public.spark_transactions
    where user_id = p_user_id
      and reason_code in ('voice_call', 'video_call')
      and (created_at at time zone 'Africa/Lagos')::date = v_today;
    if v_call_awards_today >= 20 then return 0; end if;
    select full_name into v_other_name from public.profiles
    where id = (case when p_user_id = v_call.caller_id
                     then v_call.callee_id else v_call.caller_id end);
    v_reason := (case when p_reason_code = 'voice_call'
                      then 'Voice call with ' else 'Video call with ' end)
      || coalesce(v_other_name, 'someone')
      || ', ' || greatest(1, floor(extract(epoch from (v_call.ended_at - v_call.answered_at)) / 60))::text
      || ' min';
  end if;

  -- Insert the ledger row. ON CONFLICT DO NOTHING + the partial
  -- unique indexes make every award once-only, even under races
  -- and retries. Only bump the total when the row really inserted.
  insert into public.spark_transactions
    (user_id, amount, reason, reason_code,
     ref_chat_id, ref_call_id, ref_request_id, earned_day)
  values
    (p_user_id, v_amount, v_reason, p_reason_code,
     p_ref_chat_id, p_ref_call_id, p_ref_request_id, p_earned_day)
  on conflict do nothing
  returning id into v_inserted_id;

  if v_inserted_id is null then return 0; end if;

  insert into public.spark_point_balances (user_id, total)
  values (p_user_id, v_amount)
  on conflict (user_id) do update
    set total = public.spark_point_balances.total + excluded.total,
        updated_at = now();

  return v_amount;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.award_sparks(uuid, text, uuid, uuid, uuid, date) is
  'The ONLY writer of Sparks points. Verifies the earning fact from the real tables, applies the 5x verified multiplier, inserts one ledger row (once-only via unique indexes) and bumps the balance. Returns the amount awarded, or 0 when nothing was earned. Not granted to clients — only triggers and the backfill call it.';

-- No EXECUTE grant: only the triggers below and the backfill call it.
revoke all on function public.award_sparks(uuid, text, uuid, uuid, uuid, date) from public;

-- ─── 4. Earning hooks (triggers call award_sparks; clients never do) ───────

-- Profile complete: full name + username + avatar all set. Awarded once,
-- ever — the unique index makes later edits (new avatar, new name) safe.
create or replace function public.trg_award_profile_complete()
returns trigger as $$
begin
  if new.full_name is not null and btrim(new.full_name) <> ''
     and new.username is not null and btrim(new.username) <> ''
     and new.avatar_url is not null and btrim(new.avatar_url) <> '' then
    perform public.award_sparks(new.id, 'profile_complete');
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_points_profile_complete on public.profiles;
create trigger trg_points_profile_complete
  after insert or update of full_name, username, avatar_url on public.profiles
  for each row execute function public.trg_award_profile_complete();

-- Spark accepted: the ACCEPTING user earns (the sender gets nothing for
-- sending). Fires on the status change, so both accept paths are
-- covered: respond_to_spark_request AND the auto-accept inside
-- send_spark_request (a reverse pending request).
create or replace function public.trg_award_request_accepted()
returns trigger as $$
begin
  if old.status = 'pending' and new.status = 'accepted' then
    perform public.award_sparks(new.receiver_id, 'request_accepted', null, null, new.id, null);
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_points_request_accepted on public.spark_requests;
create trigger trg_points_request_accepted
  after update of status on public.spark_requests
  for each row execute function public.trg_award_request_accepted();

-- Daily conversation: when a message makes the day "meaningful" — both
-- members sent at least one real message in this chat today — both
-- earn +10 once for that chat and day. Fires on every message insert;
-- the award is idempotent, so repeat fires are harmless.
create or replace function public.trg_award_daily_conversation()
returns trigger as $$
declare
  v_other uuid;
  v_today date := (new.created_at at time zone 'Africa/Lagos')::date;
  v_both boolean;
begin
  if new.deleted_at is not null then return new; end if;
  select user_id into v_other from public.chat_members
  where chat_id = new.chat_id and user_id <> new.sender_id limit 1;
  if v_other is null then return new; end if;

  select count(distinct sender_id) >= 2 into v_both
  from public.messages
  where chat_id = new.chat_id and deleted_at is null
    and (created_at at time zone 'Africa/Lagos')::date = v_today;

  if v_both then
    perform public.award_sparks(new.sender_id, 'daily_conversation', new.chat_id, null, null, v_today);
    perform public.award_sparks(v_other, 'daily_conversation', new.chat_id, null, null, v_today);
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_points_daily_conversation on public.messages;
create trigger trg_points_daily_conversation
  after insert on public.messages
  for each row execute function public.trg_award_daily_conversation();

-- Calls: when a call ends, both people earn if it was answered and
-- lasted at least 60 seconds. The duration check lives in
-- award_sparks, so this trigger stays small.
create or replace function public.trg_award_call()
returns trigger as $$
begin
  if old.status is distinct from 'ended' and new.status = 'ended' then
    perform public.award_sparks(new.caller_id,
      case when new.call_type = 'voice' then 'voice_call' else 'video_call' end,
      null, new.id, null, null);
    perform public.award_sparks(new.callee_id,
      case when new.call_type = 'voice' then 'voice_call' else 'video_call' end,
      null, new.id, null, null);
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_points_call on public.calls;
create trigger trg_points_call
  after update of status on public.calls
  for each row execute function public.trg_award_call();

-- ─── 5. Backfill: existing complete profiles get +100 once ──────────────────
-- Decided 2026-12-07: people who already completed their profile get
-- the +100 at launch, recorded in the ledger so the history shows why.
-- Idempotent: the profile_complete unique index + ON CONFLICT DO
-- NOTHING inside award_sparks make a re-run award nothing twice.
do $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    select id from public.profiles
    where btrim(full_name) <> ''
      and btrim(username) <> ''
      and avatar_url is not null and btrim(avatar_url) <> ''
  loop
    if public.award_sparks(r.id, 'profile_complete') > 0 then
      v_n := v_n + 1;
    end if;
  end loop;
  raise notice 'points backfill: % profile(s) awarded', v_n;
end $$;

-- ─── 6. Admin: total points in circulation (Overview) ───────────────────────
create or replace function public.admin_total_spark_points()
returns bigint as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;
  return coalesce((select sum(total) from public.spark_point_balances), 0);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.admin_total_spark_points() to authenticated;

comment on function public.admin_total_spark_points() is
  'Admin only. Total Sparks points in circulation (sum of all balances). Used by the Control Overview "Spark points" card.';

-- ─── Verification (run live after applying; expect) ─────────────────────────
-- select count(*) from public.spark_transactions where reason_code is not null;  -- backfill rows (one per complete profile)
-- select * from public.spark_point_balances order by total desc;                -- one row per awarded user
-- select proname from pg_proc where proname in ('award_sparks','admin_total_spark_points');  -- 2 rows
-- select tgname from pg_trigger where tgname like 'trg_points%';                -- 4 rows
-- select conname from pg_constraint where conname = 'spark_transactions_reason_code_check';  -- 1 row
