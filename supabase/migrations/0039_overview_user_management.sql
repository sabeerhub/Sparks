-- ============================================================================
-- Sparks — Migration 0039: Sparks Control Phase 2 — Overview & User
-- Management (plan docs/admin-dashboard-plan-v2.md §2.1, §2.2, §3.3,
-- §3.4, §3.7, §3.8, §4.1, §7.2, §7.3, §10)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. Account status on profiles: account_status ('active' /
--      'suspended' / 'banned') + status_reason / status_changed_at /
--      status_changed_by, guarded by the same trigger pattern as 0020
--      (is_admin), 0033 (badges) and 0036 (deletion flags): a client
--      role can never change these columns; only postgres /
--      service_role may — and the admin RPCs below are SECURITY
--      DEFINER, so they run as the function owner (postgres) and pass.
--   2. user_warnings: one row per warning + a notification to the
--      user. A warning changes no permission.
--   3. admin_actions: the SHARED append-only audit log. Phases 3, 4
--      and 5 call log_admin_action() — they do NOT create their own
--      audit table or helper. Tamper trigger: UPDATE always raises;
--      DELETE raises unless current_user = 'postgres' (the retention
--      carve-out: the Phase 5 retention prune runs as SECURITY
--      DEFINER = postgres, so it is the only writer that may delete
--      old rows; nobody else can).
--   4. platform_settings shell + get_platform_setting(): Phase 5 owns
--      the seeds / RPCs / UI; this migration only creates the table so
--      the Phase 2 RPCs can read limits from it. Seeds ONLY the two
--      limits this phase wires up (Spark Request weekly limit 100,
--      message max chars 4096).
--   5. admin_rate_log + check_admin_rate_limit(): 60 admin calls per
--      rolling minute per admin, same pattern as message_rate_log /
--      can_send_message (0003). Every admin RPC calls it after the
--      is_admin check.
--   6. Fresh-sign-in helper admin_fresh_auth(): sensitive actions
--      (suspend, ban, unban, revoke sessions) require a sign-in
--      within the last 10 minutes, checked server-side. See the
--      helper's own comment for why it reads auth_time AND the amr
--      password timestamp AND the session row instead of the single
--      literal cast.
--   7. notifications type CHECK extended with 'warning',
--      'report_update', 'verification_update', 'appeal_update',
--      'account_status' (the last three are seeded for Phases 3–5;
--      this phase only writes 'warning' and 'account_status').
--   8. Admin read RPCs (all return a jsonb envelope
--      {ok: true, ...} / {ok: false, error_code, message} — the 0025
--      pattern, so a refusal is data, never a stack trace):
--      admin_home_counts, admin_signups_by_day, admin_storage_stats,
--      admin_health_check, admin_list_users, admin_get_user,
--      admin_search_user_by_email. Every one begins with the
--      is_admin() check (explicit uuid argument, never the default)
--      then check_admin_rate_limit(), and fails closed.
--   9. Admin action RPCs: admin_warn_user, admin_suspend_user,
--      admin_ban_user, admin_unban_user, admin_revoke_user_sessions.
--      Each writes an admin_actions row server-side. The sensitive
--      four require a fresh sign-in (see 6).
--  10. Enforcement: send_message, start_call and
--      send_spark_request refuse when the CALLER is suspended or
--      banned (full current bodies carried forward from 0038 / 0025
--      / 0025 — only the status check and the settings wiring are
--      new). The two hardcoded limits are now read from
--      platform_settings through get_platform_setting(): the Spark
--      Request weekly limit and the message max chars.
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No pending-verification / pending-report / critical-event
--     counts in admin_home_counts — those tables do not exist yet.
--     Phase 5 redefines admin_home_counts in 0043 to add them.
--   • No per-user data and no message content on the Overview screen
--     (plan §2.1 privacy guard). Per-user counts live only on that
--     user's detail page.
--   • No report history in admin_get_user — that comes from Phase 4's
--     admin_get_user_reports (0041). The detail page calls it
--     separately and handles its absence gracefully until then.
--   • No Premium Diamond grant path anywhere, no groups, no password
--     changes for users, no impersonation, no private-conversation
--     access. The admin RPCs never return date_of_birth, email,
--     tokens or message content.
--   • "Online now" is NOT measured here: presence is client-asserted
--     (T15), so the UI shows "Unavailable", never a fake live number.
--     admin_health_check returns the current check timings only —
--     no p95 history is invented (no timing log exists).
--
-- A NOTE ON admin_actions.admin_id: the brief asks for NOT NULL and
-- for ON DELETE SET NULL on the same column, which cannot both hold
-- (SET NULL needs a nullable column). Resolution: the column is
-- NULLABLE with ON DELETE SET NULL, so an audit row survives its
-- admin's account being deleted — and log_admin_action() refuses a
-- null p_admin, so every row written still always has an admin.
-- The NOT NULL intent (a row is never written without an admin) is
-- enforced at write time instead of at the column.
--
-- LOCAL ONLY — like 0006–0038, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner. DEPLOY ORDER: run this migration, then deploy the app code.
-- ============================================================================

-- ─── 1. Account status on profiles ──────────────────────────────────────────
alter table public.profiles
  add column if not exists account_status text not null default 'active'
    check (account_status in ('active', 'suspended', 'banned')),
  add column if not exists status_reason text null,
  add column if not exists status_changed_at timestamptz null,
  add column if not exists status_changed_by uuid null references public.profiles(id);

comment on column public.profiles.account_status is
  'Sparks Control (Phase 2, 0039): active / suspended / banned. Suspended = can log in and read chats, cannot send, call or request. Banned = cannot use the app; sessions are revoked at ban time. Only an admin RPC may change it — see trg_profiles_account_status_guard.';

comment on column public.profiles.status_reason is
  'Why the account_status was last changed (the reason the admin gave).';

comment on column public.profiles.status_changed_at is
  'When the account_status was last changed.';

comment on column public.profiles.status_changed_by is
  'Which admin last changed the account_status.';

-- Guard trigger — clients cannot touch the status columns.
-- Why a trigger, not a policy: Postgres RLS policies cannot restrict
-- UPDATE by column, and profiles_update_self (0002) lets any user
-- update any column of their own row. Without this trigger a tampered
-- client could unsuspend or unban themself. Role check: client calls
-- run as the `authenticated` (or `anon`) role; SQL in the Supabase
-- dashboard runs as `postgres`, and server-side calls with the
-- service-role key run as `service_role`. Only the last two may change
-- these columns. The admin RPCs below are SECURITY DEFINER, so they
-- run as the function owner (postgres) and pass, exactly as the 0036
-- comment records for the deletion RPCs.
--   • INSERT with a non-active status (or any status metadata) from a
--     client role is silently forced back to active (signup must
--     never fail because of this).
--   • UPDATE that changes any of the four columns from a client role
--     RAISES — a tampered client gets an error, not a silent success.
create or replace function public.prevent_account_status_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if new.account_status <> 'active'
      and current_user not in ('postgres', 'service_role') then
      new.account_status := 'active';
      new.status_reason := null;
      new.status_changed_at := null;
      new.status_changed_by := null;
    end if;
    return new;
  end if;

  if (new.account_status is distinct from old.account_status
      or new.status_reason is distinct from old.status_reason
      or new.status_changed_at is distinct from old.status_changed_at
      or new.status_changed_by is distinct from old.status_changed_by)
    and current_user not in ('postgres', 'service_role') then
    raise exception 'account_status can only be changed by an admin RPC';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_account_status_guard on public.profiles;
create trigger trg_profiles_account_status_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_account_status_change();

-- ─── 2. user_warnings ───────────────────────────────────────────────────────
create table if not exists public.user_warnings (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  warned_by uuid references public.profiles(id) on delete set null,
  reason text not null,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz null
);

comment on table public.user_warnings is
  'Sparks Control (Phase 2, 0039): warnings issued by an admin. A warning is a record + a notification to the user — it changes no permission. acknowledged_at is set when the user taps "I understand" (a future RPC; no client UPDATE policy exists yet, so nothing can set it today).';

create index if not exists user_warnings_user_time_idx
  on public.user_warnings (user_id, created_at desc);

alter table public.user_warnings enable row level security;

-- The warned user may read their own warnings. Admins read through
-- the SECURITY DEFINER admin RPCs, not through a policy. No client
-- INSERT / UPDATE / DELETE policy on purpose: warnings are written
-- only by admin_warn_user().
drop policy if exists "user_warnings_select_own" on public.user_warnings;
create policy "user_warnings_select_own"
  on public.user_warnings for select
  to authenticated
  using (user_id = auth.uid());

-- ─── 3. admin_actions — the SHARED append-only audit log ───────────────────
-- Phases 3, 4 and 5 call log_admin_action() below. They do NOT create
-- their own audit table or helper.
create table if not exists public.admin_actions (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid references public.profiles(id) on delete set null,
  action text not null,
  target_user_id uuid references public.profiles(id) on delete set null,
  target_resource text null,
  reason text null,
  previous_state jsonb null,
  new_state jsonb null,
  created_at timestamptz not null default now()
);

comment on table public.admin_actions is
  'Sparks Control (Phase 2, 0039): the append-only audit log — every admin action, every phase, one table. admin_id is nullable with ON DELETE SET NULL (see the header note) so a row survives its admin being deleted; log_admin_action() still refuses a null admin at write time. RLS is ON with NO policies: default-deny. Reads go only through an admin RPC (Phase 5); writes go only through log_admin_action().';

create index if not exists admin_actions_admin_time_idx
  on public.admin_actions (admin_id, created_at desc);
create index if not exists admin_actions_target_time_idx
  on public.admin_actions (target_user_id, created_at desc);

alter table public.admin_actions enable row level security;
-- No policies on purpose: default-deny. Only log_admin_action()
-- (SECURITY DEFINER) writes, and only a Phase 5 admin RPC reads.

-- Tamper trigger: an audit row can never be rewritten. UPDATE always
-- raises. DELETE raises UNLESS current_user = 'postgres' — the
-- retention carve-out: the Phase 5 retention prune runs as SECURITY
-- DEFINER, i.e. as the function owner (postgres), so it is the only
-- writer that may delete old rows. A client role (authenticated /
-- anon) and the service role can never delete a row.
create or replace function public.prevent_admin_actions_tamper()
returns trigger as $$
begin
  if tg_op = 'UPDATE' then
    raise exception 'admin_actions rows cannot be updated';
  end if;
  if tg_op = 'DELETE' and current_user <> 'postgres' then
    raise exception 'admin_actions rows cannot be deleted';
  end if;
  return old;
end;
$$ language plpgsql;

drop trigger if exists trg_admin_actions_tamper on public.admin_actions;
create trigger trg_admin_actions_tamper
  before update or delete on public.admin_actions
  for each row execute function public.prevent_admin_actions_tamper();

-- log_admin_action() — THE shared audit writer. EXACT SIGNATURE:
--   log_admin_action(p_admin uuid, p_action text, p_target_user uuid,
--     p_target_resource text, p_reason text, p_previous jsonb,
--     p_new jsonb) RETURNS uuid
-- Phases 3, 4 and 5 call this exact signature. It inserts one row and
-- returns its id. Guards: p_admin must be a real admin (and, when the
-- caller is a signed-in user, must be the caller themself) — a
-- SECURITY DEFINER helper that wrote audit rows for anyone would let
-- a tampered client forge another admin's history.
create or replace function public.log_admin_action(
  p_admin uuid,
  p_action text,
  p_target_user uuid,
  p_target_resource text,
  p_reason text,
  p_previous jsonb,
  p_new jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id uuid;
begin
  if p_admin is null or not public.is_admin(p_admin) then
    raise exception 'log_admin_action: caller is not an admin';
  end if;
  if auth.uid() is not null and p_admin <> auth.uid() then
    raise exception 'log_admin_action: cannot log an action for another admin';
  end if;

  insert into public.admin_actions
    (admin_id, action, target_user_id, target_resource, reason, previous_state, new_state)
  values (p_admin, p_action, p_target_user, p_target_resource, p_reason, p_previous, p_new)
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.log_admin_action(uuid, text, uuid, text, text, jsonb, jsonb) is
  'SHARED audit writer (Phase 2, 0039). Every admin RPC in every phase logs through this exact signature; no phase creates its own audit helper. Returns the new admin_actions id. Refuses when p_admin is not an admin, or is a different admin than the caller.';

revoke all on function public.log_admin_action(uuid, text, uuid, text, text, jsonb, jsonb) from public;
-- No grant: only SECURITY DEFINER admin RPCs (running as postgres)
-- call it. A direct client call is refused.

-- ─── 4. platform_settings shell ─────────────────────────────────────────────
-- Phase 5 owns the seeds, the settings RPCs and the UI. Phase 2 only
-- creates the table so its RPCs can read limits from it (one source of
-- truth: the value the RPC enforces is the value stored here).
create table if not exists public.platform_settings (
  key text primary key,
  value jsonb not null,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.platform_settings is
  'Sparks Control (Phase 2, 0039): platform settings as data. RLS is ON with NO policies: ordinary users never see these rows; reads go through get_platform_setting() and writes through a Phase 5 admin RPC. Seeded here with ONLY the two limits Phase 2 wires up — Phase 5 owns the rest.';

alter table public.platform_settings enable row level security;
-- No policies on purpose: default-deny.

-- Seed ONLY the two limits this phase enforces. ON CONFLICT DO
-- NOTHING so a re-run never overwrites a value the owner changed.
insert into public.platform_settings (key, value) values
  ('spark_request_weekly_limit', '100'::jsonb),
  ('message_max_chars', '4096'::jsonb)
on conflict (key) do nothing;

-- get_platform_setting() — EXACT SIGNATURE:
--   get_platform_setting(p_key text, p_default jsonb) RETURNS jsonb
-- Returns the stored value for p_key, or p_default when the key has
-- no row. Other phases rely on this exact signature. SECURITY DEFINER
-- so send_message / send_spark_request (which any user calls) can
-- read the limits despite the table having no client policies. NO
-- admin check on purpose: the two seeded limits are not secrets, and
-- the user-facing RPCs must be able to read them. Deliberately NOT
-- granted to authenticated: only SECURITY DEFINER functions call it,
-- so a direct client call cannot enumerate future (possibly
-- sensitive) settings.
create or replace function public.get_platform_setting(p_key text, p_default jsonb)
returns jsonb
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select coalesce(
    (select value from public.platform_settings where key = p_key),
    p_default
  );
$$;

comment on function public.get_platform_setting(text, jsonb) is
  'Read one platform_settings row, or p_default when the key has no row. SECURITY DEFINER so the user-facing RPCs (send_message, send_spark_request) can read the limits. Not granted to clients — only SECURITY DEFINER functions call it.';

revoke all on function public.get_platform_setting(text, jsonb) from public;
-- No grant on purpose (see above).

-- ─── 5. admin_rate_log + check_admin_rate_limit() ───────────────────────────
-- Same pattern as message_rate_log / can_send_message (0003): a log
-- table plus a check function. 60 admin calls per rolling minute per
-- admin. Every admin RPC calls this after the is_admin check.
create table if not exists public.admin_rate_log (
  user_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists admin_rate_log_user_time_idx
  on public.admin_rate_log (user_id, created_at desc);

alter table public.admin_rate_log enable row level security;
-- No policies on purpose: default-deny. Only check_admin_rate_limit()
-- (SECURITY DEFINER) reads and writes it.

-- check_admin_rate_limit() — EXACT SIGNATURE:
--   check_admin_rate_limit(p_user uuid) RETURNS boolean
-- Returns false when the admin already made 60 calls in the last
-- minute (and writes nothing); otherwise logs this call and returns
-- true. Old rows are pruned on each call (same prune-on-call pattern
-- as verify_admin_recovery_code, 0032). The count-then-insert race
-- can let a burst a hair over the cap, exactly like can_send_message.
create or replace function public.check_admin_rate_limit(p_user uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user is null then
    return false;
  end if;

  delete from public.admin_rate_log
  where created_at < now() - interval '1 hour';

  if (
    select count(*)
    from public.admin_rate_log
    where user_id = p_user
      and created_at > now() - interval '1 minute'
  ) >= 60 then
    return false;
  end if;

  insert into public.admin_rate_log (user_id) values (p_user);
  return true;
end;
$$;

comment on function public.check_admin_rate_limit(uuid) is
  'Admin rate limit (Phase 2, 0039): 60 admin calls per rolling minute per admin. Returns false when over the cap (and logs nothing); otherwise logs the call and returns true. Called by every admin RPC after the is_admin check.';

revoke all on function public.check_admin_rate_limit(uuid) from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- ─── 6. admin_fresh_auth() — fresh sign-in within 10 minutes ───────────────
-- Sensitive admin actions (suspend, ban, unban, revoke sessions)
-- require a sign-in within the last 10 minutes, checked server-side
-- in the RPC — a stolen session alone cannot punish a user.
--
-- WHY THIS READS THREE SIGNALS INSTEAD OF ONE LITERAL CAST: the
-- obvious single expression, (auth.jwt() ->> 'auth_time')::timestamptz,
-- cannot be trusted as written. In the OIDC definition auth_time is
-- seconds since epoch (a NUMBER, not a timestamp string), so that
-- cast would raise; and GoTrue's access-token claims do not carry
-- auth_time as a timestamp at all — the freshness signal GoTrue DOES
-- mint is the per-method `amr` entry, whose `timestamp` is unix
-- seconds of when that method was last used, and which a token
-- refresh does NOT move (only a new sign-in / verify does). So this
-- helper accepts, in order:
--   1. auth_time, when present — as a numeric epoch (to_timestamp)
--      or as an ISO timestamp string (cast), whichever form it has.
--   2. An `amr` entry for method 'password' with a unix timestamp
--      inside the window. A password re-auth (signInWithPassword,
--      the account-service pattern) mints a fresh one.
--   3. The age of the current session row itself (auth.sessions,
--      matched by the JWT's session_id): a fresh sign-in creates a
--      new session, a token refresh does not. The read is wrapped so
--      a missing table/column or a permission problem fails closed
--      instead of raising.
-- Anything else — no signal at all — returns false. Fail closed.
-- This is NOT MFA and is never described as such (plan §4.2): it is
-- an additional control on top of MFA, and it is the check the UI's
-- password re-auth step satisfies.
create or replace function public.admin_fresh_auth()
returns boolean
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_auth_time_text text := auth.jwt() ->> 'auth_time';
  v_auth_time timestamptz := null;
  v_session_created timestamptz := null;
begin
  -- 1. auth_time, in either form.
  if v_auth_time_text is not null then
    if v_auth_time_text ~ '^[0-9]+(\.[0-9]+)?$' then
      v_auth_time := to_timestamp(v_auth_time_text::double precision);
    else
      begin
        v_auth_time := v_auth_time_text::timestamptz;
      exception when others then
        v_auth_time := null;
      end;
    end if;
  end if;
  if v_auth_time is not null and v_auth_time > now() - interval '10 minutes' then
    return true;
  end if;

  -- 2. amr password entry with a unix timestamp inside the window.
  if exists (
    select 1
    from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]'::jsonb)) as e
    where jsonb_typeof(e) = 'object'
      and (e ->> 'method') = 'password'
      and (e ->> 'timestamp') ~ '^[0-9]+$'
      and (e ->> 'timestamp')::bigint >= extract(epoch from now())::bigint - 600
  ) then
    return true;
  end if;

  -- 3. The current session row's own age.
  begin
    select s.created_at into v_session_created
    from auth.sessions s
    where s.id = (auth.jwt() ->> 'session_id')::uuid
      and s.user_id = auth.uid();
  exception when others then
    v_session_created := null;
  end;

  if v_session_created is not null and v_session_created > now() - interval '10 minutes' then
    return true;
  end if;

  return false;
end;
$$;

comment on function public.admin_fresh_auth() is
  'True when the caller signed in (password) within the last 10 minutes, read from auth_time, the amr password timestamp, or the current session row — whichever signal the token carries. Fail closed: no signal means false. Used by the sensitive admin RPCs; NOT MFA, only an extra control on top of it.';

revoke all on function public.admin_fresh_auth() from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- ─── 7. notifications type CHECK — add the admin + Phase 3–5 types ─────────
-- 0006 created the CHECK inline with no name, so Postgres named it
-- notifications_type_check. The drop below is written defensively:
-- it finds whichever CHECK constraint on notifications mentions the
-- type column, so the migration still works if the name differs.
do $$
declare
  v_con text;
begin
  select conname into v_con
  from pg_constraint
  where conrelid = 'public.notifications'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) like '%(type%'
  limit 1;
  if v_con is not null then
    execute format('alter table public.notifications drop constraint %I', v_con);
  end if;
end $$;

alter table public.notifications
  add constraint notifications_type_check
  check (type in (
    'message', 'spark_request', 'spark_accepted', 'mention',
    'missed_call',
    'warning', 'report_update', 'verification_update', 'appeal_update',
    'account_status'
  ));

-- ─── 8. Shared guard for the admin RPCs ─────────────────────────────────────
-- Every admin RPC below opens with the same two lines (written out in
-- each function — SQL has no "before" hook, so the check is repeated
-- verbatim rather than hidden):
--   v_caller := auth.uid();
--   if v_caller is null or not public.is_admin(v_caller) then
--     return <not_admin envelope>;
--   end if;
--   if not public.check_admin_rate_limit(v_caller) then
--     return <rate_limited envelope>;
--   end if;
-- is_admin() is called with an EXPLICIT uuid argument (0032's
-- is_admin takes p_user; the middleware passes user.id explicitly
-- for the same reason — the auth.uid() default can be null on a
-- fresh sign-in). A refusal returns a jsonb envelope, never a raise,
-- so the caller gets a clear error and no stack trace.
--
-- Timezone helper: admin_home_counts / admin_signups_by_day take a
-- p_tz parameter and state it in the UI (Africa/Lagos). An unknown
-- timezone name falls back to Africa/Lagos instead of raising.
create or replace function public.admin_valid_tz(p_tz text)
returns text
language sql
stable
set search_path = public, pg_temp
as $$
  select case
    when p_tz is not null and exists (select 1 from pg_timezone_names where name = p_tz)
      then p_tz
    else 'Africa/Lagos'
  end;
$$;

revoke all on function public.admin_valid_tz(text) from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- Server-observed activity (plan §2.1 definition — NEVER presence /
-- last_seen_at, which is client-asserted): a user counts as active on
-- a day when they sent a message, started a call, sent a Spark
-- Request, or responded to one (accepted / declined). Internal helper
-- for admin_home_counts and admin_signups_by_day; SECURITY DEFINER so
-- it can see every user's actions despite messages RLS.
create or replace function public.admin_active_actions(p_tz text)
returns table (user_id uuid, action_day date)
language sql
security definer
stable
set search_path = public, pg_temp
as $$
  select sender_id, (created_at at time zone p_tz)::date
  from public.messages
  union
  select caller_id, (started_at at time zone p_tz)::date
  from public.calls
  union
  select sender_id, (created_at at time zone p_tz)::date
  from public.spark_requests
  union
  select receiver_id, (updated_at at time zone p_tz)::date
  from public.spark_requests
  where status in ('accepted', 'declined')
$$;

revoke all on function public.admin_active_actions(text) from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- ─── 9. Admin read RPCs ─────────────────────────────────────────────────────
-- All return a jsonb envelope. All begin with the is_admin (explicit
-- uuid) check, then check_admin_rate_limit, and fail closed.
-- None returns per-user data on the Overview screen, date_of_birth,
-- email, tokens, or message content.

-- admin_home_counts(p_tz text): one row of platform totals.
-- Windows are ROLLING (week = last 7 days, month = last 30 days, in
-- the given timezone) — stated in the UI next to the numbers.
-- Deliberately NO pending-verification / pending-report / critical
-- counts: those tables do not exist yet. Phase 5 redefines this
-- function in 0043 to add them.
create or replace function public.admin_home_counts(p_tz text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_tz text := public.admin_valid_tz(p_tz);
  v_today date := (now() at time zone v_tz)::date;
  v_week_ago date := v_today - 6;
  v_month_ago date := v_today - 29;
  v_accepted integer;
  v_declined integer;
  v_missed integer;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  select count(*) filter (where status = 'accepted'),
         count(*) filter (where status = 'declined'),
         count(*) filter (where status = 'missed')
    into v_accepted, v_declined, v_missed
  from public.calls;

  return jsonb_build_object(
    'ok', true,
    'total_users', (select count(*) from public.profiles),
    'new_today', (select count(*) from public.profiles where (created_at at time zone v_tz)::date = v_today),
    'new_week', (select count(*) from public.profiles where (created_at at time zone v_tz)::date >= v_week_ago),
    'new_month', (select count(*) from public.profiles where (created_at at time zone v_tz)::date >= v_month_ago),
    'messages_total', (select count(*) from public.messages),
    'messages_today', (select count(*) from public.messages where (created_at at time zone v_tz)::date = v_today),
    'calls_total', (select count(*) from public.calls),
    'calls_today', (select count(*) from public.calls where (started_at at time zone v_tz)::date = v_today),
    'calls_answered_rate', case
      when (v_accepted + v_declined + v_missed) = 0 then null
      else round(v_accepted::numeric / (v_accepted + v_declined + v_missed), 4)
    end,
    'dau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day = v_today),
    'wau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day >= v_week_ago),
    'mau', (select count(distinct user_id) from public.admin_active_actions(v_tz) where action_day >= v_month_ago),
    'suspended_count', (select count(*) from public.profiles where account_status = 'suspended'),
    'banned_count', (select count(*) from public.profiles where account_status = 'banned'),
    'storage_bytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id in ('chat-media', 'avatars'))
  );
end;
$$;

comment on function public.admin_home_counts(text) is
  'Overview counts (Phase 2, 0039). One row: totals, new users today / last 7 days / last 30 days (rolling, in p_tz), messages, calls + answered rate (accepted / (accepted+declined+missed)), DAU/WAU/MAU by server-observed action only, suspended/banned counts, storage bytes. No pending-verification/report/critical counts — those tables do not exist yet (Phase 5 adds them in 0043). No per-user data, no message content.';

revoke all on function public.admin_home_counts(text) from public;
grant execute on function public.admin_home_counts(text) to authenticated;

-- admin_signups_by_day(p_days int, p_tz text): one row per day for the
-- last p_days days (p_days clamped to 1..90), oldest first: the day,
-- signups that day, and users active that day (same server-observed
-- definition as admin_home_counts).
create or replace function public.admin_signups_by_day(p_days int, p_tz text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_tz text := public.admin_valid_tz(p_tz);
  v_days integer := least(greatest(coalesce(p_days, 30), 1), 90);
  v_today date := (now() at time zone v_tz)::date;
  v_rows jsonb;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'day', d.day,
      'signups', d.signups,
      'active_users', d.active_users
    ) order by d.day
  ), '[]'::jsonb)
  into v_rows
  from (
    select
      gs.day,
      (select count(*) from public.profiles p where (p.created_at at time zone v_tz)::date = gs.day) as signups,
      (select count(distinct user_id) from public.admin_active_actions(v_tz) a where a.action_day = gs.day) as active_users
    from (select (d)::date as day
          from generate_series(v_today - (v_days - 1), v_today, interval '1 day') as d) gs
  ) d;

  return jsonb_build_object('ok', true, 'days', v_rows);
end;
$$;

comment on function public.admin_signups_by_day(int, text) is
  'Daily signups + daily active users for the last p_days days (clamped to 1..90), oldest first, in p_tz. Active = server-observed action that day (message sent, call started, Spark Request sent/responded) — never presence.';

revoke all on function public.admin_signups_by_day(int, text) from public;
grant execute on function public.admin_signups_by_day(int, text) to authenticated;

-- admin_storage_stats(): platform storage from storage.objects —
-- total bytes + file count in chat-media + avatars, split per bucket,
-- and the largest chats by bytes (chat ids only, no content, no file
-- names, no owners). Bandwidth is NOT measured here: it lives in the
-- Vercel / Supabase dashboards, and the UI says so instead of
-- inventing a number.
create or replace function public.admin_storage_stats()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_largest jsonb;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object('chat_id', c.chat_id, 'bytes', c.bytes, 'files', c.files)
    order by c.bytes desc
  ), '[]'::jsonb)
  into v_largest
  from (
    select split_part(o.name, '/', 1) as chat_id,
           coalesce(sum((o.metadata ->> 'size')::bigint), 0) as bytes,
           count(*) as files
    from storage.objects o
    where o.bucket_id = 'chat-media'
    group by split_part(o.name, '/', 1)
    order by bytes desc
    limit 10
  ) c;

  return jsonb_build_object(
    'ok', true,
    'total_bytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id in ('chat-media', 'avatars')),
    'file_count', (select count(*) from storage.objects o where o.bucket_id in ('chat-media', 'avatars')),
    'chat_media_bytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'chat-media'),
    'chat_media_files', (select count(*) from storage.objects o where o.bucket_id = 'chat-media'),
    'avatars_bytes', (select coalesce(sum((o.metadata ->> 'size')::bigint), 0) from storage.objects o where o.bucket_id = 'avatars'),
    'avatars_files', (select count(*) from storage.objects o where o.bucket_id = 'avatars'),
    'largest_chats', v_largest
  );
end;
$$;

comment on function public.admin_storage_stats() is
  'Platform storage (Phase 2, 0039): total bytes + file count in chat-media + avatars, per-bucket split, largest chats by bytes (ids only). No file contents, no paths beyond the chat id.';

revoke all on function public.admin_storage_stats() from public;
grant execute on function public.admin_storage_stats() to authenticated;

-- admin_health_check(): genuine checks only. Runs select 1 and a
-- light profiles count, times each, and returns the CURRENT timings
-- only. There is no timing log, so no p95 history is returned and
-- none is invented. Realtime health and API-error counts cannot be
-- measured from inside the app — the UI shows them as unavailable.
create or replace function public.admin_health_check()
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_t0 timestamptz;
  v_select_ms numeric;
  v_count_ms numeric;
  v_n bigint;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  v_t0 := clock_timestamp();
  perform 1;
  v_select_ms := round(extract(epoch from (clock_timestamp() - v_t0)) * 1000, 2);

  v_t0 := clock_timestamp();
  select count(*) into v_n from public.profiles;
  v_count_ms := round(extract(epoch from (clock_timestamp() - v_t0)) * 1000, 2);

  return jsonb_build_object(
    'ok', true,
    'db_ok', true,
    'select_1_ms', v_select_ms,
    'profiles_count_ms', v_count_ms,
    'checked_at', now()
  );
end;
$$;

comment on function public.admin_health_check() is
  'System health (Phase 2, 0039): select 1 + a light profiles count, with the current timings only. db_ok is true when both checks ran. No p95 history — none exists to report.';

revoke all on function public.admin_health_check() from public;
grant execute on function public.admin_health_check() to authenticated;

-- admin_list_users(p_query text, p_status text, p_cursor timestamptz,
-- p_limit int): paged user list, newest first (limit clamped to
-- 1..50). Search is by name / username with the ESCAPED ilike pattern
-- from 0018 (backslash escapes %, _ and itself, so a search for
-- "100%" finds the literal text, never a wildcard). Never returns
-- date_of_birth, email, tokens or message content. Spark points are
-- unbuilt, so spark_points is always null and the UI shows
-- "Unavailable". next_cursor is the created_at of the last row, or
-- null when there is no next page.
create or replace function public.admin_list_users(
  p_query text,
  p_status text,
  p_cursor timestamptz,
  p_limit int
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 50);
  v_pattern text := null;
  v_users jsonb;
  v_next_cursor timestamptz := null;
  v_fetched integer;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  if p_query is not null and btrim(p_query) <> '' then
    -- Escape the LIKE wildcards first (0018 pattern, server-side
    -- form): backslash, then %, then _ — so user input is literal.
    v_pattern := '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', u.id,
      'username', u.username,
      'full_name', u.full_name,
      'avatar_url', u.avatar_url,
      'created_at', u.created_at,
      'account_status', u.account_status,
      'badges', u.badges,
      'is_premium', u.is_premium,
      'last_activity', u.last_activity,
      'spark_points', null
    ) order by u.created_at desc, u.id desc
  ), '[]'::jsonb),
  count(*)
  into v_users, v_fetched
  from (
    select
      p.id, p.username, p.full_name, p.avatar_url, p.created_at,
      p.account_status, p.is_premium,
      (select coalesce(jsonb_agg(ub.badge_id), '[]'::jsonb)
       from public.user_badges ub
       where ub.user_id = p.id and ub.revoked_at is null) as badges,
      greatest(
        (select max(m.created_at) from public.messages m where m.sender_id = p.id),
        (select max(c.started_at) from public.calls c where c.caller_id = p.id),
        (select max(sr.created_at) from public.spark_requests sr where sr.sender_id = p.id),
        (select max(sr.updated_at) from public.spark_requests sr where sr.receiver_id = p.id and sr.status in ('accepted', 'declined'))
      ) as last_activity
    from public.profiles p
    where (v_pattern is null
           or p.username ilike v_pattern escape '\'
           or p.full_name ilike v_pattern escape '\')
      and (p_status is null or p_status = 'all'
           or p.account_status = p_status)
      and (p_cursor is null or p.created_at < p_cursor)
    order by p.created_at desc, p.id desc
    limit v_limit + 1
  ) u;

  if v_fetched > v_limit then
    -- One extra row was fetched: drop it and page from the last kept row.
    v_users := (select jsonb_agg(v) from (select v from jsonb_array_elements(v_users) with ordinality as e(v, n) where n <= v_limit) s);
    select (elem ->> 'created_at')::timestamptz into v_next_cursor
    from jsonb_array_elements(v_users) with ordinality as e(elem, n)
    order by n desc limit 1;
  end if;

  return jsonb_build_object('ok', true, 'users', v_users, 'next_cursor', v_next_cursor);
end;
$$;

comment on function public.admin_list_users(text, text, timestamptz, int) is
  'Paged user list (Phase 2, 0039). Search by name/username with escaped ilike; status filter active/suspended/banned (anything else = all); cursor paging, limit clamped to 50. Returns id, username, full_name, avatar_url, created_at, account_status, badges held, is_premium, last server-observed activity, and spark_points null (points unbuilt — the UI shows Unavailable). Never DOB, email, tokens, or message content.';

revoke all on function public.admin_list_users(text, text, timestamptz, int) from public;
grant execute on function public.admin_list_users(text, text, timestamptz, int) to authenticated;

-- admin_user_detail_json(p_user_id uuid): INTERNAL builder for the
-- user-detail object shared by admin_get_user and
-- admin_search_user_by_email, so both return exactly the same fields.
-- No auth checks here — the callers check first. NOT granted to any
-- client role: only SECURITY DEFINER functions call it.
create or replace function public.admin_user_detail_json(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_row public.profiles;
  v_warnings jsonb;
  v_events jsonb;
begin
  select * into v_row from public.profiles where id = p_user_id;
  if not found then
    return null;
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', w.id,
      'reason', w.reason,
      'warned_by', w.warned_by,
      'warned_by_username', wp.username,
      'created_at', w.created_at,
      'acknowledged_at', w.acknowledged_at
    ) order by w.created_at desc
  ), '[]'::jsonb)
  into v_warnings
  from public.user_warnings w
  left join public.profiles wp on wp.id = w.warned_by
  where w.user_id = p_user_id;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', se.id,
      'event_type', se.event_type,
      'details', se.details,
      'created_at', se.created_at
    ) order by se.created_at desc
  ), '[]'::jsonb)
  into v_events
  from (
    select id, event_type, details, created_at
    from public.security_events
    where user_id = p_user_id
    order by created_at desc
    limit 20
  ) se;

  return jsonb_build_object(
    'id', v_row.id,
    'username', v_row.username,
    'full_name', v_row.full_name,
    'avatar_url', v_row.avatar_url,
    'bio', v_row.bio,
    'location', v_row.location,
    'created_at', v_row.created_at,
    'account_status', v_row.account_status,
    'status_reason', v_row.status_reason,
    'status_changed_at', v_row.status_changed_at,
    'is_verified', v_row.is_verified,
    'is_premium', v_row.is_premium,
    'spark_points', null,
    'chats_count', (select count(*) from public.chat_members where user_id = p_user_id),
    'messages_sent', (select count(*) from public.messages where sender_id = p_user_id),
    'calls_count', (select count(*) from public.calls where caller_id = p_user_id or callee_id = p_user_id),
    'warnings', v_warnings,
    'security_events', v_events
  );
end;
$$;

comment on function public.admin_user_detail_json(uuid) is
  'INTERNAL detail builder (Phase 2, 0039) shared by admin_get_user and admin_search_user_by_email. Public profile + status + counts (chats, messages sent, calls) + warnings + security events (last 20). Spark points null (unbuilt). Never DOB, email, tokens, or message content. Not granted to clients.';

revoke all on function public.admin_user_detail_json(uuid) from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- admin_get_user(p_user_id uuid): one user's detail (see
-- admin_user_detail_json for the fields). Report history is NOT
-- here — Phase 4's admin_get_user_reports (0041) returns it and the
-- detail page calls that separately.
create or replace function public.admin_get_user(p_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_detail jsonb;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  v_detail := public.admin_user_detail_json(p_user_id);
  if v_detail is null then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  return jsonb_build_object('ok', true, 'user', v_detail);
end;
$$;

comment on function public.admin_get_user(uuid) is
  'One user''s detail for the admin (Phase 2, 0039): public profile + status + counts + warnings + security events (last 20). Never DOB, email, tokens, or message content. Report history comes from Phase 4 admin_get_user_reports, not from here.';

revoke all on function public.admin_get_user(uuid) from public;
grant execute on function public.admin_get_user(uuid) to authenticated;

-- admin_search_user_by_email(p_email text): exact match only — never
-- a browse or a partial match. Joins auth.users (SECURITY DEFINER),
-- so email never leaves the database except as this one row. EVERY
-- call writes an admin_actions row (action 'email_search'), found or
-- not — looking a user up by email is itself audited. Owner only in
-- practice (v1 has only the owner role).
create or replace function public.admin_search_user_by_email(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_target uuid;
  v_detail jsonb;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  if p_email is null or btrim(p_email) = '' then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_email', 'message', 'Enter an email address.');
  end if;

  -- Exact match only: full equality against auth.users, never LIKE.
  select au.id into v_target
  from auth.users au
  where au.email = btrim(p_email)
  limit 1;

  -- Audit the lookup itself, whether or not it found anyone.
  perform public.log_admin_action(
    v_caller, 'email_search', v_target, null, null, null, null
  );

  if v_target is null then
    return jsonb_build_object('ok', true, 'user', null);
  end if;

  v_detail := public.admin_user_detail_json(v_target);
  return jsonb_build_object('ok', true, 'user', v_detail);
end;
$$;

comment on function public.admin_search_user_by_email(text) is
  'Find one user by exact email match (Phase 2, 0039). Joins auth.users as SECURITY DEFINER; returns the same fields as admin_get_user, or null. EVERY call writes an admin_actions row (email_search), found or not.';

revoke all on function public.admin_search_user_by_email(text) from public;
grant execute on function public.admin_search_user_by_email(text) to authenticated;

-- ─── 10. Admin action RPCs ──────────────────────────────────────────────────
-- All return a jsonb envelope and write an admin_actions row
-- server-side through log_admin_action(). Warn needs no re-auth (it
-- changes no permission). Suspend, ban, unban and session revoke
-- require a fresh sign-in (admin_fresh_auth(), 10 minutes) AND are
-- owner-only in v1 (only the owner role is active — the is_admin
-- check is the gate, and no other role exists yet).
-- Every action needs a reason (1..1000 chars): an action without a
-- reason is unauditable.

-- Shared reason check, written out in each function (SQL has no
-- shared validation helper for this shape — the check is three lines
-- and identical everywhere, so it stays visible at the top of each
-- action rather than hidden behind another function).

-- admin_warn_user(p_user_id uuid, p_reason text): inserts a
-- user_warnings row + a notifications row (type 'warning') for the
-- user + an audit row. Returns the warning id. A warning changes no
-- permission — the user can still send, call and request afterwards.
create or replace function public.admin_warn_user(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_warning_id uuid;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;

  if v_reason = '' or char_length(v_reason) > 1000 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_reason', 'message', 'Give a reason for the warning.');
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  insert into public.user_warnings (user_id, warned_by, reason)
  values (p_user_id, v_caller, v_reason)
  returning id into v_warning_id;

  insert into public.notifications (user_id, type, title, body)
  values (p_user_id, 'warning', 'Account warning', v_reason);

  perform public.log_admin_action(
    v_caller, 'warn', p_user_id, null, v_reason, null,
    jsonb_build_object('warning_id', v_warning_id)
  );

  return jsonb_build_object('ok', true, 'warning_id', v_warning_id);
end;
$$;

comment on function public.admin_warn_user(uuid, text) is
  'Warn a user (Phase 2, 0039): warning row + in-app notification (type warning) + audit row. Returns the warning id. Changes no permission.';

revoke all on function public.admin_warn_user(uuid, text) from public;
grant execute on function public.admin_warn_user(uuid, text) to authenticated;

-- admin_suspend_user(p_user_id uuid, p_reason text): sets
-- account_status = 'suspended' + reason + changed fields + audit row
-- + a notification (type 'account_status'). Re-auth required.
-- A suspended user can log in and read chats but cannot send, call
-- or request (enforced by the redefined RPCs in §11).
create or replace function public.admin_suspend_user(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old_status text;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;
  if not public.admin_fresh_auth() then
    return jsonb_build_object('ok', false, 'error_code', 'reauth_required', 'message', 'Sign in again to confirm this action.');
  end if;

  if v_reason = '' or char_length(v_reason) > 1000 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_reason', 'message', 'Give a reason for the suspension.');
  end if;

  select account_status into v_old_status from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  update public.profiles
  set account_status = 'suspended',
      status_reason = v_reason,
      status_changed_at = now(),
      status_changed_by = v_caller
  where id = p_user_id;

  insert into public.notifications (user_id, type, title, body)
  values (p_user_id, 'account_status', 'Account suspended', v_reason);

  perform public.log_admin_action(
    v_caller, 'suspend', p_user_id, null, v_reason,
    jsonb_build_object('account_status', v_old_status),
    jsonb_build_object('account_status', 'suspended')
  );

  return jsonb_build_object('ok', true, 'account_status', 'suspended');
end;
$$;

comment on function public.admin_suspend_user(uuid, text) is
  'Suspend a user (Phase 2, 0039). Re-auth required. The user keeps read access but cannot send, call or request. Audit row + account_status notification.';

revoke all on function public.admin_suspend_user(uuid, text) from public;
grant execute on function public.admin_suspend_user(uuid, text) to authenticated;

-- admin_ban_user(p_user_id uuid, p_reason text): sets
-- account_status = 'banned' + audit row + notification + sets
-- revoked_at on ALL the target's user_sessions rows, so the ban
-- invalidates their sessions at once (the middleware T5 check then
-- refuses those sessions, and a fresh login is refused by the
-- middleware ban check). Re-auth required. No data is deleted.
create or replace function public.admin_ban_user(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old_status text;
  v_revoked integer;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;
  if not public.admin_fresh_auth() then
    return jsonb_build_object('ok', false, 'error_code', 'reauth_required', 'message', 'Sign in again to confirm this action.');
  end if;

  if v_reason = '' or char_length(v_reason) > 1000 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_reason', 'message', 'Give a reason for the ban.');
  end if;

  select account_status into v_old_status from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  update public.profiles
  set account_status = 'banned',
      status_reason = v_reason,
      status_changed_at = now(),
      status_changed_by = v_caller
  where id = p_user_id;

  update public.user_sessions
  set revoked_at = now()
  where user_id = p_user_id and revoked_at is null;
  get diagnostics v_revoked = row_count;

  insert into public.notifications (user_id, type, title, body)
  values (p_user_id, 'account_status', 'Account banned', v_reason);

  perform public.log_admin_action(
    v_caller, 'ban', p_user_id, null, v_reason,
    jsonb_build_object('account_status', v_old_status),
    jsonb_build_object('account_status', 'banned', 'sessions_revoked', v_revoked)
  );

  return jsonb_build_object('ok', true, 'account_status', 'banned', 'sessions_revoked', v_revoked);
end;
$$;

comment on function public.admin_ban_user(uuid, text) is
  'Ban a user (Phase 2, 0039). Re-auth required. Revokes ALL of the target''s sessions at ban time; no data is deleted. Audit row + account_status notification.';

revoke all on function public.admin_ban_user(uuid, text) from public;
grant execute on function public.admin_ban_user(uuid, text) to authenticated;

-- admin_unban_user(p_user_id uuid, p_reason text): sets
-- account_status = 'active' + audit row + notification. Re-auth
-- required. (Unbanning from 'suspended' works the same way — one
-- reverse action for both states.)
create or replace function public.admin_unban_user(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_old_status text;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;
  if not public.admin_fresh_auth() then
    return jsonb_build_object('ok', false, 'error_code', 'reauth_required', 'message', 'Sign in again to confirm this action.');
  end if;

  if v_reason = '' or char_length(v_reason) > 1000 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_reason', 'message', 'Give a reason for lifting the ban.');
  end if;

  select account_status into v_old_status from public.profiles where id = p_user_id;
  if not found then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  update public.profiles
  set account_status = 'active',
      status_reason = v_reason,
      status_changed_at = now(),
      status_changed_by = v_caller
  where id = p_user_id;

  insert into public.notifications (user_id, type, title, body)
  values (p_user_id, 'account_status', 'Account restored', v_reason);

  perform public.log_admin_action(
    v_caller, 'unban', p_user_id, null, v_reason,
    jsonb_build_object('account_status', v_old_status),
    jsonb_build_object('account_status', 'active')
  );

  return jsonb_build_object('ok', true, 'account_status', 'active');
end;
$$;

comment on function public.admin_unban_user(uuid, text) is
  'Lift a ban / suspension (Phase 2, 0039). Re-auth required. Sets account_status back to active. Audit row + account_status notification.';

revoke all on function public.admin_unban_user(uuid, text) from public;
grant execute on function public.admin_unban_user(uuid, text) to authenticated;

-- admin_revoke_user_sessions(p_user_id uuid, p_reason text): sets
-- revoked_at on the target's sessions, returns the count revoked,
-- writes an audit row. Re-auth required. Never returns token hashes
-- or tokens — only the count.
create or replace function public.admin_revoke_user_sessions(p_user_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  v_revoked integer;
begin
  if v_caller is null or not public.is_admin(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'not_admin', 'message', 'Admin access required.');
  end if;
  if not public.check_admin_rate_limit(v_caller) then
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Too many admin actions — please slow down.');
  end if;
  if not public.admin_fresh_auth() then
    return jsonb_build_object('ok', false, 'error_code', 'reauth_required', 'message', 'Sign in again to confirm this action.');
  end if;

  if v_reason = '' or char_length(v_reason) > 1000 then
    return jsonb_build_object('ok', false, 'error_code', 'invalid_reason', 'message', 'Give a reason for revoking the sessions.');
  end if;
  if not exists (select 1 from public.profiles where id = p_user_id) then
    return jsonb_build_object('ok', false, 'error_code', 'no_such_user', 'message', 'No such user.');
  end if;

  update public.user_sessions
  set revoked_at = now()
  where user_id = p_user_id and revoked_at is null;
  get diagnostics v_revoked = row_count;

  perform public.log_admin_action(
    v_caller, 'session_revoke', p_user_id, null, v_reason, null,
    jsonb_build_object('sessions_revoked', v_revoked)
  );

  return jsonb_build_object('ok', true, 'sessions_revoked', v_revoked);
end;
$$;

comment on function public.admin_revoke_user_sessions(uuid, text) is
  'Revoke all of a user''s sessions (Phase 2, 0039). Re-auth required. Returns only the count revoked — never token hashes or tokens. Audit row.';

revoke all on function public.admin_revoke_user_sessions(uuid, text) from public;
grant execute on function public.admin_revoke_user_sessions(uuid, text) to authenticated;

-- ─── 11. Enforcement in the user-facing RPCs ────────────────────────────────
-- The three RPCs below are redefined with their FULL current bodies
-- carried forward and only the new checks added — nothing else moves:
--   • send_message: 0038 body (H1 Spark check, H2 block check, ledger
--     media check, same-chat reply check, envelope refusals).
--   • start_call: 0025 body (envelope refusals).
--   • send_spark_request: 0025 body (envelope refusals).
-- Signatures and return types are UNCHANGED, so no DROP FUNCTION is
-- needed (CREATE OR REPLACE suffices — the brief's rule: drop first
-- only when the signature changes). Grants are re-applied anyway, per
-- repo pattern.
--
-- NEW CHECK (all three): the CALLER's account_status. A suspended or
-- banned user is refused with an envelope error (same style as the
-- existing refusals, logged the same way). Suspended users can still
-- log in and read — they just cannot send, call or request.
--
-- SETTINGS WIRING (the two hardcoded limits become settings reads):
--   • send_message reads the max chars via
--     get_platform_setting('message_max_chars', '4096'::jsonb).
--   • send_spark_request reads the weekly limit via
--     get_platform_setting('spark_request_weekly_limit', '100'::jsonb).
-- Both parse defensively: a non-numeric stored value falls back to
-- the seeded default instead of raising.

-- ─── 11a. send_message — 0038 body + status check + settings limit ─────────
create or replace function public.send_message(
  p_chat_id uuid,
  p_content text,
  p_content_type text default 'text',
  p_media_path text default null,
  p_reply_to_id uuid default null
)
returns jsonb as $$
declare
  v_message_id uuid;
  v_mime text;
  v_other_id uuid;
  v_status text;
  v_max_chars integer;
  v_raw jsonb;
begin
  -- Phase 2 (0039): a suspended or banned caller cannot send.
  select account_status into v_status from public.profiles where id = auth.uid();
  if v_status = 'suspended' then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'account_suspended', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_suspended', 'message', 'Your account is suspended and cannot send messages.');
  end if;
  if v_status = 'banned' then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'account_banned', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_banned', 'message', 'Your account is banned and cannot send messages.');
  end if;

  if not public.is_chat_member(p_chat_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'not_member', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'not_a_member', 'message', 'Not a member of this chat');
  end if;

  -- The other member of this chat, if there is one. A self-chat has
  -- no other member (v_other_id stays null) and is exempt from the
  -- two checks below — it rests on no Spark Request and no block.
  select user_id into v_other_id
  from public.chat_members
  where chat_id = p_chat_id
    and user_id <> auth.uid()
  limit 1;

  -- H2 (0035): a blocked user cannot message you.
  if v_other_id is not null and public.is_blocked_by(v_other_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'blocked_by_other_member', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to message this user');
  end if;

  -- H1 (0034) defence in depth: a message needs an accepted Spark
  -- Request with the other member.
  if v_other_id is not null and not public.has_accepted_spark(v_other_id) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'no_accepted_spark', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'no_accepted_spark', 'message', 'Send a Spark Request first to message this user');
  end if;

  if not public.can_send_message() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'message_rate_limit', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  -- T15: a reply must quote a message in THIS chat. A NULL
  -- reply_to_id stays allowed (not a reply). Without this, a message
  -- could quote a message from a different chat the sender also
  -- belongs to.
  if p_reply_to_id is not null and not exists (
    select 1 from public.messages
    where id = p_reply_to_id
      and chat_id = p_chat_id
  ) then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'reply_cross_chat', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'reply_cross_chat', 'message', 'Reply target is not a message in this chat');
  end if;

  -- Phase 2 (0039): the max length is read from platform_settings
  -- (seed 4096, the Telegram standard) instead of hardcoded. A
  -- non-numeric stored value falls back to 4096.
  v_raw := public.get_platform_setting('message_max_chars', '4096'::jsonb);
  v_max_chars := case when (v_raw::text) ~ '^[0-9]+$' then (v_raw::text)::int else 4096 end;
  if v_max_chars < 1 then
    v_max_chars := 4096;
  end if;

  if p_content is not null and char_length(p_content) > v_max_chars then
    perform public.log_security_event('send_blocked',
      jsonb_build_object('reason', 'message_too_long', 'chat_id', p_chat_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'message_too_long', 'message', 'Message too long — maximum ' || v_max_chars || ' characters');
  end if;

  -- T9: a media_path must belong to this chat, exist, and be yours.
  if p_media_path is not null then
    if p_content_type = 'text' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'text_with_media', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'text_with_media', 'message', 'Text messages cannot carry a media file');
    end if;

    if split_part(p_media_path, '/', 1) <> p_chat_id::text then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_chat', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_wrong_chat', 'message', 'media_path does not belong to this chat');
    end if;

    -- H5 (0038): ownership comes from the upload ledger, not
    -- storage.objects.owner. The route stores via the service role
    -- (the only writer), and service-role uploads carry no user
    -- owner — so a ledger row for THIS user, THIS chat, THIS path is
    -- the proof the file is theirs. A file with no ledger row (a
    -- direct upload from before this migration, or a forged path)
    -- cannot be attached.
    if not exists (
      select 1 from public.upload_ledger l
      where l.path = p_media_path
        and l.user_id = auth.uid()
        and l.chat_id = p_chat_id
    ) then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_found', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_found', 'message', 'media_path does not exist or was not uploaded by you');
    end if;

    -- The file must still exist in Storage, and its stored MIME
    -- (set by the route to the sniffed type) must match the kind.
    select o.metadata ->> 'mimetype' into v_mime
    from storage.objects o
    where o.bucket_id = 'chat-media'
      and o.name = p_media_path;

    if v_mime is null then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_found', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_found', 'message', 'media_path does not exist or was not uploaded by you');
    end if;

    if p_content_type = 'image' and v_mime not like 'image/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_image', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_image', 'message', 'media_path is not an image');
    end if;

    if p_content_type = 'voice' and v_mime not like 'audio/%' then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_not_audio', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_not_audio', 'message', 'media_path is not audio');
    end if;

    if p_content_type = 'file' and (v_mime like 'image/%' or v_mime like 'audio/%') then
      perform public.log_security_event('send_blocked',
        jsonb_build_object('reason', 'media_path_wrong_kind', 'chat_id', p_chat_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'media_path_wrong_kind', 'message', 'media_path is an image or audio file, not a document');
    end if;
  end if;

  insert into public.messages (chat_id, sender_id, content, ciphertext, iv, content_type, media_path, reply_to_id)
  values (p_chat_id, auth.uid(), p_content, null, null, p_content_type, p_media_path, p_reply_to_id)
  returning id into v_message_id;

  insert into public.message_rate_log (user_id) values (auth.uid());

  update public.chats set last_message_at = now() where id = p_chat_id;

  return jsonb_build_object('ok', true, 'message_id', v_message_id);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_message(uuid, text, text, text, uuid) to authenticated;

-- New error codes added by this migration (the client throws the
-- envelope's message for any refusal, so no client change is needed):
--   account_suspended — 'Your account is suspended and cannot send messages.'
--   account_banned    — 'Your account is banned and cannot send messages.'

-- ─── 11b. start_call — 0025 body + status check ─────────────────────────────
create or replace function public.start_call(
  p_callee_id uuid,
  p_call_type text
)
returns jsonb as $$
declare
  v_call public.calls;
  v_status text;
begin
  -- Phase 2 (0039): a suspended or banned caller cannot call.
  select account_status into v_status from public.profiles where id = auth.uid();
  if v_status = 'suspended' then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'account_suspended', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_suspended', 'message', 'Your account is suspended and cannot make calls.');
  end if;
  if v_status = 'banned' then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'account_banned', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_banned', 'message', 'Your account is banned and cannot make calls.');
  end if;

  if p_callee_id = auth.uid() then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'self_call'));
    return jsonb_build_object('ok', false, 'error_code', 'self_call', 'message', 'Cannot call yourself');
  end if;

  if p_call_type not in ('voice', 'video') then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'invalid_call_type'));
    return jsonb_build_object('ok', false, 'error_code', 'invalid_call_type', 'message', 'Invalid call type');
  end if;

  if public.is_blocked_by(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'blocked_by_callee', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to call this user');
  end if;

  if not public.has_accepted_spark(p_callee_id) then
    perform public.log_security_event('call_refused',
      jsonb_build_object('reason', 'no_accepted_spark', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'no_accepted_spark', 'message', 'Send a Spark Request first to call this user');
  end if;

  if not public.can_start_call() then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'call_rate_limit', 'callee_id', p_callee_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  insert into public.calls (caller_id, callee_id, call_type, status)
  values (auth.uid(), p_callee_id, p_call_type, 'ringing')
  returning * into v_call;

  insert into public.call_rate_log (user_id) values (auth.uid());

  return jsonb_build_object('ok', true, 'call', to_jsonb(v_call));
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.start_call(uuid, text) to authenticated;

-- New error codes added by this migration:
--   account_suspended — 'Your account is suspended and cannot make calls.'
--   account_banned    — 'Your account is banned and cannot make calls.'

-- ─── 11c. send_spark_request — 0025 body + status check + settings limit ───
create or replace function public.send_spark_request(
  p_receiver_id uuid,
  p_message     text default null
)
returns jsonb as $$
declare
  v_existing public.spark_requests;
  v_result   public.spark_requests;
  v_status text;
  v_limit integer;
  v_raw jsonb;
begin
  -- Phase 2 (0039): a suspended or banned sender cannot request.
  select account_status into v_status from public.profiles where id = auth.uid();
  if v_status = 'suspended' then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'account_suspended', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_suspended', 'message', 'Your account is suspended and cannot send Spark Requests.');
  end if;
  if v_status = 'banned' then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'account_banned', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'account_banned', 'message', 'Your account is banned and cannot send Spark Requests.');
  end if;

  if p_receiver_id = auth.uid() then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'self_request'));
    return jsonb_build_object('ok', false, 'error_code', 'self_request', 'message', 'Cannot send a Spark Request to yourself');
  end if;

  if public.is_blocked_by(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'blocked_by_receiver', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'blocked', 'message', 'Unable to send request to this user');
  end if;

  if public.has_accepted_spark(p_receiver_id) then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'already_connected', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'already_connected', 'message', 'Already connected with this user');
  end if;

  select * into v_existing
  from public.spark_requests
  where sender_id = p_receiver_id
    and receiver_id = auth.uid()
    and status = 'pending';

  if found then
    update public.spark_requests
    set status = 'accepted', updated_at = now()
    where id = v_existing.id
    returning * into v_result;
    return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
  end if;

  select * into v_existing
  from public.spark_requests
  where sender_id = auth.uid()
    and receiver_id = p_receiver_id;

  if found then
    if v_existing.status = 'pending' then
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'already_pending', 'receiver_id', p_receiver_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'already_pending', 'message', 'Request already pending');
    end if;
    if v_existing.status = 'declined'
      and v_existing.updated_at > now() - interval '24 hours' then
      perform public.log_security_event('spark_refused',
        jsonb_build_object('reason', 'resend_too_soon', 'receiver_id', p_receiver_id::text));
      return jsonb_build_object('ok', false, 'error_code', 'resend_too_soon', 'message', 'Wait 24 hours before resending a request');
    end if;
    update public.spark_requests
    set status = 'pending',
        message = p_message,
        updated_at = now()
    where id = v_existing.id
    returning * into v_result;
    return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
  end if;

  -- Phase 2 (0039): the weekly limit is read from platform_settings
  -- (seed 100) instead of hardcoded. A non-numeric stored value
  -- falls back to 100. Counted exactly as in 0018: brand-new
  -- requests only (re-sends and auto-accepts return above).
  v_raw := public.get_platform_setting('spark_request_weekly_limit', '100'::jsonb);
  v_limit := case when (v_raw::text) ~ '^[0-9]+$' then (v_raw::text)::int else 100 end;
  if v_limit < 0 then
    v_limit := 100;
  end if;

  if (
    select count(*)
    from public.spark_requests
    where sender_id = auth.uid()
      and created_at > now() - interval '7 days'
  ) >= v_limit then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'spark_request_limit', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'spark_limit_reached', 'message', 'Spark Request limit reached — try again later');
  end if;

  insert into public.spark_requests (sender_id, receiver_id, message)
  values (auth.uid(), p_receiver_id, p_message)
  returning * into v_result;

  return jsonb_build_object('ok', true, 'request', to_jsonb(v_result));
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

grant execute on function public.send_spark_request(uuid, text) to authenticated;

-- New error codes added by this migration:
--   account_suspended — 'Your account is suspended and cannot send Spark Requests.'
--   account_banned    — 'Your account is banned and cannot send Spark Requests.'

-- ─── 12. Indexes ────────────────────────────────────────────────────────────
create index if not exists idx_profiles_account_status_created
  on public.profiles (account_status, created_at desc);
-- user_warnings (user_id, created_at desc): user_warnings_user_time_idx (§2).
-- admin_actions (admin_id, created_at desc): admin_actions_admin_time_idx (§3).
-- admin_actions (target_user_id, created_at desc): admin_actions_target_time_idx (§3).
-- admin_rate_log (user_id, created_at desc): admin_rate_log_user_time_idx (§5).
