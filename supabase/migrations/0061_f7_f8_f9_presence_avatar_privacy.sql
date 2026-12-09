-- ============================================================================
-- Sparks — Migration 0061: F7 + F8 + F9 (Cloudflare security audit, 2026-12-09)
-- ─────────────────────────────────────────────────────────────────────────
-- F7 — Presence leaks to strangers, and is client-asserted.
--   Before: every client joined one shared "online-users" Realtime
--   channel and saw every tracked user id that was online; any client
--   could subscribe to any user's profile row and watch their online
--   dot / "last seen" change live; and is_online / last_seen_at were
--   written straight from the browser (hooks/useRealtime.ts).
--   After (this migration + the client change that ships with it):
--     • The shared channel is gone from the client. Presence is
--       reported through report_presence() — own row only, SECURITY
--       DEFINER — and a guard trigger now REFUSES any direct client
--       write to is_online / last_seen_at (same pattern as the
--       deletion-flag guard, 0036: client calls run as
--       `authenticated`, the RPC runs as postgres).
--     • get_visible_presence() is the only way to read another
--       user's presence, following the get_visible_spark_total()
--       pattern (0055): the owner always sees their own; anyone else
--       must be an accepted Spark friend AND the owner's
--       online_status_visible / last_seen_visible toggles must be ON
--       for that field. Strangers and toggled-off fields get NULL.
--     • get_chat_list() (0057 body carried forward verbatim) masks
--       is_online / last_seen_at in the other_user JSON the same way,
--       so the chat-list green dot obeys the toggles too.
--   Residual, stated plainly: the profiles SELECT policy is still
--   `using (true)` (F6, fixed by a parallel worker). Until that
--   lands, a TAMPERED client can still subscribe to a profile row
--   directly and read the raw columns — the app itself no longer
--   shows them to strangers, and no longer writes them from the
--   browser, but the database-level read gate is F6's fix, not this
--   one. Presence values also remain client-REPORTED (the browser
--   says "I'm online") — what changed is that only the owner can
--   report them, only through the RPC, and only accepted friends can
--   see them. True server-observed presence (from the websocket)
--   would need a Realtime webhook / Edge Function and is not built
--   here.
--
-- F8 — Avatar upload has zero server-side validation.
--   Before: services/chat-service.ts uploadAvatar() uploaded any
--   File/Blob straight to the public `avatars` bucket as avatar.jpg
--   (upsert: true, no sniffing, no size cap); the bucket policy
--   checked only the path.
--   After: the client INSERT and UPDATE policies on the `avatars`
--   bucket are dropped, so a direct upload from a user session is
--   refused (same move 0038 made for chat-media). The ONLY writer is
--   the new server route POST /api/avatar (magic-byte sniffing for
--   JPEG/PNG/GIF/WebP only, 5 MB cap, suspended/banned check,
--   service-role store, verified MIME) — see that route's header.
--   Public read stays: avatars load with no auth headers (next/image).
--   ⚠️ VERIFY LIVE: a hand-made broader policy under a DIFFERENT
--   name would survive this migration (same caveat as 0022) — check
--   Storage → avatars → Policies after applying.
--
-- F9 — Privacy settings are decorative.
--   Before: the six toggles on Settings → Privacy
--   (last_seen_visible, online_status_visible, read_receipts_enabled,
--   typing_indicator_enabled, profile_visibility, who_can_spark) were
--   stored and never read anywhere except the settings page itself.
--   After: every one is enforced server-side, following the
--   show_sparks_count / get_visible_spark_total() pattern (0055):
--     • last_seen_visible / online_status_visible — get_visible_presence()
--       + the get_chat_list() masking above.
--     • read_receipts_enabled — mark_chat_read() (0058 body carried
--       forward) writes nothing when the READER disabled receipts;
--       a BEFORE INSERT trigger on message_receipts silently skips
--       'read' rows for a disabled reader, which also covers the
--       client-side fallback upsert in chat-service.ts markChatRead;
--       and the receipts SELECT policy hides 'read' rows from a
--       viewer who disabled receipts, so their own sent messages
--       never show blue ticks either (the WhatsApp rule, both ways).
--     • typing_indicator_enabled — a BEFORE INSERT trigger on
--       typing_status silently skips rows for a user who disabled
--       it, which covers services/message-service.ts setTyping()
--       without touching that file.
--     • who_can_spark — send_spark_request() (0039 body carried
--       forward verbatim) refuses a new inbound request when the
--       receiver set 'nobody', with the same generic message as the
--       blocked refusal so the sender cannot tell the two apart.
--       The check sits AFTER the auto-accept: if the receiver
--       already sent YOU a pending request, answering it is not a
--       new inbound request.
--     • profile_visibility — enforced by a RESTRICTIVE SELECT policy
--       on profiles using can_view_profile(): 'everyone' lets every
--       signed-in user see the row; 'sparks_only' lets only accepted
--       Spark friends; the owner always sees their own row. A
--       RESTRICTIVE policy ANDs with the permissive policy, so it
--       composes with the F6 column-restriction work instead of
--       replacing it. The 'Nobody' option is REMOVED from the
--       settings UI in the same change: it cannot be enforced without
--       breaking chats that already exist (the chat header, the
--       Spark-requests list, and read-by lists all need at least the
--       other person's name and photo), so offering it would still
--       be a toggle that lies. Existing rows stored as 'nobody' are
--       moved to 'sparks_only' below — the closest enforceable
--       meaning, and the one that keeps existing chats working.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor, then
-- deploy the app code. Old code keeps working until the deploy: the
-- presence guard trigger is the one breaking change for the OLD
-- client — the old usePresence() direct profiles update will start
-- raising, so the new client (report_presence RPC) must ship with
-- this migration, not after it. The avatar policies break the OLD
-- uploadAvatar() the same way, for the same reason.
--
-- LOCAL ONLY — like 0006–0060, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- F9 — can_view_profile(): who may see a profile row (profile_visibility)
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.can_view_profile(p_viewer uuid, p_owner uuid)
returns boolean as $$
  select coalesce((
    select case
      when p_viewer = p_owner then true
      when p.profile_visibility = 'everyone' then true
      when p.profile_visibility = 'sparks_only' then exists (
        select 1 from public.spark_requests s
        where s.status = 'accepted'
          and ((s.sender_id = p_viewer and s.receiver_id = p_owner)
            or (s.sender_id = p_owner and s.receiver_id = p_viewer))
      )
      else false
    end
    from public.profiles p
    where p.id = p_owner
  ), false);
$$ language sql security definer stable set search_path = public, pg_temp;

comment on function public.can_view_profile(uuid, uuid) is
  'F9 (0061): enforces profile_visibility. Owner always sees their own row; ''everyone'' lets any signed-in user see it; ''sparks_only'' lets only accepted Spark friends; anything else (including stored ''nobody'' rows) hides it. Used by the RESTRICTIVE SELECT policy below, so it composes with the F6 column restriction instead of replacing it.';

revoke all on function public.can_view_profile(uuid, uuid) from public;
grant execute on function public.can_view_profile(uuid, uuid) to authenticated;

-- RESTRICTIVE policies AND with the permissive ones: a row is visible
-- only when BOTH allow it. So 'sparks_only' hides the row from
-- strangers in search, on the public profile page, and in every other
-- direct profile read — while SECURITY DEFINER functions (get_chat_list,
-- admin RPCs, the push route) bypass RLS entirely and are unaffected.
drop policy if exists "profiles_visibility_restrictive" on public.profiles;
create policy "profiles_visibility_restrictive"
  on public.profiles as restrictive for select
  to authenticated
  using (public.can_view_profile(auth.uid(), id));

-- 'Nobody' cannot be enforced without breaking existing chats (see the
-- header), so it leaves the UI — and stored 'nobody' rows move to the
-- closest enforceable meaning, 'sparks_only', which keeps existing
-- chats and Spark requests working while still hiding the profile
-- from strangers.
update public.profiles
set profile_visibility = 'sparks_only'
where profile_visibility = 'nobody';

-- ═══════════════════════════════════════════════════════════════════════════
-- F7 — report_presence(): the only way presence is written
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.report_presence(p_online boolean)
returns void as $$
declare
  v_online boolean;
  v_last timestamptz;
begin
  if auth.uid() is null then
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
  'F7 (0061): the only writer of profiles.is_online / last_seen_at. Own row only, throttled to one write per 10 seconds per state. The guard trigger below refuses direct client writes to those columns, so presence can no longer be forged for another user. Called by hooks/useRealtime.ts usePresence() on subscribe / visibilitychange / unload.';

revoke all on function public.report_presence(boolean) from public;
grant execute on function public.report_presence(boolean) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- F7 — guard trigger: no direct client write to is_online / last_seen_at
-- ═══════════════════════════════════════════════════════════════════════════
-- Same pattern as prevent_deletion_flag_change (0036): client calls run
-- as `authenticated` / `anon`; dashboard SQL runs as `postgres` and
-- service-role calls as `service_role`; SECURITY DEFINER functions
-- (report_presence above) run as postgres and are unaffected.
create or replace function public.prevent_presence_column_change()
returns trigger as $$
begin
  if tg_op = 'INSERT' then
    if current_user not in ('postgres', 'service_role') then
      -- A fresh row is never online; last_seen_at keeps its default
      -- (now()) — the account creation time, not a forged presence.
      new.is_online := false;
    end if;
    return new;
  end if;

  if (new.is_online is distinct from old.is_online
      or new.last_seen_at is distinct from old.last_seen_at)
    and current_user not in ('postgres', 'service_role') then
    raise exception 'is_online and last_seen_at can only be changed by the presence RPC';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_profiles_presence_guard on public.profiles;
create trigger trg_profiles_presence_guard
  before insert or update on public.profiles
  for each row execute function public.prevent_presence_column_change();

-- ═══════════════════════════════════════════════════════════════════════════
-- F7 + F9 — get_visible_presence(): the only way to read another user's
-- presence, following get_visible_spark_total() (0055)
-- ═══════════════════════════════════════════════════════════════════════════
create or replace function public.get_visible_presence(p_user_id uuid)
returns jsonb as $$
declare
  v_caller uuid := auth.uid();
  v_online boolean;
  v_last_seen timestamptz;
  v_show_online boolean;
  v_show_last_seen boolean;
  v_friend boolean;
begin
  if v_caller is null then
    return jsonb_build_object('is_online', null, 'last_seen_at', null);
  end if;

  select is_online, last_seen_at, online_status_visible, last_seen_visible
  into v_online, v_last_seen, v_show_online, v_show_last_seen
  from public.profiles where id = p_user_id;

  if not found then
    return jsonb_build_object('is_online', null, 'last_seen_at', null);
  end if;

  -- Your own presence is always yours to see.
  if v_caller = p_user_id then
    return jsonb_build_object('is_online', v_online, 'last_seen_at', v_last_seen);
  end if;

  -- A stranger sees nothing, whatever the toggles say.
  select exists (
    select 1 from public.spark_requests
    where status = 'accepted'
      and ((sender_id = v_caller and receiver_id = p_user_id)
        or (sender_id = p_user_id and receiver_id = v_caller))
  ) into v_friend;
  if not v_friend then
    return jsonb_build_object('is_online', null, 'last_seen_at', null);
  end if;

  -- An accepted friend sees each field only when its toggle is ON.
  -- NULL means "hidden": the client shows no dot and no "last seen"
  -- line at all — never a placeholder, never a zero.
  return jsonb_build_object(
    'is_online', case when v_show_online then v_online else null end,
    'last_seen_at', case when v_show_last_seen then v_last_seen else null end
  );
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.get_visible_presence(uuid) is
  'F7/F9 (0061): friend- and toggle-gated read of a user''s presence for the chat header and online dot. Owner sees their own; an accepted friend sees is_online only when online_status_visible is ON and last_seen_at only when last_seen_visible is ON; a stranger (or a missing row) gets NULL for both. The only way a client reads another user''s presence.';

revoke all on function public.get_visible_presence(uuid) from public;
grant execute on function public.get_visible_presence(uuid) to authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- F7 + F9 — get_chat_list(): 0057 body carried forward, presence masked
-- ═══════════════════════════════════════════════════════════════════════════
-- Only the two presence fields change: each is returned only when the
-- viewer is the owner, or an accepted friend with that toggle ON.
-- Everything else (ordering, caps, preview rules) is 0057 verbatim.
create or replace function public.get_chat_list()
returns table (
  chat_id uuid,
  is_pinned boolean,
  is_muted boolean,
  is_archived boolean,
  last_read_at timestamptz,
  chat_created_by uuid,
  is_group boolean,
  is_self_chat boolean,
  chat_created_at timestamptz,
  last_message_at timestamptz,
  other_user_id uuid,
  other_user jsonb,
  latest_content text,
  latest_content_type text,
  latest_deleted_at timestamptz,
  unread_count integer
)
language sql
security definer
stable
set search_path = public
as $$
  select
    m.chat_id,
    m.is_pinned,
    m.is_muted,
    m.is_archived,
    m.last_read_at,
    c.created_by,
    c.is_group,
    c.is_self_chat,
    c.created_at,
    c.last_message_at,
    coalesce(om.user_id, auth.uid()) as other_user_id,
    case when p.id is null then null else jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'full_name', p.full_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio,
      'website', p.website,
      'location', p.location,
      'is_verified', p.is_verified,
      'is_business_verified', p.is_business_verified,
      'is_premium', p.is_premium,
      'is_online', case
        when p.id = auth.uid() then p.is_online
        when public.has_accepted_spark(p.id) and p.online_status_visible then p.is_online
        else null end,
      'last_seen_at', case
        when p.id = auth.uid() then p.last_seen_at
        when public.has_accepted_spark(p.id) and p.last_seen_visible then p.last_seen_at
        else null end,
      'created_at', p.created_at
    ) end as other_user,
    lm.content as latest_content,
    lm.content_type as latest_content_type,
    lm.deleted_at as latest_deleted_at,
    (
      select count(*)::integer from (
        select 1
        from public.messages um
        where um.chat_id = m.chat_id
          and um.sender_id <> auth.uid()
          and not exists (
            select 1 from public.message_receipts r
            where r.message_id = um.id
              and r.user_id = auth.uid()
              and r.status = 'read'
          )
        order by um.created_at desc
        limit 100
      ) capped
    ) as unread_count
  from public.chat_members m
  join public.chats c on c.id = m.chat_id
  left join public.chat_members om
    on om.chat_id = m.chat_id and om.user_id <> auth.uid()
  left join public.profiles p
    on p.id = coalesce(om.user_id, auth.uid())
  left join lateral (
    select l.content, l.content_type, l.deleted_at
    from public.messages l
    where l.chat_id = m.chat_id
    order by l.created_at desc
    limit 1
  ) lm on true
  where m.user_id = auth.uid()
  order by c.last_message_at desc nulls last, c.created_at desc;
$$;

revoke execute on function public.get_chat_list() from public;
grant execute on function public.get_chat_list() to authenticated;

-- ═══════════════════════════════════════════════════════════════════════════
-- F8 — avatars bucket: close the direct client write path
-- ═══════════════════════════════════════════════════════════════════════════
-- POST /api/avatar (service role) is now the only writer. Public read
-- stays (avatars load with no auth headers); owner-only DELETE stays
-- (no client code deletes avatars today).
drop policy if exists "avatars_insert_own_path" on storage.objects;
drop policy if exists "avatars_update_own_path" on storage.objects;

-- ═══════════════════════════════════════════════════════════════════════════
-- F9 — send_spark_request(): 0039 body carried forward + who_can_spark
-- ═══════════════════════════════════════════════════════════════════════════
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
  v_who text;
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

  -- 0061 (F9): the receiver's "Who Can Send Sparks" setting. 'nobody'
  -- refuses new inbound requests. This sits AFTER the auto-accept
  -- above: if the receiver already sent YOU a pending request,
  -- answering it is not a new inbound request. The message is the
  -- same generic one as the blocked refusal, so the sender cannot
  -- tell a closed setting apart from a block.
  select who_can_spark into v_who from public.profiles where id = p_receiver_id;
  if v_who = 'nobody' then
    perform public.log_security_event('spark_refused',
      jsonb_build_object('reason', 'receiver_not_accepting_sparks', 'receiver_id', p_receiver_id::text));
    return jsonb_build_object('ok', false, 'error_code', 'not_accepting_sparks', 'message', 'Unable to send request to this user');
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

-- New error code added by this migration:
--   not_accepting_sparks — 'Unable to send request to this user'

-- ═══════════════════════════════════════════════════════════════════════════
-- F9 — mark_chat_read(): 0058 body carried forward + read_receipts check
-- ═══════════════════════════════════════════════════════════════════════════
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
  v_receipts boolean;
begin
  if not public.is_chat_member(p_chat_id) then
    return 0;
  end if;

  -- 0058 (F3): suspended / banned callers write no receipts.
  v_status := public.caller_account_status();
  if v_status in ('suspended', 'banned') then
    return 0;
  end if;

  -- 0061 (F9): the reader's own "Read Receipts" setting. Off means
  -- your reads are never written, so nobody can see them. Returns 0,
  -- like the not-a-member case (the badge simply does not clear —
  -- nothing is owed to a reader who turned receipts off).
  select read_receipts_enabled into v_receipts
  from public.profiles where id = auth.uid();
  if v_receipts is not true then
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

-- ═══════════════════════════════════════════════════════════════════════════
-- F9 — triggers: skip 'read' receipts and typing rows the owner disabled
-- ═══════════════════════════════════════════════════════════════════════════
-- A BEFORE INSERT trigger returning NULL silently skips the row (no
-- error for the caller). That matters because both write paths live
-- in files this fix does not touch: the markChatRead fallback upsert
-- (services/chat-service.ts) and setTyping()
-- (services/message-service.ts). The RPC check above is the main
-- gate; these triggers are the backstop for the direct-write paths.
create or replace function public.skip_read_receipt_when_disabled()
returns trigger as $$
declare
  v_enabled boolean;
begin
  if new.status <> 'read' then
    return new;
  end if;
  select read_receipts_enabled into v_enabled
  from public.profiles where id = new.user_id;
  if v_enabled is not true then
    return null;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_skip_read_receipt_when_disabled on public.message_receipts;
create trigger trg_skip_read_receipt_when_disabled
  before insert on public.message_receipts
  for each row execute function public.skip_read_receipt_when_disabled();

create or replace function public.skip_typing_when_disabled()
returns trigger as $$
declare
  v_enabled boolean;
begin
  select typing_indicator_enabled into v_enabled
  from public.profiles where id = new.user_id;
  if v_enabled is not true then
    return null;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_skip_typing_when_disabled on public.typing_status;
create trigger trg_skip_typing_when_disabled
  before insert on public.typing_status
  for each row execute function public.skip_typing_when_disabled();

-- Residual, stated plainly: a typing row written BEFORE the owner
-- turned the toggle off stays visible until the client deletes it
-- (stop typing) or the typing cleanup prunes it. The trigger only
-- stops NEW rows. Turning the toggle off therefore takes effect for
-- new typing immediately, and for an already-shown indicator within
-- the cleanup window.

-- ═══════════════════════════════════════════════════════════════════════════
-- F9 — receipts SELECT policy: the reverse half of Read Receipts
-- ═══════════════════════════════════════════════════════════════════════════
-- A viewer who turned receipts off does not see 'read' rows at all,
-- so their own sent messages never show blue ticks (the WhatsApp
-- rule, both ways). 'delivered' rows are unaffected.
drop policy if exists "receipts_select_chat_member" on public.message_receipts;
create policy "receipts_select_chat_member"
  on public.message_receipts for select
  to authenticated
  using (
    exists (
      select 1 from public.messages m
      where m.id = message_receipts.message_id
        and public.is_chat_member(m.chat_id)
    )
    and (
      message_receipts.status <> 'read'
      or exists (
        select 1 from public.profiles p
        where p.id = auth.uid() and p.read_receipts_enabled
      )
    )
  );
