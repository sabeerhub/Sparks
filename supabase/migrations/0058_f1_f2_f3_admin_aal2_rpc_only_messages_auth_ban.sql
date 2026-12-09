-- ============================================================================
-- Sparks — Migration 0058: F1 + F2 + F3 (Cloudflare security-audit run,
-- 2026-12-09)
-- ─────────────────────────────────────────────────────────────────────────
-- THE HOLES (audit F1–F3, all CONFIRMED in code — see
-- research_notes/cloudflare-security-audit-20261209/NOTES.md):
--
--   F1 — Admin RPCs worked from a password-only (AAL1) session. The MFA
--   gate lived only in Vercel middleware, which direct Supabase calls
--   never touch. Only store_admin_recovery_codes (0037) checked AAL2 in
--   the database. A stolen admin password alone could call every
--   admin_* RPC, including grant_admin_role (grant owner to a throwaway
--   account, surviving a later password change).
--
--   F2 — Direct message insert bypassed every send_message check. The
--   messages INSERT policy (0002) checked only sender-is-me + member +
--   not-blocked: no Spark check, rate limit, length limit, media check,
--   or suspended/banned check.
--
--   F3 — Ban/suspend/revoke did not invalidate Supabase tokens. They
--   only wrote flags in Sparks' own tables, and account_status was
--   checked only in send_message / start_call / send_spark_request. A
--   banned user with a live refresh token could keep writing via
--   direct RLS (message insert, reactions, receipts, avatar upload,
--   mark_chat_read, create_direct_chat, respond_to_spark_request,
--   send_call_signal).
--
-- THE FIXES, in this migration:
--
--   F1 — AAL2 is now enforced INSIDE the database, at the one choke
--   point every admin RPC already passes through:
--   check_admin_rate_limit() (0039) is called by every client-facing
--   admin RPC after its is_admin check (verified by grep: 59 call
--   sites in 0039–0049, plus _phase3_rate_ok() in 0040, which
--   delegates to it). The function now refuses (returns false, logs
--   nothing) unless the session is AAL2 — same
--   `(auth.jwt() ->> 'aal') is distinct from 'aal2'` pattern as 0037,
--   so a missing aal claim also refuses: fail closed.
--   The four admin functions that never call the rate limiter are
--   redefined here with the same guard added:
--     grant_admin_role / revoke_admin_role (0032, owner only) and
--     admin_total_spark_points (0050, read-only aggregate).
--   Deliberately NOT gated, and why:
--     is_admin() / admin_role() — the middleware, the Control layout
--     and the MFA challenge page all call is_admin() at AAL1 on
--     purpose: an admin with no factor enrolled yet must reach
--     Settings → Security to enrol, and the challenge page itself is
--     a child of the layout. Gating is_admin() on AAL2 would lock the
--     owner out of enrolling / challenging entirely. The layout
--     header says this in so many words.
--     store_admin_recovery_codes() — already AAL2 (0037).
--     verify_admin_recovery_code() — the recovery path for a lost
--     authenticator; it must work at AAL1 by design (0037).
--     admin_user_detail_json() — internal builder, no client grant.
--   KNOWN ROUGH EDGE (accepted): an AAL1 caller now gets the
--   rate-limit refusal ('rate_limited' / "Too many admin actions")
--   instead of an MFA message, because the choke point returns a
--   boolean. That text is wrong but leaks nothing, and a legitimate
--   admin never sees it in the app: the middleware sends an AAL1
--   admin to the MFA challenge before any admin RPC is called.
--   The N1 question (can a password-only attacker enrol their OWN
--   TOTP factor and reach AAL2?) is NOT answered by this migration —
--   it must be tested on a TEST account only, never the owner's.
--
--   F2 — the messages INSERT policy is dropped. Sends are RPC-only,
--   as already done for calls (0009) and spark_requests (0034).
--   send_message is SECURITY DEFINER so its own insert is unaffected.
--   Both client send paths already use the RPC and nothing else in
--   the app inserts into messages directly (verified by grep:
--   services/message-service.ts:58, services/media-service.ts:101;
--   the only other `.insert(` on a messages-adjacent table in the
--   app is blocked_users).
--
--   F3 — two halves, because no single layer can do it alone:
--   (a) Auth level (app code, same migration wave): a new server
--   route POST /api/admin/set-auth-ban sets the GoTrue ban
--   (updateUserById ban_duration) when an admin bans, and clears it
--   on unban. A GoTrue ban blocks sign-in AND refresh immediately.
--   There is NO Auth-level global sign-out by user id in the
--   installed @supabase/supabase-js 2.45 — auth.admin.signOut takes
--   the target's JWT (verified against the installed client and the
--   current Supabase JS docs), which the admin does not have — so
--   suspend and session-revoke-only have no Auth-level step, and the
--   database half below does their work instead. The ban/unban
--   client calls (services/admin-users-service.ts) call the route
--   and FAIL LOUD if it fails.
--   (b) Database level (this migration): a suspended/banned caller
--   can no longer WRITE anything through the database, even with a
--   live access token. A shared helper caller_account_status()
--   reads the caller's status, and:
--     • the write RLS policies on profiles, chats, chat_members,
--       messages (update), receipts, reactions and typing now
--       require the caller NOT to be suspended/banned;
--     • the RPC write paths that had no status check —
--       create_direct_chat, respond_to_spark_request,
--       send_call_signal, mark_chat_read — are redefined with the
--       same check (full bodies carried forward, nothing else moved);
--     • /api/upload (app code) refuses suspended/banned callers
--       before reading the file body.
--   Rule used for the policies: INSERT/UPDATE writes are blocked;
--   DELETEs of one's own rows are left alone (removing your own
--   content reduces exposure, it never increases it), and the
--   user_sessions policies are left alone on purpose — the
--   middleware reads revoked_at from the session row, and blocking
--   the insert would make MORE sessions unmatched (the T5 fail-open
--   the middleware already documents).
--   RESIDUAL, stated plainly: an already-issued access token cannot
--   be revoked — Supabase itself says so. Until it expires (default
--   1 hour) a banned user can still READ with it. Writes are closed
--   by this migration; reads are not. Shortening the JWT expiry is
--   a dashboard setting for the owner, not a code change.
--
-- DEPLOY ORDER: run this migration BEFORE deploying the app code
-- that calls /api/admin/set-auth-ban (ban/unban would otherwise
-- throw after the RPC succeeded). The migration itself needs no app
-- code change to be safe: dropping the messages INSERT policy is
-- safe because both send paths already use the RPC, and the AAL2
-- gate only refuses callers the middleware already redirects.
-- The owner MUST verify live, after applying, that the admin can
-- still reach Control at AAL2 (challenge → panel) and that an AAL1
-- admin is refused by admin_list_users — see the verification block
-- at the end of this file.
--
-- LOCAL ONLY — like 0006–0057, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner.
-- ============================================================================

-- ─── 0. Shared helper: the caller's account status ──────────────────────────
-- SECURITY DEFINER + hardcoded search_path (same pattern as
-- is_chat_member in 0002). No grant: only RLS policies and SECURITY
-- DEFINER RPCs in this migration call it. Returns NULL when there is
-- no signed-in caller or no profile row — callers must treat NULL as
-- "not suspended/banned" ONLY where a later check fails closed for
-- anonymous callers (every RPC below does), and policies use
-- `not in (...)`, which fails closed on NULL.
create or replace function public.caller_account_status()
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select account_status from public.profiles where id = auth.uid();
$$;

comment on function public.caller_account_status() is
  'The caller''s profiles.account_status (''active'' / ''suspended'' / ''banned''), or NULL when there is no signed-in caller or no profile row. Internal helper for the F3 write-blocks (0058). No grant: only RLS policies and SECURITY DEFINER functions call it.';

revoke all on function public.caller_account_status() from public;
-- No grant, on purpose (same as check_admin_rate_limit / admin_fresh_auth).

-- ─── 1. F1 — AAL2 inside check_admin_rate_limit (the admin choke point) ─────
-- Full 0039 body carried forward, one guard added at the top. The
-- comment is updated so the next reader knows this function is also
-- the AAL2 gate — it is not only a rate limiter any more.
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

  -- 0058 (F1): every admin RPC passes through this function after
  -- its is_admin check, so the AAL2 gate lives here — a password-only
  -- (AAL1) session can never reach an admin action, even by calling
  -- the RPC directly and skipping the middleware. Same pattern as
  -- 0037: `is distinct from` also refuses a missing aal claim (NULL)
  -- — fail closed. Returns false without logging, exactly like the
  -- over-cap case; callers surface it as 'rate_limited' (see the
  -- migration header for why that wording is accepted).
  if (auth.jwt() ->> 'aal') is distinct from 'aal2' then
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
  'Admin gate (Phase 2, 0039; AAL2 added 0058/F1): 60 admin calls per rolling minute per admin AND an AAL2 session. Returns false when over the cap or when the session is password-only (AAL1), and logs nothing in either case; otherwise logs the call and returns true. Called by every admin RPC after the is_admin check (and via _phase3_rate_ok), so this is the single database-side MFA gate for admin actions.';

revoke all on function public.check_admin_rate_limit(uuid) from public;
-- No grant: only SECURITY DEFINER admin RPCs call it.

-- ─── 2. F1 — the admin functions that never call the rate limiter ───────────
-- grant_admin_role / revoke_admin_role (0032, owner only) and
-- admin_total_spark_points (0050, read-only aggregate) never pass
-- through check_admin_rate_limit, so each gets the AAL2 guard
-- directly. Full bodies carried forward, nothing else moved.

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

  -- 0058 (F1): granting a role is the single most dangerous admin
  -- action — a stolen owner password alone must never grant owner to
  -- a throwaway account. Needs a second factor.
  if (auth.jwt() ->> 'aal') is distinct from 'aal2' then
    return 'mfa_required';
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
  'Grant (or re-grant) an admin role. Owner only, and requires an AAL2 session (0058/F1): a password-only session must never mint admin roles. v1 refuses every role except owner. Returns granted | not_owner | mfa_required | role_not_active | no_such_user.';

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

  -- 0058 (F1): same guard as the grant — revoking roles is also a
  -- privilege change a stolen password alone must never make.
  if (auth.jwt() ->> 'aal') is distinct from 'aal2' then
    return 'mfa_required';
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
  'Revoke an admin role (sets revoked_at, keeps the row as history). Owner only, and requires an AAL2 session (0058/F1). The owner cannot revoke themself. Returns revoked | not_owner | mfa_required | cannot_revoke_self | not_an_admin.';

revoke all on function public.revoke_admin_role(uuid) from public;
grant execute on function public.revoke_admin_role(uuid) to authenticated;

create or replace function public.admin_total_spark_points()
returns bigint as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'not_admin';
  end if;

  -- 0058 (F1): even a read-only admin aggregate goes through the
  -- AAL2 gate — totals are admin-only data, and this function never
  -- called the rate limiter.
  if (auth.jwt() ->> 'aal') is distinct from 'aal2' then
    raise exception 'mfa_required';
  end if;

  return coalesce((select sum(total) from public.spark_point_balances), 0);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.admin_total_spark_points() is
  'Admin only, and requires an AAL2 session (0058/F1). Total Sparks points in circulation (sum of all balances). Used by the Control Overview "Spark points" card.';

revoke all on function public.admin_total_spark_points() from public;
grant execute on function public.admin_total_spark_points() to authenticated;

-- ─── 3. F2 — messages are RPC-only: drop the direct INSERT policy ───────────
-- Same pattern as calls (0009) and spark_requests (0034). The SELECT
-- policy stays (members still read their chats), and the UPDATE /
-- DELETE policies stay (redefined with the F3 status block below).
-- send_message is SECURITY DEFINER, so its insert bypasses RLS and
-- keeps working.
drop policy if exists "messages_insert_member_and_sender_is_self" on public.messages;

-- ─── 4. F3 — suspended/banned callers cannot WRITE through the database ────
-- Every policy below is dropped and recreated with its original body
-- plus one condition: the caller must not be suspended or banned.
-- The condition uses `not in (...)`, which fails closed when the
-- status is NULL (no profile row / no caller). SELECT policies are
-- untouched on purpose — reads stay open (see the header: an
-- already-issued access token cannot be revoked, so reads live until
-- it expires; writes are what this migration closes).
-- DELETE policies for one's own rows are untouched on purpose —
-- removing your own content reduces exposure, it never increases it.
-- user_sessions policies are untouched on purpose — the middleware
-- reads revoked_at from the session row, and blocking the insert
-- would make more sessions unmatched (the T5 fail-open).

drop policy if exists "profiles_update_self" on public.profiles;
create policy "profiles_update_self"
  on public.profiles for update
  to authenticated
  using (id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'))
  with check (id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "chats_insert_creator_is_self" on public.chats;
create policy "chats_insert_creator_is_self"
  on public.chats for insert
  to authenticated
  with check (created_by = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "chat_members_insert_self_only" on public.chat_members;
create policy "chat_members_insert_self_only"
  on public.chat_members for insert
  to authenticated
  with check (user_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "chat_members_update_own_row" on public.chat_members;
create policy "chat_members_update_own_row"
  on public.chat_members for update
  to authenticated
  using (user_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'))
  with check (user_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "messages_update_own_message" on public.messages;
create policy "messages_update_own_message"
  on public.messages for update
  to authenticated
  using (sender_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'))
  with check (sender_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "receipts_insert_self_only" on public.message_receipts;
create policy "receipts_insert_self_only"
  on public.message_receipts for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and public.caller_account_status() not in ('suspended', 'banned')
    and exists (
      select 1 from public.messages m
      where m.id = message_receipts.message_id
        and public.is_chat_member(m.chat_id)
    )
  );

drop policy if exists "receipts_update_self_only" on public.message_receipts;
create policy "receipts_update_self_only"
  on public.message_receipts for update
  to authenticated
  using (user_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'))
  with check (user_id = auth.uid() and public.caller_account_status() not in ('suspended', 'banned'));

drop policy if exists "reactions_insert_self_only" on public.message_reactions;
create policy "reactions_insert_self_only"
  on public.message_reactions for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and public.caller_account_status() not in ('suspended', 'banned')
    and exists (
      select 1 from public.messages m
      where m.id = message_reactions.message_id
        and public.is_chat_member(m.chat_id)
    )
  );

drop policy if exists "typing_insert_self_only" on public.typing_status;
create policy "typing_insert_self_only"
  on public.typing_status for insert
  to authenticated
  with check (user_id = auth.uid() and public.is_chat_member(chat_id) and public.caller_account_status() not in ('suspended', 'banned'));

-- ─── 5. F3 — the RPC write paths that had no status check ───────────────────
-- Full bodies carried forward from 0005 / 0031 / 0049, with only the
-- status check added at the top. Nothing else moves. Each check uses
-- the same error wording as send_message (0039) so the client shows
-- the same plain message. A NULL status (no caller / no profile)
-- proceeds past the check, because every function below then fails
-- closed on its own membership / participant / receiver check.

-- 5a. create_direct_chat (0005) — a suspended/banned caller must not
-- open new chats. Raises, like the rest of this function.
drop function if exists public.create_direct_chat(uuid);
create or replace function public.create_direct_chat(p_other_user_id uuid)
returns uuid as $$
declare
  v_existing_chat_id uuid;
  v_chat_id uuid;
  v_status text;
begin
  -- 0058 (F3): suspended / banned callers cannot start chats.
  v_status := public.caller_account_status();
  if v_status = 'suspended' then
    raise exception 'Account suspended';
  end if;
  if v_status = 'banned' then
    raise exception 'Account banned';
  end if;

  if p_other_user_id = auth.uid() then
    raise exception 'Cannot create a chat with yourself';
  end if;

  if public.is_blocked_by(p_other_user_id) then
    raise exception 'Unable to start chat with this user';
  end if;

  if not public.has_accepted_spark(p_other_user_id) then
    raise exception 'Send a Spark Request first to start chatting';
  end if;

  select cm1.chat_id into v_existing_chat_id
  from public.chat_members cm1
  join public.chat_members cm2 on cm1.chat_id = cm2.chat_id
  join public.chats c on c.id = cm1.chat_id
  where cm1.user_id = auth.uid()
    and cm2.user_id = p_other_user_id
    and c.is_group = false
  limit 1;

  if v_existing_chat_id is not null then
    return v_existing_chat_id;
  end if;

  insert into public.chats (created_by) values (auth.uid()) returning id into v_chat_id;
  insert into public.chat_members (chat_id, user_id) values (v_chat_id, auth.uid());
  insert into public.chat_members (chat_id, user_id) values (v_chat_id, p_other_user_id);

  return v_chat_id;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

revoke all on function public.create_direct_chat(uuid) from public;
grant execute on function public.create_direct_chat(uuid) to authenticated;

-- 5b. respond_to_spark_request (0005) — a suspended/banned caller
-- must not accept a request (which creates a chat) or decline one
-- as a way to keep acting. One check covers both branches.
drop function if exists public.respond_to_spark_request(uuid, boolean);
create or replace function public.respond_to_spark_request(
  p_request_id uuid,
  p_accept     boolean
)
returns uuid as $$
declare
  v_request public.spark_requests;
  v_chat_id uuid;
  v_status text;
begin
  select * into v_request
  from public.spark_requests
  where id = p_request_id
    and receiver_id = auth.uid()
    and status = 'pending';

  if not found then
    raise exception 'Request not found or already responded to';
  end if;

  -- 0058 (F3): suspended / banned receivers cannot answer requests.
  v_status := public.caller_account_status();
  if v_status = 'suspended' then
    raise exception 'Account suspended';
  end if;
  if v_status = 'banned' then
    raise exception 'Account banned';
  end if;

  if p_accept then
    update public.spark_requests
    set status = 'accepted', updated_at = now()
    where id = p_request_id;

    insert into public.chats (created_by)
    values (v_request.sender_id)
    returning id into v_chat_id;

    insert into public.chat_members (chat_id, user_id)
    values (v_chat_id, v_request.sender_id);

    insert into public.chat_members (chat_id, user_id)
    values (v_chat_id, auth.uid());

    return v_chat_id;
  else
    update public.spark_requests
    set status = 'declined', updated_at = now()
    where id = p_request_id;

    return null;
  end if;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

revoke all on function public.respond_to_spark_request(uuid, boolean) from public;
grant execute on function public.respond_to_spark_request(uuid, boolean) to authenticated;

-- 5c. mark_chat_read (0031) — a suspended/banned caller must not
-- write receipts. Fails quiet with 0, exactly like the not-a-member
-- case already does (the badge simply does not clear).
drop function if exists public.mark_chat_read(uuid);
create or replace function public.mark_chat_read(p_chat_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_status text;
begin
  if not public.is_chat_member(p_chat_id) then
    return 0;
  end if;

  -- 0058 (F3): suspended / banned callers write no receipts.
  v_status := public.caller_account_status();
  if v_status in ('suspended', 'banned') then
    return 0;
  end if;

  insert into public.message_receipts (message_id, user_id, status, updated_at)
  select m.id, auth.uid(), 'read', now()
  from public.messages m
  where m.chat_id = p_chat_id
    and m.sender_id <> auth.uid()
  on conflict (message_id, user_id)
  do update set status = 'read', updated_at = now();

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

revoke all on function public.mark_chat_read(uuid) from public;
grant execute on function public.mark_chat_read(uuid) to authenticated;

-- 5d. send_call_signal (0049) — a suspended/banned caller must not
-- signal in a call. Full 0049 body carried forward; the status
-- check goes first and logs + refuses in the function's own
-- envelope style, with the same error codes as send_message.
drop function if exists public.send_call_signal(uuid, text, jsonb);
create or replace function public.send_call_signal(
  p_call_id uuid,
  p_event text,
  p_payload jsonb
)
returns jsonb as $$
declare
  v_call public.calls;
  v_signal_id uuid;
  v_status text;
begin
  -- 0058 (F3): suspended / banned callers cannot signal.
  v_status := public.caller_account_status();
  if v_status = 'suspended' then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'account_suspended'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'account_suspended', 'message', 'Your account is suspended and cannot join calls.');
  end if;
  if v_status = 'banned' then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'account_banned'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'account_banned', 'message', 'Your account is banned and cannot join calls.');
  end if;

  select * into v_call
  from public.calls
  where id = p_call_id;

  if not found then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_found'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.caller_id <> auth.uid() and v_call.callee_id <> auth.uid() then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'not_a_participant'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'not_a_participant', 'message', 'You cannot join this call');
  end if;

  if v_call.status not in ('ringing', 'accepted') then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'call_not_active'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'call_not_active', 'message', 'This call has ended');
  end if;

  if p_event not in ('offer', 'answer', 'ice-candidate', 'ready', 'hangup') then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'invalid_event'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'invalid_event', 'message', 'Invalid signal');
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object'
    or char_length(p_payload::text) > 16384 then
    perform public.log_security_event('call_signal_refused',
      jsonb_build_object('reason', 'invalid_payload'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'invalid_payload', 'message', 'Invalid signal');
  end if;

  if (
    select count(*)
    from public.call_signals
    where call_id = p_call_id
      and sender_id = auth.uid()
      and created_at > now() - interval '1 minute'
  ) >= 120 then
    perform public.log_security_event('rate_limit_hit',
      jsonb_build_object('reason', 'signal_rate_limit'), 'medium', 'rpc');
    return jsonb_build_object('ok', false, 'error_code', 'rate_limited', 'message', 'Rate limit exceeded — please slow down');
  end if;

  insert into public.call_signals (call_id, sender_id, event, payload)
  values (p_call_id, auth.uid(), p_event, p_payload)
  returning id into v_signal_id;

  return jsonb_build_object('ok', true, 'signal_id', v_signal_id);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

revoke all on function public.send_call_signal(uuid, text, jsonb) from public;
grant execute on function public.send_call_signal(uuid, text, jsonb) to authenticated;

-- ─── Verification (run live after applying; expect) ─────────────────────────
-- -- F1: as the OWNER, sign in password-only (AAL1) and call an admin
-- -- RPC directly — it must refuse:
-- --   select public.admin_list_users(null, null, null, 5);
-- --   → { ok: false, error_code: 'rate_limited' } (the wording is the
-- --   known rough edge in the header — the REFUSAL is what matters).
-- -- Then verify a fresh TOTP code (AAL2) and call it again — it must work.
-- -- Also confirm the Control panel still opens at AAL2, and that the
-- -- MFA challenge page still opens at AAL1 (it is a child of the
-- -- layout, which deliberately does NOT re-check AAL).
-- --   select public.grant_admin_role('<throwaway uuid>', 'owner');
-- --   → 'mfa_required' at AAL1; 'granted'/'no_such_user' at AAL2 owner.
-- -- F2: as a chat member, POST /rest/v1/messages with a text row —
-- --   must be refused (no INSERT policy remains). Send from the app —
-- --   must still work (send_message RPC).
-- -- F3: ban a TEST account, then as that account try: direct message
-- --   insert (refused — no policy), reaction insert (refused),
-- --   mark_chat_read (returns 0), create_direct_chat (raises
-- --   'Account banned'), upload via /api/upload (403). Then unban it.
-- --   NEVER test any of this against the owner's real account.
