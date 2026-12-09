-- ============================================================================
-- Sparks — Migration 0063: F6 / F15 / F16 / F18 / F19 / N8
-- (Cloudflare security-audit run, 2026-12-09; NOTES.md §§4–5)
-- ─────────────────────────────────────────────────────────────────────────
-- F6  — any logged-in user could read EVERY column of anyone's profile
--       (profiles_select_authenticated was using (true) on the whole
--       row: is_admin, deletion_requested_at, last_account_restored_at,
--       all notification/privacy preferences). Fixed with a restricted
--       view + an owner-only SELECT policy on the table (see §1).
-- F15 — the recovery-code route and verify_admin_recovery_code() had no
--       input length cap. Fixed with a 64-character cap in both (§2).
-- F16 — verify_admin_recovery_code() did SELECT then UPDATE with no row
--       lock, so two concurrent calls could spend one code twice. Fixed
--       with one atomic UPDATE … WHERE used_at IS NULL RETURNING (§2).
-- F17 — call points farmable with a fabricated 'answer' signal. NO SQL
--       CHANGE HERE: real media proof is not feasible — calls are
--       peer-to-peer WebRTC, there is no media server that could
--       witness bytes flowing, and any client-reported proof is
--       forgeable by the same client that fakes the signal. Recorded
--       as a known accepted limit in docs/SECURITY_MODEL.md §6 instead.
--       The 20-awards-per-user-per-day cap in award_sparks() (0050)
--       stays the bound on the damage.
-- F18 — verification-evidence and report-evidence buckets accepted
--       direct client uploads of any type/size (path-only check). The
--       client INSERT/UPDATE policies are dropped (§3); verification
--       evidence now uploads only through POST /api/evidence/upload
--       (server route, magic-byte sniffing, same pattern as
--       /api/upload). Report evidence has NO file-upload path in the
--       app at all (submit_report copies message text only), so
--       dropping its INSERT policy closes the hole with no code change.
-- F19 — is_admin() / admin_role() took any p_user and answered about
--       them, so any user could probe who the admins are. Both now
--       answer only about the caller (§4). The p_user parameter stays
--       so every existing call site keeps working — a value other than
--       the caller's own id now simply answers "no" / null.
-- N8  — the age-13 rule could be bypassed by omitting DOB entirely:
--       the 0017 trigger only fires when a profile_private row IS
--       inserted, and signup wrote the profiles row first and the
--       private row second, in two separate requests — so a direct
--       auth.signUp + profiles insert with no private row made an
--       account with no DOB at all. Fixed with one RPC that writes
--       both rows in a single transaction and refuses without a DOB,
--       and by dropping the direct client INSERT policy on profiles
--       (§5). Pre-0008 / OAuth accounts that already exist with no
--       DOB row are untouched — this closes creation, it does not
--       rewrite history.
-- N6  — NOT changed here. Verified safe in code (see the report):
--       safeNextPath rejects //, :// and backslash, and new URL keeps
--       an encoded slash (%2F) encoded, so next=/%2f%2fevil.com stays
--       a path on the Sparks origin. No live check was possible here.
--
-- DEPLOY ORDER: run this migration FIRST, then deploy the app code.
-- The new signUp() calls create_own_profile(); old code inserts into
-- profiles directly, which this migration refuses — so between the
-- migration and the deploy, signups fail visibly (the fresh auth user
-- is cleaned up by cleanup_failed_signup, as today) and no half-made
-- account is left behind. Same convention as 0012. Do NOT deploy the
-- code first: it would call an RPC that does not exist yet.
--
-- LOCAL ONLY — like 0006–0062, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── §1. F6 — public profile view + owner-only table SELECT ────────────────
-- The old policy let any authenticated user select ANY column of ANY
-- row. Postgres RLS is row-level, not column-level, and a column GRANT
-- is not row-aware either (0012's own reasoning for DOB) — so the
-- boundary is a view, exactly as 0012 did for date_of_birth with the
-- profile_private table:
--
--   * public.profiles_public — the ONLY columns another user may see
--     (the same list as PUBLIC_PROFILE_COLUMNS in types/index.ts),
--     and only for accounts that are NOT closed. A closed account
--     (deletion_requested_at set, T13 grace period) simply has no row
--     in the view, so search and the profile page keep hiding it —
--     exactly as today — without the view ever revealing the
--     deletion timestamp, or even whether the account is closed
--     rather than never existing.
--   * The view runs with the privileges of its owner (the migration
--     runner — postgres in the SQL Editor), NOT the caller: that is
--     what lets it read other users' rows despite the owner-only
--     policy below. It is safe to do that ONLY because the view
--     selects public columns and nothing else — never add a sensitive
--     column to this view. (security_invoker is left at its default,
--     false, on purpose: with security_invoker = true the view would
--     be subject to the caller's owner-only policy and return
--     nothing for other users.)
--   * profiles_select_authenticated becomes owner-only: the owner's
--     own row is still fully readable (their settings pages do
--     select("*") on their own row, and that keeps working), but no
--     other row is readable through the table at all. A tampered
--     client doing select("*") on profiles now gets only its own row.
--
-- KNOWN CONSEQUENCE, recorded not hidden: Realtime postgres_changes
-- on profiles is also governed by this policy, so useProfilePresence
-- (hooks/useRealtime.ts — the chat header's live online dot / last
-- seen) stops receiving other users' profile updates. The first load
-- still shows the value from the view; live updates freeze until
-- presence is reworked (F7's fix gates presence to accepted
-- contacts — that work now has to carry the live updates too).
-- Own-row presence writes (usePresence marking itself online) are
-- unaffected: the UPDATE policy is unchanged.
create or replace view public.profiles_public as
select
  id,
  username,
  full_name,
  avatar_url,
  bio,
  website,
  location,
  is_verified,
  is_business_verified,
  is_premium,
  is_online,
  last_seen_at,
  created_at
from public.profiles
where deletion_requested_at is null;

comment on view public.profiles_public is
  'F6 (0063): the public face of profiles. Only the columns in PUBLIC_PROFILE_COLUMNS (types/index.ts), and only for accounts that are not closed. Any authenticated user may read it; nobody may read another user''s row through the profiles table itself any more (profiles_select_authenticated is owner-only). NEVER add a sensitive column here (is_admin, deletion_requested_at, last_account_restored_at, notification/privacy preferences, account_status) — the view runs as its owner and bypasses the table RLS by design.';

revoke all on public.profiles_public from public;
grant select on public.profiles_public to authenticated;

drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (id = auth.uid());

-- ─── §2. F15 + F16 — recovery codes: length cap + atomic spend ─────────────
-- F15: a real recovery code is 16 characters (19 with the dashes the
-- UI shows). 64 leaves room for dashes, spaces and paste artefacts
-- and refuses anything longer BEFORE it is hashed. An overlong input
-- can never be a real code, so it is refused without burning one of
-- the 5 rate-limit attempts.
-- F16: the old code did SELECT id … WHERE used_at IS NULL and then a
-- separate UPDATE … WHERE id = …, with no row lock — two concurrent
-- calls could both select the same unused row before either marked
-- it used, and both returned true. The comment in 0032 claimed the
-- code was "marked used in the same statement that finds it"; that
-- was wrong. This UPDATE … WHERE used_at IS NULL … RETURNING id
-- finds AND marks the row in ONE statement — Postgres takes the row
-- lock, the second caller re-checks the WHERE after the first
-- commits, finds used_at set, and gets no row. A code can now only
-- ever be spent once. Everything else (admin check, 5-in-15-minutes
-- rate limit) is unchanged from 0032.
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

  -- F15 (0063): length cap before hashing.
  if p_code is null or char_length(p_code) > 64 then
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

  -- F16 (0063): atomic spend — find and mark used in one statement.
  update public.admin_recovery_codes
  set used_at = now()
  where user_id = v_user
    and code_hash = v_hash
    and used_at is null
  returning id into v_code_id;

  if v_code_id is null then
    insert into public.admin_recovery_code_attempts (user_id) values (v_user);
    return false;
  end if;

  return true;
end;
$$;

comment on function public.verify_admin_recovery_code(text) is
  'Verify one recovery code for the caller (admin only). The code is hashed server-side and compared to stored hashes. F15 (0063): inputs over 64 characters are refused before hashing. F16 (0063): the spend is one atomic UPDATE … WHERE used_at IS NULL RETURNING id, so a code can only ever be spent once, even under a race. Rate-limited: 5 failed attempts in 15 minutes. Returns true only on a fresh, unused match.';

revoke all on function public.verify_admin_recovery_code(text) from public;
grant execute on function public.verify_admin_recovery_code(text) to authenticated;

-- ─── §3. F18 — evidence buckets: no more direct client uploads ─────────────
-- The INSERT/UPDATE policies below let any authenticated user store
-- ANY file (any type, any size) in either bucket as long as the first
-- folder was their own id — an .html or script-carrying .svg filed as
-- "verification evidence", which the admin then opens from a signed
-- URL. The policies are dropped; the ONLY writer to
-- verification-evidence is now the service-role route POST
-- /api/evidence/upload (magic-byte sniffing: images + PDF only,
-- 10 MB cap, own open request only). Report evidence has no
-- file-upload path in the app at all — submit_report() copies
-- message text — so dropping its INSERT policy closes the hole with
-- no code change. The admin-only SELECT/DELETE policies stay:
-- evidence is still read (5-minute signed URL) and deleted (30 days
-- after the decision) through the admin path.
drop policy if exists "verification_evidence_insert_own_path" on storage.objects;
drop policy if exists "verification_evidence_update_own_path" on storage.objects;
drop policy if exists "report_evidence_insert_own_path" on storage.objects;

-- ─── §4. F19 — is_admin() / admin_role() answer only about the caller ──────
-- Both took p_user (default auth.uid()) and answered about whoever
-- was passed — any signed-in user could call rpc("is_admin",
-- {p_user: <any uuid>}) and learn who the admins are. The parameter
-- stays (every call site passes the caller's own id, and every
-- internal caller — log_admin_action, grant/revoke_admin_role, the
-- admin RPCs — passes auth.uid()), but a value other than the
-- caller's own id now answers "no" / null. The functions are
-- deliberately NOT gated on AAL2 (0058's decision stands: the MFA
-- challenge page and enrolment live at AAL1) — this closes only the
-- oracle, not the AAL1 use.
create or replace function public.is_admin(p_user uuid default auth.uid())
returns boolean
language sql
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.admin_roles
    where user_id = auth.uid()
      and revoked_at is null
      and (p_user is null or p_user = auth.uid())
  );
$$;

comment on function public.is_admin(uuid) is
  'F19 (0063): true when the CALLER holds an unrevoked admin_roles row. The p_user parameter is kept for the existing call sites but no longer answers about anyone else: pass another user''s id and the answer is false. SECURITY DEFINER so the middleware and RPCs can check it despite admin_roles having no client policies.';

revoke all on function public.is_admin(uuid) from public;
grant execute on function public.is_admin(uuid) to authenticated;

create or replace function public.admin_role(p_user uuid default auth.uid())
returns text
language sql
security definer
set search_path = public, pg_temp
as $$
  select role from public.admin_roles
  where user_id = auth.uid()
    and revoked_at is null
    and (p_user is null or p_user = auth.uid())
  limit 1;
$$;

comment on function public.admin_role(uuid) is
  'F19 (0063): the CALLER''s admin role, or null. The p_user parameter is kept for the existing call sites but no longer answers about anyone else: pass another user''s id and the answer is null. SECURITY DEFINER; see is_admin().';

revoke all on function public.admin_role(uuid) from public;
grant execute on function public.admin_role(uuid) to authenticated;

-- ─── §5. N8 — a profiles row cannot exist without a date of birth ──────────
-- The 0017 trigger only fires when a profile_private row IS inserted,
-- and signup wrote the profiles row first and the private row second
-- in two separate requests — so a direct auth.signUp + profiles
-- insert with no private row made an account with no DOB at all.
-- This RPC writes both rows in ONE transaction and refuses when the
-- birth date is missing, and the direct client INSERT policy on
-- profiles is dropped below, so this RPC is now the only way a
-- profiles row comes into being. The 0017 trigger stays as the
-- backstop for direct profile_private writes.
create or replace function public.create_own_profile(
  p_username text,
  p_full_name text,
  p_public_key text,
  p_date_of_birth date
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'not_authenticated';
  end if;
  if p_public_key is null or p_public_key = '' then
    raise exception 'public_key_required';
  end if;
  -- N8 (0063): no DOB, no account. The birth date must be present —
  -- a missing profile_private row can no longer happen, because the
  -- row is written here, in the same transaction as the profile.
  if p_date_of_birth is null then
    raise exception 'A date of birth is required to create an account';
  end if;
  -- Same rule as the 0017 trigger: the 13th birthday must have
  -- passed. A future date fails this test too.
  if p_date_of_birth > current_date - interval '13 years' then
    raise exception 'You must be at least 13 to use Sparks';
  end if;

  insert into public.profiles (id, username, full_name, bio, avatar_url, public_key)
  values (v_user, lower(trim(p_username)), trim(p_full_name), null, null, p_public_key);

  insert into public.profile_private (user_id, date_of_birth)
  values (v_user, p_date_of_birth);

  return v_user;
end;
$$;

comment on function public.create_own_profile(text, text, text, date) is
  'N8 (0063): create the caller''s profiles row AND their profile_private (date of birth) row in one transaction. Refuses when the birth date is missing or under 13, so an account can no longer exist with no DOB at all. The direct client INSERT policy on profiles is dropped — this RPC is the only way a profiles row is created. Pre-0008 / OAuth accounts that already exist with no DOB row are untouched.';

revoke all on function public.create_own_profile(text, text, text, date) from public;
grant execute on function public.create_own_profile(text, text, text, date) to authenticated;

drop policy if exists "profiles_insert_self" on public.profiles;
