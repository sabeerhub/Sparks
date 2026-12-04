-- ============================================================================
-- Sparks — Migration 0012: move date of birth out of profiles (T3)
-- ─────────────────────────────────────────────────────────────────────────
-- Before this migration, profiles.date_of_birth (added by 0008) sat in
-- the same row as the public profile, and profiles_select_authenticated
-- (0002) was `using (true)` — so ANY authenticated user could read ANY
-- user's exact date of birth, including 13–17-year-olds', just by
-- selecting the row. The app made it worse by reading profiles with
-- select("*") in search, the chat list, and the Spark request lists
-- (SYSTEM-ANALYSIS.md §5 T3). The age-13 rule is client-side only
-- (T12, a separate wave) — this migration fixes the EXPOSURE, not the
-- rule.
--
-- Fix, option (a) — split the table. date_of_birth moves to a new
-- profile_private table whose RLS is owner-only (user_id = auth.uid()).
-- The public profiles row then contains no birth date at all, so no
-- select policy and no select("*") can leak it ever again.
--
-- Why not option (b) — column-level REVOKE/GRANT on one table?
-- Plain column grants are NOT row-aware: revoking SELECT on
-- date_of_birth from `authenticated` would block the OWNER from
-- reading their own DOB too, and there is no grant that says "this
-- column, but only on your own row". A view or SECURITY DEFINER RPC
-- could fake it, but that is more moving parts for a weaker boundary
-- than a separate owner-only table, which is exactly what RLS is for.
--
-- What moves, and what does NOT move:
--   MOVES: date_of_birth only — the one column in T3, the exact birth
--     date of a person, including minors.
--   STAYS in profiles (by decision, recorded here): the settings-like
--     columns that also live in the profile row — notify_*,
--     theme_preference, font_size, bubble_size, last_seen_visible,
--     online_status_visible, read_receipts_enabled,
--     typing_indicator_enabled, profile_visibility, who_can_spark,
--     is_premium, plus username_updated_at / full_name_updated_at.
--     They stay because (1) they reveal nothing identifying about a
--     person — a stranger learning your font size or that you muted
--     voice-call notifications is not a privacy breach in any
--     meaningful sense; and (2) moving them would mean splitting
--     every profile update (updateOwnProfile takes a generic
--     Partial<Profile> and is called from 6+ settings pages with
--     mixed public+settings patches) and merging reads in ~8 pages —
--     a large refactor with real regression risk, for no meaningful
--     privacy gain in this wave. They remain readable by any
--     authenticated user through the unchanged using(true) select
--     policy — no new exposure, and NOT claimed fixed here. If a
--     later wave wants them private, profile_private is the table
--     to extend.
--   STAYS, public by design: id, username, full_name, avatar_url,
--     bio, location, is_verified, is_premium, public_key (written at
--     signup for a future E2E version, never read for other users),
--     is_online, last_seen_at, created_at, updated_at.
--
-- Deploy order: run this migration FIRST, then deploy the code. The
-- new code writes DOB to profile_private at signup and reads it back
-- only for the owner (settings export, fetchOwnProfile). Old code
-- running against the new schema would fail signup visibly (it
-- inserts date_of_birth into profiles) — the same fail-visible
-- behaviour 0008 already documented — so do not leave old code live
-- after this lands.
--
-- LOCAL ONLY — like 0006–0011, this is written for the project, not
-- applied by this repo. RUN IT IN THE SUPABASE SQL EDITOR (in order,
-- after 0011) BEFORE the Wave C code goes live: the new signup writes
-- profile_private, so without this table no new account can be
-- created at all.
-- ============================================================================

-- 1. The private table: one row per user, owner-only, deleted with the
--    profile (and therefore with the auth user — cascade chain).
create table if not exists public.profile_private (
  user_id       uuid primary key references public.profiles(id) on delete cascade,
  date_of_birth date,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.profile_private is
  'Owner-only profile data (T3). date_of_birth lives here — never in public.profiles — so no other authenticated user can read it. Extend this table, not profiles, for any future owner-only field.';

comment on column public.profile_private.date_of_birth is
  'Date of birth collected at signup (v1.12.0). Nullable: accounts created before 0008, and OAuth accounts that never went through the DOB step, have no row or a null value here.';

alter table public.profile_private enable row level security;

-- 2. RLS: the owner — and only the owner — may read, write, and update
--    their own private row. No delete policy: the row dies with the
--    profile via the foreign-key cascade (account deletion path).
drop policy if exists "profile_private_select_own" on public.profile_private;
create policy "profile_private_select_own"
  on public.profile_private for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "profile_private_insert_own" on public.profile_private;
create policy "profile_private_insert_own"
  on public.profile_private for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "profile_private_update_own" on public.profile_private;
create policy "profile_private_update_own"
  on public.profile_private for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create trigger trg_profile_private_updated_at
  before update on public.profile_private
  for each row execute function public.set_updated_at();

-- 3. Backfill from the old column, in SQL — no plain value needs to
--    survive the migration, and no app code has to read the old column
--    to convert it. Guarded so a re-run after the column is dropped
--    is a no-op instead of an error.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public'
      and table_name = 'profiles'
      and column_name = 'date_of_birth'
  ) then
    insert into public.profile_private (user_id, date_of_birth)
      select id, date_of_birth
      from public.profiles
      where date_of_birth is not null
      on conflict (user_id) do nothing;
  end if;
end $$;

-- 4. Remove the column from the public row for good. After this, no
--    select policy and no select("*") on profiles can expose a birth
--    date — there is none in the table anymore.
alter table public.profiles
  drop column if exists date_of_birth;

-- 5. Re-state the profiles select policy with its reason, so the next
--    reader does not "fix" it back into a whole-row rule without
--    thinking. The policy itself is unchanged — using (true) — because
--    every column left in profiles is public by design (see the header
--    above); the sensitive column no longer lives here.
drop policy if exists "profiles_select_authenticated" on public.profiles;
create policy "profiles_select_authenticated"
  on public.profiles for select
  to authenticated
  using (true);
