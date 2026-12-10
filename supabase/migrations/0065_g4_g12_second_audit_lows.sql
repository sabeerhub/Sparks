-- ============================================================================
-- Sparks — Migration 0065: G4–G12 lows (second Cloudflare security-audit
-- run, 2026-12-10 ~01:02 WAT; rating revised down to 7/10 in code)
-- ─────────────────────────────────────────────────────────────────────────
-- The second run's remaining lows. Each one was verified in the actual
-- code before this migration was written — nothing here is fixed on
-- the audit's word alone. The pattern is the same as G1–G3: a rule
-- that lives in ONE path while a second path to the same data was
-- left open. The fix in every case is to close the second path in
-- the database (or on the server, where the database cannot reach),
-- never in the browser.
--
--   G4 — banned users can inject call signals directly. 0058 put the
--     ban/suspend check inside send_call_signal() — but the direct
--     INSERT policy on call_signals (0049,
--     call_signals_insert_participant) was never dropped. It checks
--     only participation, so a banned user who is still a
--     participant in a ringing/accepted call can POST a signal row
--     straight to /rest/v1/call_signals and skip the RPC's ban
--     check, event allowlist, payload cap and rate limit entirely.
--     Fixed the same way messages (0058) and reports (0064) were
--     fixed: drop the direct INSERT policy. send_call_signal() is
--     the only writer — it is SECURITY DEFINER, so it inserts past
--     RLS. The SELECT policy stays (participants read their own
--     signals; Realtime delivery needs it). Verified: the app sends
--     only through the RPC (services/call-service.ts), nothing
--     inserts into call_signals directly.
--
--   G5 — friendship oracle via can_view_profile(). The function
--     (0061) takes p_viewer as a parameter and is granted to
--     authenticated, so ANY signed-in user can call
--     can_view_profile('user-A', 'user-B') and learn whether A and
--     B are accepted Spark friends (when B is 'sparks_only', a true
--     answer means they are). The view and the policy only ever
--     probe the caller's OWN friendships — the oracle is the
--     arbitrary-pair parameter. Fixed here: the function now ignores
--     p_viewer and always answers about auth.uid(). The signature
--     is kept so the view (0064) and the restrictive policy (0061),
--     which already pass auth.uid(), keep working unchanged. A
--     caller probing another pair now only ever learns about
--     themself. No other caller passes a different viewer
--     (verified by grep before writing this).
--
--   G6 — appeals can still be inserted directly. 0041 created the
--     appeals_insert_own policy and the appeal RPCs in the same
--     migration, and the policy was never dropped — so a tampered
--     client can POST /rest/v1/appeals with any appeal_type, any
--     related_id and any reason, skipping the one-appeal-per-decision
--     rule, the "dismissed cannot be appealed" rule and the
--     "reported user only" rule. Fixed: drop the direct INSERT
--     policy. appeal_report_decision() and appeal_verification()
--     are the only writers — both SECURITY DEFINER, so they insert
--     past RLS. The SELECT policy stays (own rows + admin). Verified:
--     the app appeals only through those two RPCs
--     (services/report-service.ts); nothing inserts into appeals
--     directly. Note: 'suspension'/'ban' appeals have no filing RPC
--     yet (the appeal flow for those is not built) — when it is
--     built it must come with its own RPC, never a client policy.
--
--   G7 — login-failed throttle spoofable via X-Forwarded-For.
--     CODE-ONLY fix (app/api/auth/log-login-failed/route.ts, same
--     release): clientIp() took the FIRST X-Forwarded-For entry,
--     which the client itself writes — so an attacker could log
--     failures under a victim's IP and suppress that victim's real
--     failed-login rows for a minute (10/minute cap), or rotate a
--     fake IP per request and flood the log past the throttle
--     entirely. The route now trusts only what the edge saw:
--     x-real-ip first (Vercel sets it to the connecting IP), else
--     the LAST X-Forwarded-For entry (the one the trusted proxy
--     appended), else "unknown". The first entry is never used.
--     Nothing in this migration: the throttle key is computed in
--     the route, not in SQL.
--
--   G8 — typing bypasses the block check. The typing_status INSERT
--     policy (0058) checks membership + not suspended/banned, but
--     NOT whether the other chat member blocked the typer — while
--     send_message refuses a blocked sender (0035/H2) and start_call
--     refuses too. Blocking is meant to cut contact, but a blocked
--     user could still push "typing..." into the blocker's chat.
--     Fixed here: a new helper is_blocked_by_any_chat_member()
--     and the INSERT policy now refuses when any other member of
--     the chat blocked the caller. Secondary fix in the same place:
--     the client writes typing with an upsert, but there was never
--     an UPDATE policy on typing_status, so the conflict-update half
--     of every re-type silently failed (started_at went stale until
--     cleanup pruned the row). A typing_update_self_only policy with
--     the same gate is added, so the upsert refreshes under the same
--     rules. The DELETE policy is unchanged (deleting your own
--     typing row only removes the indicator). Residual, stated
--     plainly: a typing row written BEFORE the block stays visible
--     until the blocked user stops typing (their client deletes it)
--     or the typing cleanup prunes it — the same staleness the 0061
--     toggle trigger already records.
--
--   G9 — avatar upload with no size pre-check. CODE-ONLY fix
--     (app/api/avatar/route.ts, same release): the route checked
--     file.size only AFTER formData() had buffered the whole body,
--     so repeated huge POSTs forced each invocation to buffer the
--     body before refusing it — the hole 0062/F11 closed for
--     /api/upload and /api/evidence/upload, but never for avatars.
--     The route now refuses a declared Content-Length over 5 MB +
--     1 MB multipart slack (413) before formData(), exactly the
--     F11 pattern. A missing Content-Length (chunked) still hits
--     the file.size check below; a lying-low length is caught there
--     too. Nothing in this migration.
--
--   G10 — evidence upload with no rate limit. CODE-ONLY fix
--     (app/api/evidence/upload/route.ts, same release): the route
--     had no rate limit at all — no can_upload_file() call, no
--     ledger row — so one user could hammer the service-role store
--     with 10 MB uploads (the 5-file cap is per request, not per
--     user). The route now shares the 10/minute per-user upload
--     limit (can_upload_file + upload_rate_log), mirroring
--     /api/avatar, and counts toward the same ledger. Nothing in
--     this migration.
--
--   G11 — report_presence() has no ban check. The function (0061)
--     writes is_online / last_seen_at for any signed-in caller with
--     no account-status check, so a suspended/banned user kept
--     reporting presence — and kept showing as online to friends —
--     after the ban. Fixed here: the full 0061 body is carried
--     forward with a status check first. A suspended/banned caller
--     is refused AND has is_online cleared (a ban must not leave
--     the account showing online from a pre-ban report);
--     last_seen_at is deliberately NOT stamped, so a ban does not
--     publish a fresh "last seen". The refusal is silent — presence
--     is best-effort and logging every visibilitychange would flood
--     security_events; the middleware already signs a banned caller
--     out of the app.
--
--   G12 — the ban flow can never complete its Auth half (and since
--     0058, its DB half either). INVESTIGATED, not assumed. The
--     chain, all in code: the user-detail page re-authenticates with
--     password only (signInWithPassword) before a sensitive action —
--     and GoTrue mints that fresh session at AAL1. But 0058/F1 put
--     an AAL2 gate inside check_admin_rate_limit(), which EVERY
--     admin RPC passes through — so after the re-auth the RPC itself
--     is refused as 'rate_limited' ("Too many admin actions", a
--     misleading message), and the ban never runs at all. And even
--     if it did, POST /api/admin/set-auth-ban also demands AAL2, so
--     the Auth half would fail too. Worse: retrying repeats the
--     same password re-auth, so the same failure repeats forever —
--     the "try the ban again" error message is a trap. The break is
--     not ban-only: every sensitive admin action that re-auths with
--     password first (suspend/ban/unban/revoke, report resolve with
--     suspend/ban, appeal decide reversing a punishment, verification
--     approve/decline, badge revoke, role grant/revoke, settings
--     change) hits the same double gate. CODE-ONLY fix (same
--     release): one shared step-up helper,
--     reauthenticateAdminStepUp() in services/admin-mfa-service.ts —
--     password re-auth FIRST (fresh sign-in, satisfies
--     admin_fresh_auth()), then an immediate TOTP verify on the
--     admin's verified factor (re-elevates the session to AAL2,
--     satisfies check_admin_rate_limit and the set-auth-ban route),
--     then the RPC, then the route — all inside the same 10-minute
--     window. The four per-service password-only copies are removed
--     and the four Control pages ask for the authenticator code
--     alongside the password. The AAL2 gate is NOT weakened: a
--     password-only attacker still cannot reach any admin action.
--     The loud errors in banAdminUser/unbanAdminUser stay: if the
--     Auth half fails now, the admin is told plainly and the retry
--     (fresh password + fresh code) can actually succeed, because
--     the RPCs are idempotent — re-banning a banned user just
--     re-sets the flag and writes another audit row. Nothing in this
--     migration: the gates stay exactly as 0058/0039 wrote them.
--     Residual, stated plainly: whether GoTrue's MFA verify keeps
--     the password amr timestamp (which admin_fresh_auth() reads)
--     has NOT been proven live — the live retest below must ban a
--     TEST user through the UI and confirm BOTH halves land; if the
--     verify drops the password timestamp, the fix is to also accept
--     a fresh MFA timestamp in admin_fresh_auth(), in a follow-up
--     migration, not by weakening the AAL2 gate.
--
-- DEPLOY ORDER: run this migration FIRST, then deploy the app code.
-- The code changes do not depend on the migration to run (the routes
-- and the step-up helper work either way), but the migration closes
-- holes the code alone cannot close — deploy them together, migration
-- first, and do not deploy the code without the migration. The old
-- code keeps working against the new database: nothing the app does
-- today inserts call signals or appeals directly, can_view_profile()
-- keeps its signature, report_presence() keeps its, and the typing
-- upsert gains an UPDATE policy it was silently missing.
--
-- ─── G4 — drop the direct call-signal INSERT policy ────────────────────────
-- send_call_signal() (0058) is the only writer now. The SELECT policy
-- is untouched: participants still read their signals, and Realtime
-- postgres_changes delivery still works.
drop policy if exists "call_signals_insert_participant" on public.call_signals;

-- ─── G5 — can_view_profile() answers only about the caller ─────────────────
-- Full 0061 body carried forward; the ONE change is the viewer: the
-- p_viewer argument is IGNORED and auth.uid() is used instead. The
-- signature stays (p_viewer, p_owner) so the profiles_public view
-- (0064) and the profiles_visibility_restrictive policy (0061) —
-- both already passing auth.uid() — keep working unchanged. Do NOT
-- "fix" this back to using p_viewer: any signed-in user could then
-- call can_view_profile('A', 'B') and learn whether A and B are
-- accepted Spark friends. The function is SECURITY DEFINER (the view
-- needs it) and stays granted to authenticated: a direct call now
-- only ever answers about the caller themself.
create or replace function public.can_view_profile(p_viewer uuid, p_owner uuid)
returns boolean as $$
  select coalesce((
    select case
      when auth.uid() = p_owner then true
      when p.profile_visibility = 'everyone' then true
      when p.profile_visibility = 'sparks_only' then exists (
        select 1 from public.spark_requests s
        where s.status = 'accepted'
          and ((s.sender_id = auth.uid() and s.receiver_id = p_owner)
            or (s.sender_id = p_owner and s.receiver_id = auth.uid()))
      )
      else false
    end
    from public.profiles p
    where p.id = p_owner
  ), false);
$$ language sql security definer stable set search_path = public, pg_temp;

comment on function public.can_view_profile(uuid, uuid) is
  'G5 (0065): enforces profile_visibility — BUT the p_viewer argument is IGNORED on purpose: the function always answers about auth.uid(). Before 0065 it answered about any p_viewer a caller passed, so any signed-in user could probe whether two OTHER users are accepted Spark friends (friendship oracle). Owner always sees their own row; ''everyone'' lets any signed-in user see it; ''sparks_only'' lets only accepted Spark friends; anything else (including stored ''nobody'' rows) hides it. Used by the profiles_public view (0064) and the RESTRICTIVE SELECT policy (0061), both of which already pass auth.uid().';

revoke all on function public.can_view_profile(uuid, uuid) from public;
grant execute on function public.can_view_profile(uuid, uuid) to authenticated;

-- ─── G6 — drop the direct appeals INSERT policy ─────────────────────────────
-- appeal_report_decision() and appeal_verification() (0041) are the
-- only writers now. Both are SECURITY DEFINER, so they insert past
-- RLS. The SELECT policy (own rows + admin) is untouched.
drop policy if exists "appeals_insert_own" on public.appeals;

-- ─── G8 — typing: block check + the missing UPDATE policy ───────────────────
-- Helper: has any OTHER member of this chat blocked the caller?
-- SECURITY DEFINER + hardcoded search_path (same pattern as
-- is_chat_member / is_blocked_by in 0002). No grant: only RLS
-- policies call it.
create or replace function public.is_blocked_by_any_chat_member(p_chat_id uuid)
returns boolean as $$
  select exists (
    select 1
    from public.chat_members cm
    join public.blocked_users b
      on b.blocker_id = cm.user_id
     and b.blocked_id = auth.uid()
    where cm.chat_id = p_chat_id
      and cm.user_id <> auth.uid()
  );
$$ language sql security definer stable set search_path = public, pg_temp;

comment on function public.is_blocked_by_any_chat_member(uuid) is
  'G8 (0065): true when any other member of the chat blocked the caller. Internal helper for the typing policies — the block check send_message (0035/H2) and start_call (0009) already have, which typing was missing. No grant: only RLS policies call it.';

revoke all on function public.is_blocked_by_any_chat_member(uuid) from public;

-- INSERT: same gate as 0058, plus the block check. A blocked user can
-- no longer push "typing..." into the blocker's chat.
drop policy if exists "typing_insert_self_only" on public.typing_status;
create policy "typing_insert_self_only"
  on public.typing_status for insert
  to authenticated
  with check (
    user_id = auth.uid()
    and public.is_chat_member(chat_id)
    and public.caller_account_status() not in ('suspended', 'banned')
    and not public.is_blocked_by_any_chat_member(chat_id)
  );

-- UPDATE: the client writes typing with an upsert, but there was never
-- an UPDATE policy, so the conflict-update half of every re-type
-- silently failed (started_at went stale until cleanup pruned the
-- row). Same gate as the INSERT, so the upsert refreshes under the
-- same rules. USING restricts the update to the caller's own rows.
drop policy if exists "typing_update_self_only" on public.typing_status;
create policy "typing_update_self_only"
  on public.typing_status for update
  to authenticated
  using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and public.is_chat_member(chat_id)
    and public.caller_account_status() not in ('suspended', 'banned')
    and not public.is_blocked_by_any_chat_member(chat_id)
  );

-- ─── G11 — report_presence() refuses suspended/banned callers ──────────────
-- Full 0061 body carried forward, one guard added at the top. A
-- suspended/banned caller is refused AND has is_online cleared, so a
-- ban does not leave the account showing online from a pre-ban
-- report. last_seen_at is deliberately NOT stamped: a ban must not
-- publish a fresh "last seen" for the banned account. The refusal is
-- silent (no security_events row): presence fires on every
-- visibilitychange and logging it would flood the log; the middleware
-- already signs a banned caller out of the app.
drop function if exists public.report_presence(boolean);
create or replace function public.report_presence(p_online boolean)
returns void as $$
declare
  v_online boolean;
  v_last timestamptz;
  v_status text;
begin
  if auth.uid() is null then
    return;
  end if;

  -- 0065 (G11): a suspended / banned caller reports no presence.
  v_status := public.caller_account_status();
  if v_status in ('suspended', 'banned') then
    update public.profiles set is_online = false where id = auth.uid();
    return;
  end if;

  select is_online, updated_at into v_online, v_last
  from public.profiles where id = auth.uid();

  -- Throttle: the same state reported within 10 seconds is a no-op,
  -- so a flapping visibilitychange handler cannot spam writes.
  if v_online is not distinct from p_online
    and v_last > now() - interval '10 seconds' then
    return;
  end if;

  if p_online then
    update public.profiles set is_online = true where id = auth.uid();
  else
    update public.profiles
    set is_online = false, last_seen_at = now()
    where id = auth.uid();
  end if;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.report_presence(boolean) is
  'G11 (0065): the only writer of profiles.is_online / last_seen_at. Own row only, throttled to one write per 10 seconds per state — and a suspended/banned caller is refused (their is_online is cleared so a ban does not leave them showing online; last_seen_at is left alone). The guard trigger below refuses direct client writes to those columns. Called by hooks/useRealtime.ts usePresence() on subscribe / visibilitychange / unload.';

revoke all on function public.report_presence(boolean) from public;
grant execute on function public.report_presence(boolean) to authenticated;

-- ─── Live retest (run after applying, before calling this done) ───────────
--   G4: as a banned test account that is a participant in a ringing
--     call, POST /rest/v1/call_signals directly (sender_id = own id,
--     event 'answer') — must be refused (42501 / no INSERT policy).
--     As the same account, call send_call_signal() — must still be
--     refused with error_code 'account_banned'. As an active
--     participant, send a signal through the RPC — must still land
--     and reach the other side.
--   G5: as test user C, call can_view_profile('A', 'B') where B is
--     'sparks_only' and A/B are friends — must return FALSE (it now
--     answers about C, not A). As B's friend, call
--     can_view_profile(<own id>, 'B') — must return TRUE. Read B's
--     row through profiles_public as a stranger — still no row.
--   G6: as a test account, POST /rest/v1/appeals directly (any type,
--     any related_id) — must be refused (42501 / no INSERT policy).
--     Appeal a real report decision through appeal_report_decision()
--     — must still file once; a second appeal on the same decision
--     must still be refused.
--   G7: POST /api/auth/log-login-failed with
--     X-Forwarded-For: <victim IP>, 10 times — the victim's own
--     failed-login rows must still be logged afterwards (the
--     throttle must NOT be consumed under the spoofed IP). Log a
--     failure with a normal request and check the stored ip_hash
--     matches the real client IP.
--   G8: as test user B, have A block B, then have B call setTyping
--     in their shared chat (upsert typing_status) — must be refused
--     (42501). Unblock, type again — the row must land AND a second
--     setTyping must refresh started_at (the new UPDATE policy).
--     A's chat must never show "B is typing..." while blocked.
--   G9: POST /api/avatar with Content-Length over 6 MB — must be
--     refused 413 BEFORE the body is read (watch server memory /
--     timing: no multi-MB buffer). A normal ≤ 5 MB avatar must
--     still upload.
--   G10: POST /api/evidence/upload 11 times in a minute as one
--     test user — the 11th must be refused 429. A first upload for
--     an open request must still succeed.
--   G11: ban a test account that is currently online, then have it
--     call report_presence(true) — must NOT set is_online, and the
--     account's is_online must read false afterwards. Unban, report
--     online again — must work.
--   G12: through the Control UI on a TEST account only — ban a test
--     user: enter the password AND the authenticator code, confirm.
--     BOTH halves must land: profiles.account_status = 'banned'
--     AND the GoTrue ban (the test user cannot sign in, and a
--     refresh is refused). Then lift the ban the same way: the
--     account returns to active AND the test user can sign in again.
--     If the RPC refuses with "Too many admin actions" the fix did
--     NOT work — that message means the AAL2 gate still fired. Also
--     confirm the same flow works for Suspend, Revoke sessions,
--     report resolve-with-ban, appeal decide reversing a ban,
--     verification approve, and role grant — all four pages ask for
--     password + authenticator code now.
