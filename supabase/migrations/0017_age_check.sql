-- ============================================================================
-- Sparks — Migration 0017: server-side age-13 enforcement (T12)
-- ─────────────────────────────────────────────────────────────────────────
-- T12 — the age-13 rule lived only in the browser: validateDob() in
-- app/(auth)/signup/page.tsx (client-side date math: a real date, in
-- the past, age 13 or older). The database accepted any date. A
-- tampered client could sign up a 5-year-old. This migration is the
-- server-side twin: a BEFORE INSERT OR UPDATE trigger on
-- profile_private — the table where the date of birth lives since
-- Wave C (migration 0012) — that rejects a date of birth whose 13th
-- birthday has not happened yet.
--
-- DECISION, recorded: the trigger checks the date ONLY WHEN PRESENT.
-- It does NOT make date_of_birth NOT NULL. The signup UI requires a
-- DOB (step 2 blocks without a valid one), but the data model
-- deliberately allows it to be missing: accounts created before
-- migration 0008, and OAuth accounts that never went through the DOB
-- step, have no row or a null value here (migration 0012's comment
-- on the column says so, and ProfilePrivate.date_of_birth is
-- nullable in types/index.ts). Making the column NOT NULL would
-- break those accounts' rows and any future OAuth-first signup that
-- collects the DOB later. So: present-and-under-13 is refused; absent
-- stays allowed, exactly as the product already treats it.
--
-- The rule matches the UI's, in the same terms: the 13th birthday
-- must have passed. `NEW.date_of_birth > CURRENT_DATE - INTERVAL
-- '13 years'` rejects anyone whose 13th birthday is still in the
-- future — including a future date of birth, which is also rejected
-- by this same comparison (a future date is always past the
-- threshold). Someone turning 13 today is allowed, same as the UI.
--
-- INSERT OR UPDATE, not INSERT only: no client code updates
-- profile_private today (only the signup insert), but the RLS update
-- policy (migration 0012) lets the owner update their own row, so a
-- tampered client could change a DOB to a child's date directly
-- through PostgREST. The trigger covers that path too.
--
-- The client-side check stays as fast feedback; this trigger is the
-- enforcement. A rejected insert surfaces as a signup error (the
-- profile_private insert in services/auth-service.ts signUp() fails
-- visibly and the signup is rolled back via cleanup_failed_signup).
--
-- PASSWORD RULES — NOT in this migration, by design (T12, second
-- half). Supabase Auth's password requirements are a DASHBOARD
-- setting, not code, and no migration can set them. Needs-owner step
-- (do not guess it — verified against Supabase's password-security
-- docs, supabase.com/docs/guides/auth/password-security):
--   Supabase Dashboard → Authentication → Sign In / Providers →
--   Email provider → Password Security section:
--     • Minimum password length: 8
--     • Required characters: the level "lowercase, uppercase and
--       digits" (Supabase's cumulative levels are letters_digits,
--       lower_upper_letters_digits, lower_upper_letters_digits_symbols
--       — the middle one is the exact match for the UI's rule: 8+
--       chars, upper + lower + number, NO symbol required).
--   Do NOT pick the symbols level: the UI never asks for a symbol,
--   and requiring one would reject passwords the signup page calls
--   Strong. Leaked-password protection (HaveIBeenPwned) is a
--   separate toggle in the same section — recommended, but not part
--   of matching the UI's rule.
--   Caveat, from Supabase's own behaviour: raising the minimum only
--   applies to NEW passwords (signups and password changes). Users
--   who already signed up with a 6-character password keep it until
--   they change it.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code (no code change is needed for the trigger —
-- the signup insert already writes profile_private). Until this
-- migration runs, under-13 signups are still accepted exactly as
-- today.
--
-- LOCAL ONLY — like 0006–0016, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- The enforcement function: plain plpgsql, no SECURITY DEFINER needed
-- (it reads only NEW and raises — no table access, no privilege
-- question), same pattern as set_updated_at() used by the other
-- triggers in this project.
create or replace function public.enforce_minimum_age()
returns trigger as $$
begin
  if new.date_of_birth is not null
     and new.date_of_birth > current_date - interval '13 years' then
    raise exception 'You must be at least 13 to use Sparks';
  end if;
  return new;
end;
$$ language plpgsql set search_path = public, pg_temp;

-- Every CREATE TRIGGER needs a DROP TRIGGER IF EXISTS first, so a
-- re-run after a partial apply does not fail.
drop trigger if exists trg_profile_private_minimum_age on public.profile_private;
create trigger trg_profile_private_minimum_age
  before insert or update on public.profile_private
  for each row execute function public.enforce_minimum_age();

-- No CREATE POLICY in this migration: the trigger is the access
-- control (it refuses the row), so the DROP POLICY rule does not
-- apply here.
