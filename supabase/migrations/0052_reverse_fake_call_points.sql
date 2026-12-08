-- 0052: Reverse fake call points + harden the call award.
-- What happened (8 Dec 2026 ~02:01 WAT): a cleanup closed 6 test calls that had
-- been stuck on "Connecting" and never carried voice. The call award only
-- checked wall-clock duration (answered -> ended >= 60s), so the stuck calls
-- looked like 64-min, 65-min, 1434-min and 199291-min calls and paid points to
-- both people on each call. 12 fake award rows, 2750 points in total.
-- Part 1: correction rows (negative amounts) + balance fix.
-- Part 2: the call award now requires proof the call actually connected
-- (an 'answer' or 'ice-candidate' signal) and refuses absurd durations (>24h).

-- 1. Allow 'correction' as a ledger reason code.
alter table public.spark_transactions
  drop constraint if exists spark_transactions_reason_code_check;
alter table public.spark_transactions
  add constraint spark_transactions_reason_code_check
  check (reason_code is null or reason_code in ('profile_complete','request_accepted','daily_conversation','voice_call','video_call','correction'));

-- 2. Reverse every fake call award from the cleanup (rows created 01:01:17 UTC
-- 8 Dec 2026 for the 6 stuck calls). One negative row per fake row, linked by
-- ref_call_id, so the history shows exactly what was undone and why.
-- Guarded: if a correction already exists for these calls, insert nothing.
insert into public.spark_transactions
  (user_id, amount, reason, reason_code, ref_call_id, metadata)
select
  user_id,
  -amount,
  'Correction — test call that never connected',
  'correction',
  ref_call_id,
  jsonb_build_object(
    'reverses_reason', reason,
    'reverses_created_at', created_at,
    'note', 'Call never carried voice; points were paid by mistake when stuck test calls were closed during cleanup.'
  )
from public.spark_transactions
where reason_code in ('voice_call','video_call')
  and ref_call_id in (
    'b85abc7e-4c28-4c35-a8e8-07d437c0b841',
    '8b4280b5-f72f-4f40-bf42-adca76d57941',
    '3542e588-1c50-4680-a0c6-32ac43a244a9',
    'e8249610-0087-40df-b99c-fe4de2a12c63',
    '54e75e81-ad8d-4ee0-8a68-6e7a0426bde7',
    '8b750b0a-3d61-42a5-af83-6f6a38189520'
  )
  and created_at >= '2026-12-08 01:01:00+00'
  and created_at <  '2026-12-08 01:02:00+00'
  and not exists (
    select 1 from public.spark_transactions c
    where c.reason_code = 'correction'
      and c.ref_call_id in (
        'b85abc7e-4c28-4c35-a8e8-07d437c0b841',
        '8b4280b5-f72f-4f40-bf42-adca76d57941',
        '3542e588-1c50-4680-a0c6-32ac43a244a9',
        'e8249610-0087-40df-b99c-fe4de2a12c63',
        '54e75e81-ad8d-4ee0-8a68-6e7a0426bde7',
        '8b750b0a-3d61-42a5-af83-6f6a38189520'
      )
  );

-- 3. Recompute the affected balances from the ledger (new-scheme rows only;
-- the old pre-0050 rows were never in the balances).
update public.spark_point_balances b
set total = (
  select coalesce(sum(amount), 0)
  from public.spark_transactions t
  where t.user_id = b.user_id
    and t.reason_code in ('profile_complete','request_accepted','daily_conversation','voice_call','video_call','correction')
),
updated_at = now()
where b.user_id in (
  select distinct user_id from public.spark_transactions
  where reason_code = 'correction'
);

-- 4. Harden the call award: only pay when the call actually connected.
create or replace function public.trg_award_call()
returns trigger as $$
begin
  if old.status is distinct from 'ended' and new.status = 'ended' then
    -- The call must have actually connected: at least one 'answer' or
    -- 'ice-candidate' signal. A call stuck on "Connecting" has only
    -- 'ready' rows (or none) and must never earn points. Also refuse
    -- absurd durations: a stuck row closed late is not a marathon call.
    if exists (
      select 1 from public.call_signals
      where call_id = new.id
        and event in ('answer', 'ice-candidate')
    )
    and new.answered_at is not null
    and new.ended_at is not null
    and new.ended_at - new.answered_at <= interval '24 hours' then
      perform public.award_sparks(new.caller_id,
        case when new.call_type = 'voice' then 'voice_call' else 'video_call' end,
        null, new.id, null, null);
      perform public.award_sparks(new.callee_id,
        case when new.call_type = 'voice' then 'voice_call' else 'video_call' end,
        null, new.id, null, null);
    end if;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;
