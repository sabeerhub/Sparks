-- ============================================================================
-- Sparks — Migration 0064: G1 + G2 + G3 (second Cloudflare security-audit run,
-- 2026-12-10 ~01:02 WAT; rating revised down to 7/10 in code)
-- ─────────────────────────────────────────────────────────────────────────
-- The second run confirmed the three HIGHs (F1–F3) genuinely hold, but
-- found three MEDIUMs only partly fixed. Each one is the same root
-- cause in a different place: a rule that lives in ONE path while a
-- second path to the same data was left open. The fix in every case
-- is to close the second path in the database, not in the browser —
-- the database is the security boundary, not the app.
--
--   G1 — reports can still be inserted directly, bypassing the 3/hr
--     cap. 0062 put the cap inside submit_report(), but the
--     reports_insert_own policy from 0041 was never dropped, so a
--     tampered client can POST /rest/v1/reports with any category,
--     target and reason and skip the duplicate rule, the rate cap
--     and the priority logic entirely. Fixed here the same way
--     messages (0058), calls and spark_requests were fixed: drop
--     the direct INSERT policy. submit_report() is the only writer
--     — it is SECURITY DEFINER, so it inserts past RLS. The
--     reporter's own-row SELECT policy stays: report-service.ts
--     reads its own rows only for the duplicate wording, and the
--     admin reads go through admin_* RPCs. No app code inserts a
--     report directly (verified by grep before writing this).
--
--   G2 — the shipped client defeats the read-receipts toggle, and
--     the toggle broke unread badges. Two holes, one cause:
--     message_receipts does TWO jobs and 0061 only gated one of
--     them. It is (a) the SHARED signal the sender sees (blue
--     ticks, Seen-by) and (b) the PRIVATE record get_chat_list()
--     uses to work out the unread badge. 0061 gated (a) in
--     mark_chat_read() and with a BEFORE INSERT trigger — but the
--     trigger never fired on the upsert path: markRead() and the
--     markChatRead() fallback upsert rows directly, and when a
--     'delivered' row already exists the upsert is an UPDATE, not
--     an INSERT, so the INSERT-only trigger never ran and the row
--     flipped to 'read' even with receipts off. And because the
--     toggle stopped rows being written at all, (b) broke too:
--     with no 'read' row, get_chat_list() counted every message as
--     unread forever — the regression the second audit found.
--     Fixed here by splitting the two jobs apart:
--       • Shared signal: a BEFORE UPDATE trigger now also skips
--         any transition to 'read' when the reader disabled
--         receipts (the INSERT trigger from 0061 stays). The
--         client no longer upserts 'read' receipts at all:
--         markRead() goes through a new mark_messages_read() RPC
--         and markChatRead() goes through mark_chat_read() only.
--         'delivered' rows are untouched — the toggle covers
--         reads, not delivery.
--       • Private record: chat_members.last_read_at — a column
--         that already existed and was already returned by
--         get_chat_list(), but was NEVER written by anything.
--         mark_chat_read() and mark_messages_read() now stamp it
--         on every read, even when receipts are off, because it is
--         the reader's own private state: it is never shown to the
--         other side. get_chat_list() now counts a message unread
--         only when it is newer than last_read_at AND has no 'read'
--         receipt — either record clears it, so neither path can
--         strand a badge. The migration backfills last_read_at
--         from existing 'read' receipts, so badges do not jump on
--         the day this lands.
--       • Fallback, kept honest: the Dec-7 history is that the RPC
--         has failed from the browser before while working through
--         the REST API, which is why the direct upsert fallback
--         was added. The fallback survives — but it now stamps
--         only the caller's own last_read_at (a private column on
--         their own membership row), never a receipt row. The
--         badge still clears when the RPC fails; the toggle still
--         holds.
--
--   G3 — profiles_public exposes is_online / last_seen_at to any
--     user and ignores profile_visibility. The view from 0063
--     copied PUBLIC_PROFILE_COLUMNS verbatim, including presence —
--     so a stranger could read anyone's online dot and last seen
--     straight from the view, past get_visible_presence() and past
--     the toggles. And the view runs as its owner (security_invoker
--     = false), so the RESTRICTIVE profile_visibility policy from
--     0061 never applied to it: a 'sparks_only' profile was hidden
--     from direct table reads but fully visible through the view.
--     Fixed here:
--       • is_online and last_seen_at are removed from the view.
--         Presence now comes only from get_visible_presence()
--         (chat header) and from the masked fields in
--         get_chat_list() (chat-list dot) — both already gated by
--         friendship + toggles. PUBLIC_PROFILE_COLUMNS drops the
--         two columns in the same release.
--       • The view now enforces profile_visibility itself, with
--         can_view_profile(), plus the two cases where a stranger
--         MUST still see a profile: a pending Spark request either
--         way (otherwise the request lists would go blank), and a
--         user the viewer blocked (otherwise the blocked list —
--         and unblocking — would go blank). Chats need an accepted
--         Spark, so chat participants are already covered by
--         can_view_profile(). Search now hides 'sparks_only'
--         strangers, as the 0061 policy always intended.
--     Live-presence freeze (regression from 0063): Realtime
--     postgres_changes on profiles is governed by the owner-only
--     SELECT policy, so useProfilePresence never receives another
--     user's updates. Fixed in the client in the same release:
--     the hook now polls get_visible_presence() every 15 seconds
--     while a chat is open (plus on focus), and keeps the
--     Realtime subscription only as a best-effort trigger. The
--     chat-list dot was never frozen — get_chat_list() is re-read
--     on receipt sync / focus.
--
-- DEPLOY ORDER: run this migration FIRST, then deploy the app code
-- immediately. The new code calls mark_messages_read(), which does
-- not exist until this lands; and the old code selects is_online /
-- last_seen_at from the view, which stops existing here — so
-- between the migration and the deploy, search and other-user
-- profile reads fail visibly (same convention as 0063). Chat list
-- (get_chat_list) is unaffected. Do NOT deploy the code first.
--
-- LOCAL ONLY — like 0006–0063, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local
-- Postgres) and must NOT be applied to live Supabase except by the
-- owner. The SQL has not been parsed against a real database.
-- ============================================================================

-- ═══════════════════════════════════════════════════════════════════════════
-- G1 — reports: drop the direct INSERT policy (RPC-only, like messages)
-- ═══════════════════════════════════════════════════════════════════════════
-- submit_report() (0062) is SECURITY DEFINER: it inserts past RLS, so
-- dropping this policy changes nothing for the app path — it only
-- closes the tampered-client path. The SELECT policy stays: the
-- reporter reads their own rows for the duplicate wording, and the
-- admin reads through admin_* RPCs. VERIFY LIVE after applying: the
-- live database once held a policy under a different name than the
-- migration said (avatars, 0058 apply) — list the policies on
-- public.reports and confirm no INSERT policy remains for
-- authenticated users.
drop policy if exists "reports_insert_own" on public.reports;

-- ═══════════════════════════════════════════════════════════════════════════
-- G2 — receipts: split the shared signal from the private read record
-- ═══════════════════════════════════════════════════════════════════════════

-- Backfill first: stamp last_read_at from the 'read' receipts that
-- already exist, so a chat a user has already read does not suddenly
-- show every message since the chat was created as unread. The
-- watermark is the newest message the user has a 'read' receipt for.
-- Rows with no 'read' receipt keep their existing last_read_at (the
-- membership creation time), which is the correct "never read" mark.
update public.chat_members cm
set last_read_at = greatest(
  cm.last_read_at,
  (
    select max(m.created_at)
    from public.messages m
    join public.message_receipts r on r.message_id = m.id
    where m.chat_id = cm.chat_id
      and r.user_id = cm.user_id
      and r.status = 'read'
  )
)
where exists (
  select 1
  from public.messages m
  join public.message_receipts r on r.message_id = m.id
  where m.chat_id = cm.chat_id
    and r.user_id = cm.user_id
    and r.status = 'read'
);

-- mark_chat_read(): 0061 body carried forward, plus the private
-- stamp. The stamp happens BEFORE the receipts-off return: a user
-- who turned receipts off still gets their own badge cleared, and
-- the stamp is never shown to the other side. Suspended / banned
-- callers still return 0 before any write, as in 0058.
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

  -- G2 (0064): private read record. This is the reader's own
  -- membership row, never shared — stamping it clears the reader's
  -- own unread badge even when receipts are off.
  update public.chat_members
  set last_read_at = now()
  where chat_id = p_chat_id and user_id = auth.uid();

  -- 0061 (F9): the reader's own "Read Receipts" setting. Off means
  -- your reads are never written as shared receipts, so nobody can
  -- see them. Returns 0, like the not-a-member case.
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

-- mark_messages_read(): the per-message twin of mark_chat_read(),
-- for markRead() in services/message-service.ts (called when a
-- message arrives while its chat is open). Same rules, per chat:
-- membership is checked from the message's own chat, the private
-- stamp is always written, shared 'read' receipts only when the
-- reader's toggle is ON. A message the caller sent, or in a chat
-- they are not a member of, is silently skipped — the caller gets
-- no oracle about which ids were real.
create or replace function public.mark_messages_read(p_message_ids uuid[])
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer := 0;
  v_added integer := 0;
  v_status text;
  v_receipts boolean;
  v_chat uuid;
begin
  if p_message_ids is null or cardinality(p_message_ids) = 0 then
    return 0;
  end if;

  -- 0058 (F3): suspended / banned callers write no receipts.
  v_status := public.caller_account_status();
  if v_status in ('suspended', 'banned') then
    return 0;
  end if;

  select read_receipts_enabled into v_receipts
  from public.profiles where id = auth.uid();

  -- One pass per chat the caller actually belongs to, over messages
  -- they did not send.
  for v_chat in
    select distinct m.chat_id
    from public.messages m
    where m.id = any(p_message_ids)
      and m.sender_id <> auth.uid()
      and public.is_chat_member(m.chat_id)
  loop
    -- G2: private stamp first, regardless of the toggle.
    update public.chat_members
    set last_read_at = now()
    where chat_id = v_chat and user_id = auth.uid();

    -- Shared receipts only when the toggle is ON.
    if v_receipts is true then
      insert into public.message_receipts (message_id, user_id, status, updated_at)
      select m.id, auth.uid(), 'read', now()
      from public.messages m
      where m.chat_id = v_chat
        and m.id = any(p_message_ids)
        and m.sender_id <> auth.uid()
      on conflict (message_id, user_id)
      do update set status = 'read', updated_at = now();
      get diagnostics v_added = row_count;
      v_count := v_count + v_added;
    end if;
  end loop;

  return v_count;
end;
$$;

comment on function public.mark_messages_read(uuid[]) is
  'G2 (0064): mark specific messages read, the per-message twin of mark_chat_read(). Stamps the caller''s private chat_members.last_read_at for each affected chat (always, even with read receipts off — that stamp is never shared), and writes shared ''read'' receipts only when the caller''s read_receipts_enabled is ON. Suspended / banned callers write nothing. Replaces the direct client upsert in markRead(), which bypassed the toggle through the UPDATE path.';

revoke all on function public.mark_messages_read(uuid[]) from public;
grant execute on function public.mark_messages_read(uuid[]) to authenticated;

-- G2 — BEFORE UPDATE backstop for the shared signal. The 0061
-- BEFORE INSERT trigger never fired on an upsert over an existing
-- 'delivered' row (that is an UPDATE), so a disabled reader's row
-- flipped to 'read' anyway. Returning NULL silently skips the
-- update, the same pattern as the INSERT trigger — the row stays
-- 'delivered'. SECURITY DEFINER RPCs run as postgres and are
-- unaffected by the current_user check, but they already refuse
-- when the toggle is off, so the trigger is purely a backstop for
-- direct writes. 'delivered' transitions are untouched: the toggle
-- covers reads, not delivery.
create or replace function public.skip_read_receipt_update_when_disabled()
returns trigger as $$
declare
  v_enabled boolean;
begin
  if new.status <> 'read' then
    return new;
  end if;
  -- A row that was already 'read' and is only being re-stamped is
  -- not a new disclosure — but a reader who turned receipts off
  -- after reading must not keep refreshing the shared signal, so
  -- the gate applies to every transition to 'read' alike.
  select read_receipts_enabled into v_enabled
  from public.profiles where id = new.user_id;
  if v_enabled is not true then
    return null;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_skip_read_receipt_update_when_disabled on public.message_receipts;
create trigger trg_skip_read_receipt_update_when_disabled
  before update on public.message_receipts
  for each row execute function public.skip_read_receipt_update_when_disabled();

-- G2 — get_chat_list(): 0061 body carried forward verbatim, except
-- the unread count. A message is unread only when it is newer than
-- the reader's private last_read_at AND has no 'read' receipt —
-- either record clears it. That is what fixes the badge regression
-- without weakening the toggle: the receipt half is still the
-- shared signal, the last_read_at half is private to the reader.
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
          and um.created_at > m.last_read_at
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
-- G3 — profiles_public: no presence, and profile_visibility enforced
-- ═══════════════════════════════════════════════════════════════════════════
-- Presence leaves the view entirely: is_online / last_seen_at are
-- gone, not masked to NULL — a column that is not there cannot leak.
-- The only presence a client sees is get_visible_presence() (chat
-- header, friend + toggle gated) and the masked fields inside
-- get_chat_list()'s other_user JSON (chat-list dot, same gate).
-- The view also stops ignoring profile_visibility. can_view_profile()
-- (0061) already decides it for direct table reads; the view runs as
-- its owner and bypassed that policy, so the rule is repeated here
-- in the WHERE clause. Two exceptions, both about the viewer's own
-- relationships, not the owner's settings: a pending Spark request
-- either way (the request lists must show who asked), and a user
-- the viewer blocked (the blocked list — and unblocking — must keep
-- working). Admin reads are unaffected: admin RPCs are SECURITY
-- DEFINER and read the profiles table, never this view.
-- CREATE OR REPLACE VIEW cannot drop columns, and 0064 removes
-- is_online / last_seen_at — so the view must be dropped first.
-- (The grants below are re-issued after the CREATE.)
drop view if exists public.profiles_public;
create view public.profiles_public as
select
  id,
  username,
  full_name,
  avatar_url,
  bio,
  website,
  location,
  is_verified,
  is_business_verified,
  is_premium,
  created_at
from public.profiles
where deletion_requested_at is null
  and (
    public.can_view_profile(auth.uid(), id)
    or exists (
      select 1 from public.spark_requests s
      where s.status = 'pending'
        and ((s.sender_id = auth.uid() and s.receiver_id = id)
          or (s.sender_id = id and s.receiver_id = auth.uid()))
    )
    or exists (
      select 1 from public.blocked_users b
      where b.blocker_id = auth.uid() and b.blocked_id = id
    )
  );

comment on view public.profiles_public is
  'G3 (0064): the public face of profiles. is_online / last_seen_at are GONE — presence comes only from get_visible_presence() and the masked get_chat_list() fields, both friend- and toggle-gated. The view now also enforces profile_visibility via can_view_profile(): ''everyone'' lets any signed-in user see the row, ''sparks_only'' only accepted friends. Exceptions: a pending Spark request either way (request lists must show who asked) and a user the viewer blocked (blocked list / unblocking must keep working). Closed accounts still have no row. NEVER add a sensitive column here — the view runs as its owner and bypasses the table RLS by design.';

revoke all on public.profiles_public from public;
grant select on public.profiles_public to authenticated;

-- ─── Live retest (run after applying, before calling this done) ───────────
--   G1: as a test account, POST /rest/v1/reports directly (reporter_id =
--     own id, any category/target) — must be refused (42501 / no INSERT
--     policy). submit_report() for a new target must still file, the
--     3rd report in an hour must still file, the 4th must be refused,
--     and a duplicate within 7 days must still return the open case.
--   G2: turn read receipts OFF on a test account, then (a) open a chat
--     with unread messages — the badge must clear; (b) send a message
--     from the other account and read it — no 'read' row may appear
--     (check message_receipts directly), and the sender must see no
--     blue tick; (c) as the same test account, upsert a 'read' receipt
--     directly over an existing 'delivered' row — the row must stay
--     'delivered'; (d) turn receipts back ON, open the chat — the
--     badge clears AND a 'read' row appears with blue ticks.
--   G3: as a test account, select is_online / last_seen_at from
--     profiles_public — the columns must not exist. Read a
--     'sparks_only' stranger's row through the view — no row. Read a
--     pending Spark requester's row — visible. Read a blocked user's
--     row — visible. Open a chat and watch the header: the online
--     dot / last seen must update within ~15 seconds of the other
--     account going online/offline.
