-- ============================================================================
-- Sparks — Migration 0036: guard the deletion flags (H3, security
-- review 2026-12-07)
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLE (review H3): the one-restore-a-year rule (0028) lives only
-- inside the cancel_account_deletion() RPC. But the two columns it
-- reads — profiles.deletion_requested_at and
-- profiles.last_account_restored_at — could be changed directly by
-- the user: the profiles update policy (0002, profiles_update_self)
-- lets any user update any column of their own row, and Postgres RLS
-- policies cannot restrict UPDATE by column. A user could delete
-- their account, then clear deletion_requested_at themselves (instant
-- restore, no restore consumed, repeatable forever), or set
-- last_account_restored_at = NULL to reset the yearly counter. That
-- defeats the owner's explicit once-a-year decision (2026-12-06), a
-- rule meant to stop bad actors deleting/restoring to dodge the
-- consequences of their actions.
--
-- THE FIX: a BEFORE INSERT OR UPDATE guard trigger on profiles, in
-- the exact pattern of 0020 (is_admin) and 0033 (is_verified /
-- is_premium / verified_at). Client-role writes to these two columns
-- are forced back on INSERT (signup must never fail) and RAISE on
-- UPDATE. Only postgres / service_role may change them — and the two
-- RPCs that legitimately write them (request_account_deletion, 0027,
-- and cancel_account_deletion, 0028) are SECURITY DEFINER, so they
-- run as the function owner (postgres) and pass the trigger, exactly
-- as the 0033 comment records for admin RPCs. permanently_delete_account
-- DELETEs the row rather than updating these columns, so it is
-- unaffected (this trigger fires on INSERT/UPDATE only).
--
-- No app code change is needed: the app already restores only through
-- cancel_account_deletion() (services/account-service.ts) and deletes
-- only through request_account_deletion().
--
-- DEPLOY ORDER: run this migration, then deploy the app code (no app
-- code change is needed for this migration — deploy together as
-- usual).
--
-- LOCAL ONLY — like 0006–0035, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── Guard trigger — clients cannot touch the deletion flags ────────────────
-- Why a trigger, not a policy: Postgres RLS policies cannot restrict
-- UPDATE by column, and profiles_update_self (0002) lets any user
-- update any column of their own row. Role check: client calls run as
-- the `authenticated` (or `anon`) role; SQL in the Supabase dashboard
-- runs as `postgres`, and server-side calls with the service-role key
-- run as `service_role`. Only the last two may change these columns.
-- The two deletion RPCs (0027, 0028) are SECURITY DEFINER, so they run
-- as postgres and are unaffected.
create or replace function public.prevent_deletion_flag_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if (new.deletion_requested_at is not null or new.last_account_restored_at is not null)
      and current_user not in ('postgres', 'service_role') then
      new.deletion_requested_at := null;
      new.last_account_restored_at := null;
    end if;
    return new;
  end if;

  if (new.deletion_requested_at is distinct from old.deletion_requested_at
      or new.last_account_restored_at is distinct from old.last_account_restored_at)
    and current_user not in ('postgres', 'service_role') then
    raise exception 'deletion_requested_at and last_account_restored_at can only be changed by the account deletion RPCs';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_deletion_guard on public.profiles;
create trigger trg_profiles_deletion_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_deletion_flag_change();
