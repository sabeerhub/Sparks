-- ============================================================================
-- Sparks — Migration 0037: recovery codes need a second factor (H4,
-- security review 2026-12-07)
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLE (review H4): MFA exists so a stolen password alone is not
-- enough. But store_admin_recovery_codes() (0032) only checked "is
-- admin + has a verified TOTP factor" — never the session's AAL. With
-- a password-only (AAL1) session, an attacker who phished the owner's
-- password could open Settings → Security, generate a fresh set of
-- recovery codes, spend one to delete all TOTP factors, then enrol
-- their own authenticator — and walk into the admin panel. The whole
-- chain needed no second factor at any step.
--
-- THE FIX: store_admin_recovery_codes() now refuses unless the
-- session is AAL2 — (auth.jwt() ->> 'aal') = 'aal2'. The check uses
-- `is distinct from`, so a missing aal claim (NULL) also refuses:
-- fail closed. The client proves AAL2 by verifying a fresh TOTP code
-- before it calls this RPC (components/settings/AdminMfaCard.tsx now
-- gates "Generate new codes" behind a fresh code entry, which
-- elevates the session to AAL2 — and the enrolment flow already
-- verifies a code first, so it stays AAL2 too).
--
-- DELIBERATELY UNTOUCHED: the SPENDING path stays AAL1 by design.
-- verify_admin_recovery_code() and the /api/admin/use-recovery-code
-- route are the recovery path for a lost authenticator — their whole
-- purpose is to work when no second factor is available. Gating them
-- would lock the owner out of their own account.
--
-- NO LOG ROW: the function returns false without logging, as it
-- already did for the non-admin / no-factor cases. The security_events
-- allow-list (0019) has no MFA event type, and adding one would mean
-- altering the CHECK constraint — out of scope for this fix.
--
-- DROP FIRST: the return type stays boolean, but the repo pattern
-- (0025, 0028, 0034) drops before recreating so a re-run never trips
-- on a signature change. The REVOKE + GRANT below re-apply the
-- execute permission exactly as 0032 did.
--
-- DEPLOY ORDER: run this migration BEFORE deploying the app code
-- that gates regeneration behind a fresh code. Old app code calling
-- this RPC from an AAL1 session would now get `false` (the card
-- shows "Could not save the recovery codes") — deploy together.
--
-- LOCAL ONLY — like 0006–0036, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

drop function if exists public.store_admin_recovery_codes(text[]);

create or replace function public.store_admin_recovery_codes(p_hashes text[])
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_h text;
begin
  if v_user is null then
    return false;
  end if;
  -- H4 (2026-12-07): minting recovery codes needs a second factor.
  -- A password-only (AAL1) session must never create codes an
  -- attacker could spend to strip the owner's authenticator. The
  -- client verifies a fresh TOTP code first, which elevates this
  -- session to AAL2. `is distinct from` also refuses a missing aal
  -- claim (NULL) — fail closed.
  if (auth.jwt() ->> 'aal') is distinct from 'aal2' then
    return false;
  end if;
  if not public.is_admin(v_user) then
    return false;
  end if;
  if not exists (
    select 1 from auth.mfa_factors
    where user_id = v_user
      and factor_type = 'totp'
      and status = 'verified'
  ) then
    return false;
  end if;

  delete from public.admin_recovery_codes
  where user_id = v_user and used_at is null;

  foreach v_h in array p_hashes loop
    insert into public.admin_recovery_codes (user_id, code_hash)
    values (v_user, v_h)
    on conflict (user_id, code_hash) do nothing;
  end loop;

  return true;
end;
$$;

comment on function public.store_admin_recovery_codes(text[]) is
  'Store SHA-256 hashes of a fresh recovery-code set (the caller sends hashes only — plaintext codes never reach the database). Admin only, requires a verified TOTP factor AND an AAL2 session (H4, 2026-12-07): a password-only session must never mint codes. Replaces the unused set. Returns false when the caller is not an admin, has no verified factor, or is not AAL2.';

revoke all on function public.store_admin_recovery_codes(text[]) from public;
grant execute on function public.store_admin_recovery_codes(text[]) to authenticated;
