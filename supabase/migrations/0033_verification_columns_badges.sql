-- ============================================================================
-- Sparks — Migration 0033: Sparks Control Phase 1 — verification columns
-- + badges (plan docs/admin-dashboard-plan-v2.md §3.2, §12 Phase 1;
-- renumbered — the plan says 0027 but that number is already used live,
-- so Phase 1 uses 0032–0033)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. Fixes the drift in plan §0.2 note 3: `profiles.is_verified`,
--      `profiles.verified_at` and `profiles.is_premium` exist in
--      types/index.ts (and the UI reads them) but no migration ever
--      created them. They are created here. `is_premium` stays
--      display-only until a subscription system exists — no code may
--      set it except a future subscription migration.
--   2. A guard trigger (`prevent_verified_badge_change`) stops any
--      client-role write to those three columns — the same hole 0020
--      closed for `is_admin`: the profiles update policy (0002) lets
--      any user update their own row, so without this trigger a
--      tampered client could grant themself Blue Verified with one
--      update call. INSERTs from a client role are forced back to
--      false/null (signup must never fail because of this); UPDATEs
--      that change the columns from a client role RAISE. Admin RPCs
--      (SECURITY DEFINER, run as postgres) and dashboard SQL are
--      unaffected — the Phase 3 grant RPC updates the mirror through
--      them.
--   3. `badges` — the three badges as data, not hard-coded strings:
--      blue_verified, premium_diamond, official_spark. Seeded once.
--      RLS: SELECT to authenticated (anyone may read what a badge
--      means); no client INSERT/UPDATE/DELETE.
--   4. `user_badges` — who holds which badge. Surrogate id PK plus a
--      partial unique index on (user_id, badge_id) where revoked_at is
--      null, so a user holds each badge at most once while unrevoked
--      and the revoked row stays as history (a re-grant clears
--      revoked_at instead of conflicting on a composite PK). RLS:
--      SELECT to authenticated (badge display needs it); no client
--      INSERT/UPDATE/DELETE — only admin RPCs write (Phase 3).
--      Blue Verified display reads user_badges, NOT
--      profiles.is_verified; the profile column is a denormalized
--      mirror updated by the same RPC, and user_badges wins on any
--      disagreement.
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No badge grant/revoke RPC — that is Phase 3. In particular
--     there is NO path in this phase (or any phase) to grant Premium
--     Diamond manually: it must reflect a real subscription record
--     (approved decision 7).
--   • No verification_requests / verification_evidence tables or
--     bucket — those are Phase 3.
--   • It does NOT create the ~20 other settings columns named in
--     types/index.ts (theme_preference, notify_*, ...) that also have
--     no migration — the plan records that drift as out of scope here.
-- ============================================================================

-- ─── 1. Verification columns on profiles ────────────────────────────────────
alter table public.profiles
  add column if not exists is_verified boolean not null default false,
  add column if not exists verified_at timestamptz null,
  add column if not exists is_premium boolean not null default false;

comment on column public.profiles.is_verified is
  'Denormalized mirror of the Blue Verified badge (user_badges is the source of truth). Set only by the admin grant RPC (Phase 3); never by client code — see trg_profiles_verified_guard.';
comment on column public.profiles.verified_at is
  'When Blue Verified was granted (mirror of user_badges.granted_at). Set only by the admin grant RPC (Phase 3).';
comment on column public.profiles.is_premium is
  'Display-only until a subscription system exists. No code may set it except a future subscription migration; never granted manually as a substitute for a subscription (approved decision 7).';

-- ─── 2. Guard trigger — clients cannot flip their own badge flags ───────────
-- Why a trigger, not a policy: Postgres RLS policies cannot restrict
-- UPDATE by column, and profiles_update_self (0002) lets any user
-- update any column of their own row. Without this trigger, a tampered
-- client could call updateOwnProfile({ is_verified: true }) and grant
-- themself Blue Verified. Role check: client calls run as the
-- `authenticated` (or `anon`) role; SQL in the Supabase dashboard runs
-- as `postgres`, and server-side calls with the service-role key run as
-- `service_role`. Only the last two may change these columns.
create or replace function public.prevent_verified_badge_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if (new.is_verified is true or new.is_premium is true or new.verified_at is not null)
      and current_user not in ('postgres', 'service_role') then
      new.is_verified := false;
      new.is_premium := false;
      new.verified_at := null;
    end if;
    return new;
  end if;

  if (new.is_verified is distinct from old.is_verified
      or new.is_premium is distinct from old.is_premium
      or new.verified_at is distinct from old.verified_at)
    and current_user not in ('postgres', 'service_role') then
    raise exception 'is_verified, verified_at and is_premium can only be changed by an admin RPC';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_verified_guard on public.profiles;
create trigger trg_profiles_verified_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_verified_badge_change();

-- ─── 3. badges ──────────────────────────────────────────────────────────────
create table if not exists public.badges (
  id text primary key,
  label text not null,
  description text not null
);

comment on table public.badges is
  'The three Sparks badges as data (plan §2.3). Granting stays a human admin action (Phase 3); Premium Diamond must never be granted manually — it reflects a real subscription record only.';

alter table public.badges enable row level security;

drop policy if exists "badges_select_authenticated" on public.badges;
create policy "badges_select_authenticated"
  on public.badges for select
  to authenticated
  using (true);
-- No INSERT/UPDATE/DELETE policy on purpose: only SQL (service role /
-- postgres) writes badge definitions.

insert into public.badges (id, label, description) values
  ('blue_verified', 'Blue Verified', 'Confirms an authentic person, public figure, organization, or notable account.'),
  ('premium_diamond', 'Premium Diamond', 'Identifies an active premium subscriber. Never granted manually — it reflects a real subscription record only.'),
  ('official_spark', 'Official Spark', 'Marks an official Sparks account or feature.')
on conflict (id) do nothing;

-- ─── 4. user_badges ─────────────────────────────────────────────────────────
create table if not exists public.user_badges (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  badge_id text not null references public.badges(id),
  granted_by uuid references public.profiles(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz null,
  reason text null
);

comment on table public.user_badges is
  'Who holds which badge. Source of truth for badge display (profiles.is_verified is only a mirror). One active row per user per badge — enforced by the partial unique index below; revoked rows stay as history.';

-- A user holds each badge at most once while unrevoked.
create unique index if not exists user_badges_one_active_uidx
  on public.user_badges (user_id, badge_id) where revoked_at is null;

alter table public.user_badges enable row level security;

drop policy if exists "user_badges_select_authenticated" on public.user_badges;
create policy "user_badges_select_authenticated"
  on public.user_badges for select
  to authenticated
  using (true);
-- No INSERT/UPDATE/DELETE policy on purpose: only admin RPCs write
-- (Phase 3 grant/revoke). Badge display reads through this policy.
