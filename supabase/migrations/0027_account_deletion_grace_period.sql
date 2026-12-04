-- ============================================================================
-- Sparks — Migration 0027: account deletion grace period (T13)
-- ─────────────────────────────────────────────────────────────────────────
-- Owner decision, 2026-12-04: a bad actor could do bad things, delete
-- their account, and wipe the proof — and if police or a company comes
-- later asking for that person's data, there would be nothing to
-- retrieve. So deletion is now a 90-DAY GRACE PERIOD:
--   * When a user asks to delete, the account CLOSES immediately
--     (deactivated — cannot use the app, profile hidden) but is only
--     PERMANENTLY ERASED after 90 days.
--   * The user can cancel within 90 days by signing in again.
--   * Proof of bad actions (reported evidence) is kept separately in a
--     safety file even after deletion, and data is only handed over on
--     a real legal request.
--
-- What this migration adds:
--   1. `profiles.deletion_requested_at` — NULL means the account is
--      active; set means closed, pending permanent deletion at
--      requested_at + 90 days. One column is the whole state: the
--      middleware and the app read it to block closed accounts, and
--      the cron job reads it to find accounts whose 90 days are up.
--   2. `request_account_deletion()` — the user-facing request. Pinned
--      to auth.uid(), sets the flag to now(). Idempotent: asking again
--      returns the existing timestamp. Returns the permanent-deletion
--      date (requested_at + 90 days) so the UI can show it.
--   3. `cancel_account_deletion()` — the restore. Pinned to
--      auth.uid(), clears the flag ONLY while the 90 days have not
--      run out. Returns true if the request was cancelled, false if
--      there was nothing to cancel or the window already expired
--      (then the account is due for permanent deletion and cannot be
--      brought back).
--   4. `permanently_delete_account(p_user_id)` — the shared
--      permanent-deletion primitive. SECURITY DEFINER. Who may be
--      deleted: the server (service_role — the delete-account Edge
--      Function, called by the cron job) deletes the id it is given;
--      a signed-in user may delete only themselves (p_user_id must
--      equal auth.uid()). Anyone else is refused. It enforces BOTH
--      safety rules, so neither path can bypass them:
--        a. Grace-period enforcement: the target must have requested
--           deletion at least 90 days ago. A direct call before the
--           90 days are up raises 'not due yet' — the grace period
--           is enforced in the database, not just in the UI.
--        b. Evidence guard: if the `reports` table exists (Sparks
--           Control plan §3.5 — NOT built yet) and has open or
--           investigating reports targeting this user, the deletion
--           is refused and the account stays closed-pending for the
--           owner to review. Guarded by to_regclass(), so this
--           migration works before the reports table exists. If the
--           table is ever built with different columns, the guard
--           errors and deletion is blocked (fail-closed, loud) until
--           the guard is updated — evidence is never silently wiped.
--      Then the explicit deletes (contact_nicknames /
--      spark_transactions, guarded by to_regclass as in 0014) and
--      `delete from auth.users` with the same FK cascades audited in
--      0014. Storage files are NOT touched here — the delete-account
--      Edge Function deletes them through the Storage API first
--      (0026), fail-closed.
--   5. `delete_own_account()` is kept as a thin wrapper around (4)
--      with the caller's own id, so the old name keeps working —
--      grace-enforced like every other path. (0026 defined the
--      zero-argument version; this redefinition keeps that signature
--      and delegates to the shared primitive.)
--
-- What this migration does NOT do (deliberate, recorded):
--   * It does not delete anything. Permanent deletion runs only from
--     the cron job (app/api/cron/delete-expired-accounts), which
--     calls the delete-account Edge Function for accounts whose 90
--     days are up.
--   * It does not build the reports system. Evidence preservation
--     depends on it (Sparks Control, not built yet): until then the
--     guard above finds no table and proceeds. The requirement — open
--     reports block permanent deletion, reported evidence is kept
--     separately, data is handed over only on a real legal request —
--     is recorded in docs/SECURITY_MODEL.md (T13).
--   * It does not hide the profile by itself: the middleware
--     (auth-middleware.ts) signs closed accounts out of the app, and
--     search + the public profile page filter them out (code, not SQL).
--
-- DEPLOY ORDER — with 0026 and the Edge Function, before the app code:
--   1. Run migration 0026 (RPC without the storage delete).
--   2. Run THIS migration (0027).
--   3. Deploy the `delete-account` Edge Function (cron-only mode).
--   4. Deploy the app code (request/cancel RPCs, restore on sign-in,
--      middleware block, hidden profiles, cron route).
-- The app code must not go live before steps 1–2: it reads the
-- `deletion_requested_at` column and calls the new RPCs.
--
-- LOCAL ONLY — like 0006–0026, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner in the
-- order above.
-- ============================================================================

-- ─── 1. The pending-deletion flag ──────────────────────────────────────────
alter table public.profiles
  add column if not exists deletion_requested_at timestamptz;

-- ─── 2. Request deletion (close now, erase after 90 days) ─────────────────
-- Pinned to auth.uid(); no parameters to tamper with. Idempotent: a
-- second request returns the existing date instead of restarting the
-- 90 days. Returns the permanent-deletion date.
create or replace function public.request_account_deletion()
returns timestamptz as $$
declare
  v_uid uuid := auth.uid();
  v_requested timestamptz;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select deletion_requested_at into v_requested
  from public.profiles where id = v_uid;

  if v_requested is not null then
    return v_requested + interval '90 days';
  end if;

  update public.profiles
  set deletion_requested_at = now()
  where id = v_uid;

  return now() + interval '90 days';
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.request_account_deletion() to authenticated;

-- ─── 3. Cancel deletion (restore, only inside the 90 days) ────────────────
-- Pinned to auth.uid(). Clears the flag only while the 90 days have
-- not run out. Returns true when the account was restored, false when
-- there was nothing to cancel or the window already expired — an
-- expired request cannot be undone, the account is due for permanent
-- deletion.
create or replace function public.cancel_account_deletion()
returns boolean as $$
declare
  v_uid uuid := auth.uid();
  v_requested timestamptz;
begin
  if v_uid is null then
    raise exception 'Not authenticated';
  end if;

  select deletion_requested_at into v_requested
  from public.profiles where id = v_uid;

  if v_requested is null then
    return false;
  end if;

  if v_requested <= now() - interval '90 days' then
    return false;
  end if;

  update public.profiles
  set deletion_requested_at = null
  where id = v_uid;

  return true;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.cancel_account_deletion() to authenticated;

-- ─── 4. Permanent deletion (the shared primitive) ──────────────────────────
-- Who may be deleted: the server (service_role — the delete-account
-- Edge Function, called by the cron job) deletes the id it is given;
-- a signed-in user may delete only themselves. The grace period and
-- the evidence guard below apply to BOTH paths, so no caller can
-- bypass them.
create or replace function public.permanently_delete_account(p_user_id uuid)
returns void as $$
declare
  v_uid uuid;
  v_requested timestamptz;
begin
  if auth.role() = 'service_role' and p_user_id is not null then
    v_uid := p_user_id;
  elsif auth.uid() is not null and p_user_id = auth.uid() then
    v_uid := auth.uid();
  else
    raise exception 'Not authenticated';
  end if;

  -- Grace-period enforcement: permanent deletion only runs once the
  -- account was closed at least 90 days ago. A direct call before
  -- then raises here — the grace period lives in the database, not
  -- just in the UI.
  select deletion_requested_at into v_requested
  from public.profiles where id = v_uid;

  if v_requested is null or v_requested > now() - interval '90 days' then
    raise exception 'Account deletion is not due yet';
  end if;

  -- Evidence guard: never permanently delete an account with open
  -- safety reports (Sparks Control plan §3.5, table `reports` — NOT
  -- built yet). Guarded by to_regclass(), so this works before the
  -- table exists. If the table exists, open or investigating reports
  -- targeting this user refuse the deletion; the account stays
  -- closed-pending for the owner to review first.
  if to_regclass('public.reports') is not null then
    if exists (
      select 1 from public.reports
      where target_user_id = v_uid
        and status in ('open', 'investigating')
    ) then
      raise exception 'Account has open safety reports and cannot be deleted yet';
    end if;
  end if;

  -- Tables with no migration (guarded — they may not exist on a fresh
  -- database built from these migrations alone).
  if to_regclass('public.contact_nicknames') is not null then
    delete from public.contact_nicknames
    where owner_id = v_uid or contact_id = v_uid;
  end if;

  if to_regclass('public.spark_transactions') is not null then
    delete from public.spark_transactions
    where user_id = v_uid;
  end if;

  -- Everything else cascades from here: auth.users -> profiles ->
  -- chats, chat_members, blocked_users, messages (+ receipts,
  -- reactions, typing), user_sessions, message_rate_log,
  -- spark_requests, calls, notifications, call_rate_log,
  -- profile_private (cascade audit in 0014). Storage files are
  -- deleted by the Edge Function through the Storage API before
  -- this runs — never from SQL (0026).
  delete from auth.users where id = v_uid;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.permanently_delete_account(uuid) to authenticated;

-- ─── 5. delete_own_account: thin wrapper, kept for compatibility ──────────
-- Same zero-argument call as 0014/0026, now delegating to the shared
-- primitive with the caller's own id — so the old name keeps working
-- and is grace-enforced like every other path.
create or replace function public.delete_own_account()
returns void as $$
begin
  perform public.permanently_delete_account(auth.uid());
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.delete_own_account() to authenticated;

-- No CREATE POLICY in this migration: the functions are the access
-- control (auth.uid() / service_role + authenticated grant), so the
-- DROP POLICY rule does not apply here.
