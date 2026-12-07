-- ============================================================================
-- Sparks — Migration 0048: Instagram-standard username rules
-- ────────────────────────────────────────────────────────────────────────────
-- Instagram's rules, owner-confirmed 2026-12-07 (lowercase-only
-- characters are the owner's override of Instagram's default — Instagram
-- accepts capitals and stores lowercase; Sparks accepts small letters
-- only, and the app lowercases input before checking, so typing capitals
-- just becomes small letters):
--   • 1–30 characters (Instagram's form-tested limit; some guides say
--     3–30, but the sign-up form accepts a 1-character name).
--   • Small letters a–z, numbers 0–9, dot `.`, underscore `_` only.
--     No hyphen, no capitals.
--   • No dot at the start or end, never two dots in a row.
--   • At least one letter.
--   • Reserved: sparks, admin, support, official, help — nobody takes them.
--
-- What was wrong before (audit 2026-12-07):
--   (a) The database only checked LENGTH (0001 CHECK, 3–24). The
--       character rule lived only in page code — utils/helpers
--       USERNAME_PATTERN and a second regex copy in
--       services/chat-service.ts — so a tampered client calling the
--       API directly could store "anna-bakes", "anna..bakes", ".anna"
--       or "Anna". Now CHECK constraints refuse all of them.
--   (b) Case-insensitive uniqueness was already in the DB (unique
--       index on lower(username), 0004) — unchanged.
--   (c) The 30-day change limit was UI-ONLY — and barely that: no
--       migration ever created username_updated_at /
--       full_name_updated_at (0012 only mentions them in a comment),
--       nothing ever wrote them, and updateUsername/updateFullName
--       never set them, so the lock the account page showed came from
--       local state that vanished on reload. Now a BEFORE UPDATE
--       trigger enforces the 30 days server-side and stamps the
--       columns (added here if missing), so the countdown the page
--       shows is finally real.
--   (d) An old username could be taken by anyone the moment it was
--       dropped. Now Instagram's 14-day hold: the old name goes into
--       username_history, and for 14 days only its owner can take it
--       back — anyone else is refused by the trigger, and
--       is_username_available() reports it as taken. After 14 days
--       it frees up. New RPC is_username_available_for_me() lets the
--       change screen tell the owner their own old name is still
--       theirs.
--
-- Pre-flight: the migration first checks the live rows against the
-- new rules and fails with the offending usernames if any exist, so a
-- bad legacy row can never half-apply the constraints.
-- ============================================================================

-- 0. Pre-flight — fail visibly if a live username breaks a new rule.
do $$
declare
  v_count integer;
  v_sample text;
begin
  select count(*), string_agg(username, ', ') into v_count, v_sample
  from (
    select username from public.profiles
    where char_length(username) < 1
       or char_length(username) > 30
       or username ~ '[^a-z0-9._]'
       or username !~ '[a-z]'
       or username ~ '(^\.|\.$|\.\.)'
       or username in ('sparks', 'admin', 'support', 'official', 'help')
    limit 10
  ) bad;
  if v_count > 0 then
    raise exception 'Cannot apply Instagram username rules: % existing username(s) break the new rules (showing up to 10): %', v_count, v_sample;
  end if;
end $$;

-- 1. The 30-day stamps (no migration ever created them — added if missing,
--    so this is safe whether or not they already exist live).
alter table public.profiles
  add column if not exists username_updated_at timestamptz null,
  add column if not exists full_name_updated_at timestamptz null;

comment on column public.profiles.username_updated_at is
  'When the username last changed. The 30-day change limit (owner rule, confirmed 2026-12-07) reads this; set only by the name-change guard trigger (0048). Null = never changed.';
comment on column public.profiles.full_name_updated_at is
  'When the full name last changed. Same 30-day rule as the username; set only by the name-change guard trigger (0048). Null = never changed.';

-- 2. Replace the 0001 length-only CHECK with the Instagram rule set.
--    The old inline CHECK is auto-named profiles_username_check.
alter table public.profiles drop constraint if exists profiles_username_check;
alter table public.profiles
  add constraint profiles_username_length_check
    check (char_length(username) between 1 and 30),
  add constraint profiles_username_charset_check
    check (username ~ '^[a-z0-9._]+$'),
  add constraint profiles_username_dots_check
    check (username !~ '(^\.|\.$|\.\.)'),
  add constraint profiles_username_letter_check
    check (username ~ '[a-z]'),
  add constraint profiles_username_reserved_check
    check (username not in ('sparks', 'admin', 'support', 'official', 'help'));

-- 3. Old-name hold (14 days, Instagram's rule): one row per change,
--    written only by the guard trigger below.
create table if not exists public.username_history (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  old_username text not null,
  changed_at   timestamptz not null default now()
);

comment on table public.username_history is
  'Old usernames, one row per change (written only by the 0048 guard trigger). A name stays reserved for its owner for 14 days after the change; after that anyone may take it. Rows older than 14 days are inert — the hold check reads changed_at — and can be pruned by a later cleanup.';

create index if not exists idx_username_history_lookup
  on public.username_history (old_username, changed_at desc);

alter table public.username_history enable row level security;
-- No policies on purpose: only SECURITY DEFINER functions and the
-- trigger read this table. Nobody reads it through the API.

-- 4. The guard — 30-day limit + 14-day hold + stamps + history, one
--    BEFORE UPDATE trigger, so it covers every write path (the
--    Settings change, the profile edit path, and any tampered client
--    calling the API directly). Messages are plain words: the app
--    shows the raised message as-is.
create or replace function public.guard_profile_name_change()
returns trigger as $$
declare
  v_holder uuid;
begin
  -- Username change: 30-day limit, then the 14-day hold.
  if new.username is distinct from old.username then
    if old.username_updated_at is not null
       and old.username_updated_at > now() - interval '30 days' then
      raise exception 'You can change your username once every 30 days.';
    end if;
    -- Held for its owner for 14 days: anyone else is refused.
    select user_id into v_holder
    from public.username_history
    where old_username = lower(new.username)
      and changed_at > now() - interval '14 days'
    order by changed_at desc
    limit 1;
    if v_holder is not null and v_holder <> old.id then
      raise exception 'That username was used recently. Try a different one.';
    end if;
    new.username_updated_at := now();
    -- Record the old name, so it is held for 14 days.
    insert into public.username_history (user_id, old_username)
    values (old.id, old.username);
  end if;

  -- Full-name change: same 30-day limit, own stamp. The name's
  -- format (1–80 chars, 0001 CHECK) is unchanged.
  if new.full_name is distinct from old.full_name then
    if old.full_name_updated_at is not null
       and old.full_name_updated_at > now() - interval '30 days' then
      raise exception 'You can change your name once every 30 days.';
    end if;
    new.full_name_updated_at := now();
  end if;

  return new;
end;
$$ language plpgsql set search_path = public, pg_temp;

drop trigger if exists trg_profiles_name_change_guard on public.profiles;
create trigger trg_profiles_name_change_guard
  before update on public.profiles
  for each row execute function public.guard_profile_name_change();

-- 5. is_username_available: same rate-limit body as 0013, plus the
--    14-day hold — a held name reads as taken to a stranger. The
--    fail-open at the 30/hour cap is kept exactly as 0013 designed
--    it: never block a real signup; the unique index and the guard
--    trigger are the backstops.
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

  -- A name held for its owner (changed within 14 days) is taken.
  if exists (
    select 1 from public.username_history
    where old_username = v_username
      and changed_at > now() - interval '14 days'
  ) then
    return false;
  end if;

  return not exists (
    select 1 from public.profiles where username = v_username
  );
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

-- Grant unchanged: signup needs this before any session exists.
grant execute on function public.is_username_available(text) to anon, authenticated;

-- 6. is_username_available_for_me: the change screen's check. Same
--    answer as is_username_available, except a name held by the
--    CALLER within 14 days reads as available — it is theirs to take
--    back. Authenticated only; no rate-limit log (the caller is a
--    signed-in user changing their own name, not an anonymous probe).
create or replace function public.is_username_available_for_me(p_username text)
returns boolean as $$
declare
  v_username text := lower(p_username);
  v_holder uuid;
begin
  if auth.uid() is null then
    return false;
  end if;

  -- Taken by a live profile (other than my own row).
  if exists (
    select 1 from public.profiles
    where username = v_username and id <> auth.uid()
  ) then
    return false;
  end if;

  -- Held in the 14-day window: free only when the holder is me.
  select user_id into v_holder
  from public.username_history
  where old_username = v_username
    and changed_at > now() - interval '14 days'
  order by changed_at desc
  limit 1;
  if v_holder is not null and v_holder <> auth.uid() then
    return false;
  end if;

  return true;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.is_username_available_for_me(text) to authenticated;
