-- ============================================================================
-- Sparks — Migration 0020: admin read access to security_events (T11)
-- ─────────────────────────────────────────────────────────────────────────
-- PART 1 of Wave I. Dashboard readiness ONLY — no dashboard is built here.
-- The future "Sparks Control" dashboard (docs/admin-dashboard-plan.md,
-- plan only, NOT approved for build yet) needs to read the security log
-- the owner currently reads only in the SQL Editor. This migration makes
-- that read possible for the owner through the app, and nothing else:
--
--   1. `profiles.is_admin` — a boolean flag, default false. ONLY the
--      owner sets it to true, via SQL in the Supabase dashboard, for
--      his own user id (exact SQL below). No client code ever sets it:
--      a trigger (section 2) blocks any client-role change, because
--      the profiles update policy (0002, profiles_update_self) would
--      otherwise let any user flip their own flag — and a flag any
--      user can set is not a flag at all.
--   2. An owner-only SELECT policy on security_events: only a user
--      whose own profiles row has is_admin = true may read the log.
--      No INSERT/UPDATE/DELETE policy for clients — writes stay
--      through log_security_event() only (0019), which is
--      SECURITY DEFINER and bypasses RLS.
--   3. The counts-by-day query the future dashboard will use,
--      recorded below as SQL. NO helper function is added for it:
--      a SECURITY DEFINER helper would bypass the RLS check, and a
--      plain query run by the dashboard under the admin's session is
--      already covered by the policy in section 3. When the dashboard
--      is built, it runs this query as the admin — no new function.
--
-- What this does NOT do (deliberately):
--   • No admin checks anywhere else. No page, route, middleware or UI.
--   • No change to who can WRITE security_events, and no change to
--     log_security_event().
--   • is_admin is NOT added to PUBLIC_PROFILE_COLUMNS (types/index.ts):
--     other users' profile reads must never include it. It is in the
--     Profile type only so the owner's own row typechecks.
--
-- RESIDUAL, recorded not hidden: the profiles SELECT policy (0002,
-- re-stated in 0012) is using (true) on the whole row, by design —
-- every other column in profiles is public. That means any
-- authenticated user who selects the is_admin column can see WHO the
-- admin is. The flag cannot be flipped by anyone but the owner
-- (section 2), but its VALUE is readable. If the owner wants the
-- admin identity hidden, the flag must move to a separate admin-only
-- table in the dashboard wave — that is a dashboard-build decision,
-- not this migration.
--
-- ─── OWNER SQL — run in the Supabase SQL Editor ──────────────────────────
-- Make yourself admin (do this ONCE, after this migration runs).
-- Find your user id first: Supabase dashboard → Authentication →
-- Users → your user → copy the UUID. Do NOT guess it, and do NOT put
-- a real id in this file.
--
--   update public.profiles set is_admin = true where id = '<your user id>';
--
-- Check it worked:
--   select id, username, is_admin from public.profiles where is_admin = true;
--
-- ─── COUNTS-BY-DAY QUERY — for the future dashboard ──────────────────────
-- Events per day, broken down by type (the Safety screen's chart):
--
--   select date_trunc('day', created_at) as day,
--          event_type,
--          count(*) as n
--   from public.security_events
--   group by day, event_type
--   order by day desc, n desc;
--
-- Last 30 days only (what the dashboard chart will actually show):
--
--   select date_trunc('day', created_at) as day,
--          event_type,
--          count(*) as n
--   from public.security_events
--   where created_at > now() - interval '30 days'
--   group by day, event_type
--   order by day desc, n desc;
--
-- Both queries run as the admin user and are covered by the SELECT
-- policy in section 3. They return zero rows for a non-admin, exactly
-- like any other read of this table.
--
-- LOCAL ONLY — like 0006–0019, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. profiles.is_admin ───────────────────────────────────────────────────
alter table public.profiles
  add column if not exists is_admin boolean not null default false;

comment on column public.profiles.is_admin is
  'Admin flag for the future Sparks Control dashboard. Only the owner sets this to true, via SQL in the Supabase dashboard, for his own user id. Never set from client code — see trg_profiles_is_admin_guard.';

-- ─── 2. Nobody but the owner may change is_admin ───────────────────────────
-- Why a trigger, not a policy: Postgres RLS policies cannot restrict
-- UPDATE by column, and profiles_update_self (0002) lets any user
-- update any column of their own row. Without this trigger, a tampered
-- client could call updateOwnProfile({ is_admin: true }) — the Profile
-- type accepts Partial<Profile> — and then read the whole security log.
-- The trigger is the integrity guard for the flag itself, not an admin
-- check on any other feature.
--
-- Role check: client calls run as the `authenticated` (or `anon`)
-- role; SQL run in the Supabase dashboard runs as `postgres`, and
-- server-side calls with the service-role key run as `service_role`.
-- Only the last two may change the flag.
--   • INSERT with is_admin = true from a client role is silently
--     forced back to false (signup must never fail because of this).
--   • UPDATE that changes is_admin from a client role RAISES — a
--     tampered client gets an error, not a silent success.
create or replace function public.prevent_is_admin_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if new.is_admin is true and current_user not in ('postgres', 'service_role') then
      new.is_admin := false;
    end if;
    return new;
  end if;

  if new.is_admin is distinct from old.is_admin
    and current_user not in ('postgres', 'service_role') then
    raise exception 'is_admin can only be changed by the owner in the Supabase dashboard';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_is_admin_guard on public.profiles;
create trigger trg_profiles_is_admin_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_is_admin_change();

-- ─── 3. security_events: owner-only SELECT ─────────────────────────────────
-- Only a user whose own profiles row has is_admin = true may read the
-- log. Everyone else (including other authenticated users) gets zero
-- rows. The EXISTS check reads profiles, whose SELECT policy is
-- using (true) — no recursion, no extra grant needed.
-- No INSERT/UPDATE/DELETE policy is created on purpose: writes stay
-- through log_security_event() only (0019, SECURITY DEFINER).
drop policy if exists "security_events_select_admin_only" on public.security_events;
create policy "security_events_select_admin_only"
  on public.security_events for select
  to authenticated
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.is_admin = true
    )
  );
