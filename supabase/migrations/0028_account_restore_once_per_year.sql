-- ============================================================================
-- Sparks — Migration 0028: one account restore per year (T13)
-- ─────────────────────────────────────────────────────────────────────────
-- Owner decisions, 2026-12-06:
--   1. ASK BEFORE RESTORING. The owner tested the delete flow live and
--      found the flaw: after deleting, signing in again brought the
--      account straight back with no warning — a curious or accidental
--      login cancelled the deletion. From now on, signing in to a
--      closed account must ASK first ("Come back" / "Keep it deleted")
--      and only restores on an explicit "Come back". (App code — the
--      login page — implements the ask; this migration only supports
--      the second rule.)
--   2. ONE RESTORE PER YEAR. An account can be restored (come back
--      after deleting) only once a year. If a user deletes, restores,
--      then deletes again and tries to come back within a year of
--      that restore, the restore is refused — the account stays
--      closed and is permanently erased after its 90 days.
--
-- What this migration adds:
--   1. `profiles.last_account_restored_at` — NULL means the account
--      has never been restored; set to the time of the last successful
--      restore. One column is the whole state: the app reads it to
--      decide whether "Come back" is offered, and the RPC below
--      enforces the rule in the database.
--   2. `cancel_account_deletion()` is REDEFINED (0027 version returned
--      boolean). It now returns text so the UI can explain the refusal:
--        'restored'               — the deletion was cancelled, the
--                                   account is active again, and
--                                   last_account_restored_at is now().
--        'nothing_to_cancel'      — no deletion was requested (the
--                                   account is already active).
--        'expired'                — the 90 days ran out; the account is
--                                   due for permanent deletion and
--                                   cannot be brought back.
--        'restore_used_this_year' — a restore happened within the last
--                                   365 days. The deletion request is
--                                   LEFT IN PLACE — the account stays
--                                   closed for the cron job to erase.
--      The 365-day rule is enforced here, in the database, not just
--      in the UI: no client can restore twice in a year by calling
--      the RPC directly. The window is a rolling 365 days from the
--      last restore, not a calendar year.
--
-- DEPLOY ORDER — run THIS migration before the app code that reads
-- `last_account_restored_at` and calls the redefined RPC. The old app
-- code read the 0027 boolean return (`data === true`), which would
-- misread the new text return — deploy the migration and the app code
-- together, never one without the other.
--
-- LOCAL ONLY — like 0006–0027, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner in the
-- order above.
-- ============================================================================

-- ─── 1. The last-restore timestamp ─────────────────────────────────────────
alter table public.profiles
  add column if not exists last_account_restored_at timestamptz;

-- ─── 2. Cancel deletion (restore) — one restore per year ───────────────────
-- Pinned to auth.uid(). Redefines the 0027 version (boolean) with a
-- text result so the caller can tell WHY a restore was refused.
-- DROP FIRST: PostgreSQL forbids changing a function's return type
-- with CREATE OR REPLACE (0027 returned boolean, this returns text),
-- so the old function must be dropped before it is recreated. The
-- GRANT below re-applies the execute permission.
drop function if exists public.cancel_account_deletion();
create or replace function public.cancel_account_deletion()
returns text as $$
declare
  v_uid uuid := auth.uid();
  v_requested timestamptz;
  v_last_restored timestamptz;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select deletion_requested_at, last_account_restored_at
    into v_requested, v_last_restored
  from public.profiles where id = v_uid;

  if v_requested is null then
    return 'nothing_to_cancel';
  end if;

  if v_requested <= now() - interval '90 days' then
    return 'expired';
  end if;

  -- One restore per year (owner decision 2026-12-06): if the account
  -- was already restored within the last 365 days, refuse — and leave
  -- the deletion request in place, so the account stays closed and is
  -- permanently erased after its 90 days.
  if v_last_restored is not null
     and v_last_restored > now() - interval '365 days' then
    return 'restore_used_this_year';
  end if;

  update public.profiles
  set deletion_requested_at = null,
      last_account_restored_at = now()
  where id = v_uid;

  return 'restored';
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.cancel_account_deletion() to authenticated;

-- No CREATE POLICY in this migration: the function is the access
-- control (auth.uid() + authenticated grant), so the DROP POLICY rule
-- does not apply here.
