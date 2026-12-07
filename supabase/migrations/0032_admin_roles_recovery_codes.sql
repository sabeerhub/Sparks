-- ============================================================================
-- Sparks — Migration 0032: Sparks Control Phase 1 — admin_roles + MFA
-- recovery codes (plan docs/admin-dashboard-plan-v2.md §3.1, §4.2, §12
-- Phase 1; renumbered — the plan says 0026–0027 but those numbers are
-- already used live by the delete rework, so Phase 1 starts at 0032)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. `admin_roles` — the source of truth for admin access. One row per
--      admin: user_id, role (owner / security_admin / moderator /
--      support), granted_by, granted_at, revoked_at (set instead of
--      deleting, so the history survives). RLS is ON with NO policies:
--      default-deny for every client. The ONLY reads go through the
--      SECURITY DEFINER helpers below. `profiles.is_admin` (0020)
--      stays for now as the bootstrap and is dropped in a later
--      migration — the dashboard and every RPC read admin_roles,
--      never is_admin.
--   2. `is_admin()` / `admin_role()` — SECURITY DEFINER helpers. The
--      middleware and every admin RPC call these; no RPC re-implements
--      the check.
--   3. `grant_admin_role()` / `revoke_admin_role()` — owner only.
--      v1: only the owner role is active (plan §4.3). Granting any
--      other role is refused until the owner explicitly enables that
--      role. The owner cannot revoke their own role (that would lock
--      out the only admin).
--   4. The owner row is seeded for the owner (sabeer), idempotent —
--      re-running this migration never re-grants a revoked row and
--      never fails if the profile row does not exist yet.
--   5. `admin_recovery_codes` + `admin_recovery_code_attempts` —
--      TOTP recovery codes (INV-1: Supabase Auth does NOT provide
--      recovery codes for app users, so they are built here). Only
--      SHA-256 hashes are stored, never the codes themselves; a code
--      is single-use; verification is rate-limited server-side (5
--      failed attempts in 15 minutes). RLS is ON with NO policies:
--      only the SECURITY DEFINER RPCs below touch these tables.
--   6. `store_admin_recovery_codes()` / `verify_admin_recovery_code()`
--      / `count_admin_recovery_codes()` — admin-only RPCs. Storing
--      requires a verified TOTP factor (a code set without MFA behind
--      it is worthless). Verification marks the code used in the same
--      statement that finds it, so a code cannot be spent twice.
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No admin pages, no middleware change, no UI. Those are app code
--     in this same phase, not SQL.
--   • No grant path for Premium Diamond anywhere — there is no badge
--     grant RPC in Phase 1 at all (badges land in 0033; granting is
--     Phase 3, and Premium Diamond must never be granted manually).
--   • The recovery code itself does NOT elevate a session to AAL2 —
--     Supabase Auth cannot do that for an app-built code. A valid
--     code authorises the server route /api/admin/use-recovery-code
--     to REMOVE the lost TOTP factor (GoTrue Admin API, service-role
--     key); the owner then signs in with password only and re-enrols
--     a new authenticator in Settings → Security. That is the
--     documented recovery path (INV-1).
--
-- DEPLOY ORDER: run this migration BEFORE deploying the Phase 1 app
-- code (the middleware calls is_admin(), the layout calls it too, and
-- the MFA service calls the recovery-code RPCs). The RPCs must exist
-- first. The owner row seed is idempotent, so a re-run is safe.
-- ============================================================================

create extension if not exists pgcrypto;

-- ─── 1. admin_roles ─────────────────────────────────────────────────────────
create table if not exists public.admin_roles (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  role text not null check (role in ('owner', 'security_admin', 'moderator', 'support')),
  granted_by uuid references public.profiles(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz null
);

comment on table public.admin_roles is
  'Sparks Control admin roles. The source of truth for admin access (plan §3.1). One row per admin; revoked_at is set instead of deleting the row, so the history survives. Only the owner role is active in v1 (§4.3).';

alter table public.admin_roles enable row level security;
-- No policies on purpose: default-deny. Every read goes through
-- is_admin() / admin_role() below (SECURITY DEFINER).

-- ─── 2. is_admin() / admin_role() helpers ───────────────────────────────────
create or replace function public.is_admin(p_user uuid default auth.uid())
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.admin_roles
    where user_id = p_user and revoked_at is null
  );
$$;

comment on function public.is_admin(uuid) is
  'True when the given user (default: the caller) holds an unrevoked admin_roles row. SECURITY DEFINER so the middleware and RPCs can check it despite admin_roles having no client policies.';

revoke all on function public.is_admin(uuid) from public;
grant execute on function public.is_admin(uuid) to authenticated;

create or replace function public.admin_role(p_user uuid default auth.uid())
returns text
language sql
security definer
set search_path = public, pg_temp
as $$
  select role from public.admin_roles
  where user_id = p_user and revoked_at is null
  limit 1;
$$;

comment on function public.admin_role(uuid) is
  'The admin role of the given user (default: the caller), or null. SECURITY DEFINER; see is_admin().';

revoke all on function public.admin_role(uuid) from public;
grant execute on function public.admin_role(uuid) to authenticated;

-- ─── 3. grant_admin_role() / revoke_admin_role() — owner only ───────────────
create or replace function public.grant_admin_role(p_user_id uuid, p_role text)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller_role text;
begin
  -- Only the owner may grant roles.
  v_caller_role := public.admin_role(auth.uid());
  if v_caller_role is distinct from 'owner' then
    return 'not_owner';
  end if;

  -- v1: only the owner role is active (plan §4.3). Any other role is
  -- refused until the owner explicitly enables that role.
  if p_role <> 'owner' then
    return 'role_not_active';
  end if;

  -- The target must be a real user.
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return 'no_such_user';
  end if;

  insert into public.admin_roles (user_id, role, granted_by)
  values (p_user_id, p_role, auth.uid())
  on conflict (user_id) do update
    set role = excluded.role,
        granted_by = excluded.granted_by,
        granted_at = now(),
        revoked_at = null;

  return 'granted';
end;
$$;

comment on function public.grant_admin_role(uuid, text) is
  'Grant (or re-grant) an admin role. Owner only; v1 refuses every role except owner. Returns granted | not_owner | role_not_active | no_such_user.';

revoke all on function public.grant_admin_role(uuid, text) from public;
grant execute on function public.grant_admin_role(uuid, text) to authenticated;

create or replace function public.revoke_admin_role(p_user_id uuid)
returns text
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller_role text;
begin
  -- Only the owner may revoke roles.
  v_caller_role := public.admin_role(auth.uid());
  if v_caller_role is distinct from 'owner' then
    return 'not_owner';
  end if;

  -- The owner cannot revoke their own role: with one owner that
  -- would lock every admin out of /control with no way back in-app.
  if p_user_id = auth.uid() then
    return 'cannot_revoke_self';
  end if;

  update public.admin_roles
  set revoked_at = now()
  where user_id = p_user_id and revoked_at is null;

  if not found then
    return 'not_an_admin';
  end if;

  return 'revoked';
end;
$$;

comment on function public.revoke_admin_role(uuid) is
  'Revoke an admin role (sets revoked_at, keeps the row as history). Owner only; the owner cannot revoke themself. Returns revoked | not_owner | cannot_revoke_self | not_an_admin.';

revoke all on function public.revoke_admin_role(uuid) from public;
grant execute on function public.revoke_admin_role(uuid) to authenticated;

-- ─── 4. Owner bootstrap row ─────────────────────────────────────────────────
-- The owner (sabeer) gets the owner role. Idempotent: a re-run never
-- re-grants a row that was deliberately revoked, and never fails when
-- the profile row does not exist yet (e.g. a fresh database).
insert into public.admin_roles (user_id, role, granted_by)
select '4b052a38-f56f-4cbd-b6c3-1e0542c928f5', 'owner', '4b052a38-f56f-4cbd-b6c3-1e0542c928f5'
where exists (select 1 from public.profiles where id = '4b052a38-f56f-4cbd-b6c3-1e0542c928f5')
on conflict (user_id) do nothing;

-- ─── 5. MFA recovery codes (INV-1) ──────────────────────────────────────────
-- Only SHA-256 hashes are stored, never the codes. A code is shown to
-- the owner exactly once (at enrolment / regeneration) and must be
-- kept offline; the database can never reveal it.
create table if not exists public.admin_recovery_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  code_hash text not null,
  created_at timestamptz not null default now(),
  used_at timestamptz null
);

-- One hash per admin: the same code can never be registered twice.
create unique index if not exists admin_recovery_codes_user_hash_uidx
  on public.admin_recovery_codes (user_id, code_hash);

alter table public.admin_recovery_codes enable row level security;
-- No policies on purpose: default-deny. Only the RPCs below touch it.

create table if not exists public.admin_recovery_code_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  attempted_at timestamptz not null default now()
);

alter table public.admin_recovery_code_attempts enable row level security;
-- No policies on purpose: default-deny. Only verify_admin_recovery_code()
-- writes and reads it. Old rows are pruned by that function on each call,
-- so no cron job is needed.

-- Canonical form for a code, shared by store and verify: uppercase,
-- letters and digits only (dashes and spaces are formatting, not data).
create or replace function public.normalize_recovery_code(p_code text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select upper(regexp_replace(coalesce(p_code, ''), '[^A-Za-z0-9]', '', 'g'));
$$;

-- Store a fresh set of recovery-code hashes. Admin only, and only an
-- admin with a verified TOTP factor may hold codes (a set without MFA
-- behind it is worthless). Regeneration replaces the unused set; used
-- codes stay as a record of what was spent.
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
  'Store SHA-256 hashes of a fresh recovery-code set (the caller sends hashes only — plaintext codes never reach the database). Admin only, requires a verified TOTP factor. Replaces the unused set. Returns false when the caller is not an admin or has no verified factor.';

revoke all on function public.store_admin_recovery_codes(text[]) from public;
grant execute on function public.store_admin_recovery_codes(text[]) to authenticated;

-- Verify one recovery code. Marks the code used in the same statement
-- that finds it, so a code cannot be spent twice even under a race.
-- Rate-limited server-side: 5 failed attempts in 15 minutes refuses
-- further tries (the window is pruned on every call).
create or replace function public.verify_admin_recovery_code(p_code text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_hash text;
  v_code_id uuid;
  v_recent_failures integer;
begin
  if v_user is null then
    return false;
  end if;
  if not public.is_admin(v_user) then
    return false;
  end if;

  -- Prune attempts older than the window, then count what is left.
  delete from public.admin_recovery_code_attempts
  where attempted_at < now() - interval '15 minutes';

  select count(*) into v_recent_failures
  from public.admin_recovery_code_attempts
  where user_id = v_user;

  if v_recent_failures >= 5 then
    return false;
  end if;

  v_hash := encode(
    digest(public.normalize_recovery_code(p_code), 'sha256'),
    'hex'
  );

  select id into v_code_id
  from public.admin_recovery_codes
  where user_id = v_user
    and code_hash = v_hash
    and used_at is null
  limit 1;

  if v_code_id is null then
    insert into public.admin_recovery_code_attempts (user_id) values (v_user);
    return false;
  end if;

  update public.admin_recovery_codes
  set used_at = now()
  where id = v_code_id;

  return true;
end;
$$;

comment on function public.verify_admin_recovery_code(text) is
  'Verify one recovery code for the caller (admin only). The code is hashed server-side and compared to stored hashes; a match marks it used at once (single-use). Rate-limited: 5 failed attempts in 15 minutes. Returns true only on a fresh, unused match.';

revoke all on function public.verify_admin_recovery_code(text) from public;
grant execute on function public.verify_admin_recovery_code(text) to authenticated;

-- How many unused recovery codes the caller still has (drives the
-- "Generate new codes" hint in Settings → Security).
create or replace function public.count_admin_recovery_codes()
returns integer
language sql
security definer
set search_path = public, pg_temp
as $$
  select count(*)::integer
  from public.admin_recovery_codes
  where user_id = auth.uid() and used_at is null;
$$;

comment on function public.count_admin_recovery_codes() is
  'Count of the caller''s unused recovery codes. Admin only in practice (non-admins hold no rows, so the count is 0).';

revoke all on function public.count_admin_recovery_codes() from public;
grant execute on function public.count_admin_recovery_codes() to authenticated;
