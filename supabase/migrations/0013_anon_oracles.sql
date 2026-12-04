-- ============================================================================
-- Sparks — Migration 0013: close the anonymous oracles (T4)
-- ─────────────────────────────────────────────────────────────────────────
-- SYSTEM-ANALYSIS.md §5 T4: migration 0004 granted three functions to
-- `anon`, handing strangers two capabilities that belong server-side:
--
--   1. email_for_username() returned the email for ANY username, so
--      anyone could harvest every user's email by enumerating
--      usernames. FIXED here: the function is dropped entirely. The
--      username → email lookup now happens inside the `username-login`
--      Edge Function (supabase/functions/username-login/index.ts),
--      which resolves the email with the service-role key, signs in
--      server-side, and returns only session tokens — the email never
--      leaves the server. The app code that calls it ships with this
--      wave (services/auth-service.ts).
--
--   2. cleanup_failed_signup(p_email) deleted an auth.users row under
--      5 minutes old with no profile yet, so an attacker who knew a
--      victim's email could call it repeatedly during signup and
--      delete the fresh account before the owner confirmed it.
--      FIXED here: the function now takes (p_email, p_user_id) and
--      deletes ONLY when the row's id matches the supplied user id.
--      That id is a UUID returned by signUp() to the client that just
--      created the account — an attacker who knows only the email
--      cannot guess it, so the griefing vector is CLOSED, not slowed.
--      Same-request rollback still works (the creating client passes
--      its own user id), and the >24h stale-orphan cleanup is kept.
--      The anon grant stays — no session exists during signup
--      rollback — but the grant no longer confers the ability to
--      delete anyone else's account.
--
--   3. is_username_available() lets anyone test whether a username
--      exists — low severity, by design for signup, and usernames are
--      public to logged-in users anyway (search). KEPT, but now
--      capped: at most 30 checks per username per hour, logged in
--      username_availability_checks. Past the cap it returns TRUE
--      (fail-open: a real signup is never blocked; the unique index
--      on lower(username) is the real backstop, and the signup page
--      surfaces the insert error). Honest limit: this only blunts
--      hammering of ONE username. It cannot stop bulk enumeration
--      across many different usernames, because Postgres cannot see
--      the caller — there is no client IP available to the function.
--      That residual enumeration risk is accepted: usernames are
--      public by design.
--
-- DEPLOY ORDER — follow it, or username login breaks:
--   1. Deploy the Edge Function FIRST:
--        supabase functions deploy username-login
--      (from the repo root, project linked; no secrets to set —
--      SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY
--      are injected by Supabase automatically.)
--   2. Deploy the app code that calls it (this wave's
--      services/auth-service.ts).
--   3. Run THIS migration in the Supabase SQL Editor, after 0012.
--   Old code calling email_for_username breaks the moment step 3
--   runs, so do not run step 3 before steps 1–2.
--
-- LOCAL ONLY — like 0006–0012, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner in the order above.
-- ============================================================================

-- ─── 1. email_for_username: drop it entirely ───────────────────────────────
-- Revoke first so the capability is gone even if the drop is skipped,
-- then drop so it cannot be re-granted by accident. No code calls it
-- after this wave (auth-service.ts uses the Edge Function instead).
revoke execute on function public.email_for_username(text) from anon, authenticated;
drop function if exists public.email_for_username(text);

-- ─── 2. cleanup_failed_signup: bind the delete to the creating request ────
-- The old one-argument function must be dropped: CREATE OR REPLACE with
-- a new signature would leave the old (p_email) function in place.
drop function if exists public.cleanup_failed_signup(text);

create or replace function public.cleanup_failed_signup(p_email text, p_user_id uuid)
returns void as $$
declare
  v_uid uuid;
  v_created_at timestamptz;
begin
  select id, created_at into v_uid, v_created_at
  from auth.users where email = p_email;

  if v_uid is null then
    return;
  end if;

  -- The delete is bound to the request that created the account: the
  -- caller must present the fresh account's own id, which only the
  -- client that just ran signUp() knows (it comes back in the signUp
  -- response). Knowing the victim's email alone is no longer enough.
  if v_uid <> p_user_id then
    return;
  end if;

  if exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'Refusing to clean up: this account already has a profile';
  end if;

  -- Only delete if fresh enough to be a same-request rollback (<5 min)
  -- or old enough to be truly abandoned (>24h). The middle window is
  -- where a griefing attack would otherwise be possible.
  if v_created_at > now() - interval '5 minutes'
  or v_created_at < now() - interval '24 hours' then
    delete from auth.users where id = v_uid;
  end if;
end;
$$ language plpgsql security definer set search_path = public, auth, pg_temp;

-- Anon grant stays: no session exists during signup rollback, so the
-- creating client calls this as anon — but now the call is harmless
-- without the account's own id (see above).
grant execute on function public.cleanup_failed_signup(text, uuid) to anon, authenticated;

-- ─── 3. is_username_available: per-username hourly cap ────────────────────
-- Attempt log. RLS is enabled with NO policies: direct reads/writes
-- by anon/authenticated are denied; only this SECURITY DEFINER
-- function (running as the owner) writes to it.
create table if not exists public.username_availability_checks (
  username   text not null,
  checked_at timestamptz not null default now()
);

comment on table public.username_availability_checks is
  'T4: per-username rate-limit log for is_username_available(). RLS on, no policies — only the SECURITY DEFINER function writes here. Pruned to the last hour on every call.';

create index if not exists idx_username_availability_checks_lookup
  on public.username_availability_checks (username, checked_at desc);

alter table public.username_availability_checks enable row level security;

create or replace function public.is_username_available(p_username text)
returns boolean as $$
declare
  v_username text := lower(p_username);
  v_recent integer;
begin
  -- Prune entries older than the window, so the table stays tiny.
  delete from public.username_availability_checks
  where checked_at < now() - interval '1 hour';

  select count(*) into v_recent
  from public.username_availability_checks
  where username = v_username
    and checked_at > now() - interval '1 hour';

  if v_recent >= 30 then
    -- Fail OPEN: never block a real signup. The unique index on
    -- lower(username) is the real backstop, and the signup page
    -- surfaces the insert error if the name was actually taken.
    return true;
  end if;

  insert into public.username_availability_checks (username)
  values (v_username);

  return not exists (
    select 1 from public.profiles where username = v_username
  );
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

-- Grant unchanged: signup needs this before any session exists.
grant execute on function public.is_username_available(text) to anon, authenticated;
