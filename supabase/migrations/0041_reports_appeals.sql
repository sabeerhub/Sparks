-- ============================================================================
-- Sparks — Migration 0041: Sparks Control Phase 4 — reports, evidence,
-- appeals (plan docs/admin-dashboard-plan-v2.md §2.5, §3.5, §6.1, §6.3,
-- §7.6; §12 Phase 4)
-- ─────────────────────────────────────────────────────────────────────────
-- WHAT IT DOES
--   1. `reports` — user reports (spam, harassment, impersonation,
--      threat, scam, other). Priority is computed by submit_report
--      from the category + a repeat-target bump — never an automatic
--      punishment: a report only ever sorts the queue; every
--      punishment is a human admin decision with a reason (§2.5).
--   2. `report_evidence` — the VOLUNTARILY SUBMITTED copy of a
--      reported message's text. The admin sees this copy ONLY — never
--      the surrounding chat, never the other person's messages, never
--      a chat read (§2.5, §8.4). RLS default-deny; admin reads via RPC.
--   3. `appeals` — one appeal per decision (report decision,
--      verification decline; suspension/ban appeal types exist in the
--      CHECK for the future, no RPC creates them in v1).
--   4. `report_notes` — internal case notes, admin-only, append-only.
--   5. Private bucket `report-evidence` (image evidence, future use;
--      submit_report only attaches message text in v1).
--   6. RPCs: submit_report, admin_list_reports, admin_get_report,
--      admin_resolve_report, admin_add_case_note,
--      appeal_report_decision, appeal_verification,
--      admin_list_appeals, admin_decide_appeal, admin_get_user_reports.
--
-- DEPENDENCIES — VERIFIED AGAINST THE REAL 0039/0040 ON DISK (they
-- landed while this migration was being written): apply in numeric
-- order, AFTER 0039 and 0040. This migration CALLS the Phase 2
-- functions log_admin_action, check_admin_rate_limit,
-- admin_warn_user, admin_suspend_user, admin_ban_user,
-- admin_unban_user — signatures verified in
-- 0039_overview_user_management.sql — and READS the Phase 2 table
-- user_warnings and the Phase 2 column profiles.account_status, and
-- the Phase 3 table verification_requests (0040). Two integration
-- facts that matter, both read from 0039 rather than assumed:
--   • The Phase 2 action functions return a jsonb ENVELOPE
--     {ok, error_code, message} and NEVER raise on refusal. A caller
--     that ignores the return value would record a ban that never
--     happened. Every call below checks ok and raises otherwise, so
--     a refused side effect rolls the whole resolution back.
--   • Fresh-sign-in checks use Phase 2's admin_fresh_auth(), NOT a
--     bare (auth.jwt() ->> 'auth_time')::timestamptz cast: 0039
--     documents that GoTrue mints auth_time as epoch seconds, so the
--     bare cast raises on real tokens. admin_fresh_auth() reads
--     auth_time (either form), the amr password timestamp, and the
--     session row, and fails closed.
--   • The notifications CHECK (0039) already contains 'report_update'
--     and 'appeal_update', seeded for this phase — the reporter /
--     appellant notifications below use those types.
--
-- WHAT IT DOES NOT DO (deliberately)
--   • No automatic punishment from report counts — there is no
--     trigger, job, or threshold that warns/suspends/bans anyone.
--     admin_resolve_report / admin_decide_appeal are the only paths
--     to a punishment, and both are human decisions with a reason.
--   • No chat-history access. admin_get_report returns ONLY the
--     submitted evidence copy. No RPC in this file reads the messages
--     table except submit_report, which copies the ONE message the
--     reporter chose to attach (and only when they are a member of
--     that message's chat).
--   • No impersonation, no password changes, no Spark ID, no Premium
--     Diamond grant path, no groups, no admin URL string.
--   • Notifications reuse the EXISTING notifications table with the
--     types Phase 2 seeded for this phase ('report_update' for the
--     reporter, 'appeal_update' for the appellant). This file does
--     NOT touch the notifications type CHECK.
--   • Evidence retention (case close + 90 days, plan §9.4) is a cron
--     prune — not built here; the retention review (INV-3) owns it.
--
-- LOCAL ONLY — like 0006–0038, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

create extension if not exists pgcrypto;

-- ─── 1. reports ─────────────────────────────────────────────────────────────
create table if not exists public.reports (
  id                uuid primary key default gen_random_uuid(),
  reporter_id       uuid references public.profiles(id) on delete set null,
  target_user_id    uuid references public.profiles(id) on delete set null,
  target_message_id uuid references public.messages(id) on delete set null,
  category          text not null
    check (category in ('spam', 'harassment', 'impersonation', 'threat', 'scam', 'other')),
  reason            text not null,
  status            text not null default 'open'
    check (status in ('open', 'investigating', 'resolved', 'dismissed')),
  priority          text not null default 'medium'
    check (priority in ('low', 'medium', 'high', 'critical')),
  assigned_to       uuid references public.profiles(id),
  resolved_by       uuid references public.profiles(id),
  resolved_at       timestamptz null,
  resolution        text null
    check (resolution is null or resolution in ('dismissed', 'warned', 'suspended', 'banned')),
  resolution_reason text null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

comment on table public.reports is
  'User reports for moderation (Phase 4, plan §3.5). Priority only sorts the queue — it never punishes anyone. A dismissed report can be re-opened only by a new report, never by editing the old one.';

alter table public.reports enable row level security;

-- The reporter may file their own report and read their own reports.
-- The admin reads reports through the admin_* RPCs (SECURITY DEFINER),
-- which return usernames only, never evidence content. No client
-- UPDATE/DELETE: a report is never edited in place — a decision is a
-- new state written by admin_resolve_report, and a re-open is a new
-- report.
drop policy if exists "reports_insert_own" on public.reports;
create policy "reports_insert_own"
  on public.reports for insert
  to authenticated
  with check (reporter_id = auth.uid());

drop policy if exists "reports_select_own_or_admin" on public.reports;
create policy "reports_select_own_or_admin"
  on public.reports for select
  to authenticated
  using (reporter_id = auth.uid() or public.is_admin(auth.uid()));

-- The updated_at trigger already exists (0001, set_updated_at()).
drop trigger if exists trg_reports_updated_at on public.reports;
create trigger trg_reports_updated_at
  before update on public.reports
  for each row execute function public.set_updated_at();

-- Queue sort (status, priority, created_at) + the duplicate check
-- (reporter, target, category, recency) + the target-history reads.
create index if not exists idx_reports_queue
  on public.reports (status, priority, created_at desc);
create index if not exists idx_reports_duplicate
  on public.reports (reporter_id, target_user_id, category, created_at desc);
create index if not exists idx_reports_target
  on public.reports (target_user_id, created_at desc);

-- ─── 2. report_evidence ─────────────────────────────────────────────────────
-- The submitted copy only. content_text holds the message text the
-- reporter chose to attach; storage_path holds a path in the private
-- report-evidence bucket (image evidence, future use — no RPC writes
-- it in v1). RLS on with NO policies: default-deny for every client.
-- Only the SECURITY DEFINER RPCs below write and read it.
create table if not exists public.report_evidence (
  id            uuid primary key default gen_random_uuid(),
  report_id     uuid not null references public.reports(id) on delete cascade,
  evidence_type text not null
    check (evidence_type in ('message_text', 'image', 'other')),
  content_text  text null,
  storage_path  text null,
  submitted_at  timestamptz not null default now()
);

comment on table public.report_evidence is
  'Voluntarily submitted evidence for a report (Phase 4, plan §3.5). A copy the reporter chose to submit — never a window into the chat. Admin-only read, via RPC. Retention: deleted on case close + 90 days (cron prune, plan §9.4).';

alter table public.report_evidence enable row level security;
-- Deliberately NO policies: default-deny. Writes go through
-- submit_report(); reads go through admin_get_report().

create index if not exists idx_report_evidence_report
  on public.report_evidence (report_id);

-- ─── 3. appeals ─────────────────────────────────────────────────────────────
create table if not exists public.appeals (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references public.profiles(id) on delete cascade,
  appeal_type     text not null
    check (appeal_type in ('suspension', 'ban', 'verification_decline', 'report_decision')),
  related_id      uuid null,
  reason          text not null,
  status          text not null default 'open'
    check (status in ('open', 'upheld', 'rejected')),
  decided_by      uuid references public.profiles(id),
  decided_at      timestamptz null,
  decision_reason text null,
  created_at      timestamptz not null default now()
);

comment on table public.appeals is
  'Appeals against admin decisions (Phase 4, plan §3.5, §6.3). One appeal per decision — the RPCs refuse a second appeal on the same decision. The original action stands while an appeal is open. Retention: 1 year after decision (plan §9.4).';

alter table public.appeals enable row level security;

drop policy if exists "appeals_insert_own" on public.appeals;
create policy "appeals_insert_own"
  on public.appeals for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "appeals_select_own_or_admin" on public.appeals;
create policy "appeals_select_own_or_admin"
  on public.appeals for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin(auth.uid()));
-- No client UPDATE/DELETE: an appeal is decided by admin_decide_appeal
-- only, and never edited afterwards.

create index if not exists idx_appeals_queue
  on public.appeals (status, created_at desc);
create index if not exists idx_appeals_user
  on public.appeals (user_id, created_at desc);
create index if not exists idx_appeals_related
  on public.appeals (appeal_type, related_id, created_at desc);

-- ─── 4. report_notes ────────────────────────────────────────────────────────
-- Internal case notes. Admin-only, append-only: no UPDATE/DELETE for
-- any client role, and no RPC updates or deletes a note either.
create table if not exists public.report_notes (
  id         uuid primary key default gen_random_uuid(),
  report_id  uuid not null references public.reports(id) on delete cascade,
  author_id  uuid not null references public.profiles(id),
  note       text not null,
  created_at timestamptz not null default now()
);

comment on table public.report_notes is
  'Internal moderation case notes (Phase 4, plan §2.5). Admin-only, append-only — never visible to users, never edited or deleted.';

alter table public.report_notes enable row level security;
-- Deliberately NO policies: default-deny. Writes go through
-- admin_add_case_note(); reads go through admin_get_report().

create index if not exists idx_report_notes_report
  on public.report_notes (report_id, created_at desc);

-- ─── 5. Private bucket 'report-evidence' ───────────────────────────────────
-- Same shape as the avatars bucket (0022), but PRIVATE: evidence is
-- never public. INSERT by the reporter, own path only
-- ({reporter_id}/{report_id}/{file}); SELECT and DELETE admin-only.
-- No UPDATE policy: evidence is never overwritten in place.
insert into storage.buckets (id, name, public)
values ('report-evidence', 'report-evidence', false)
on conflict (id) do nothing;

drop policy if exists "report_evidence_insert_own_path" on storage.objects;
create policy "report_evidence_insert_own_path"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'report-evidence'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "report_evidence_select_admin_only" on storage.objects;
create policy "report_evidence_select_admin_only"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'report-evidence'
    and public.is_admin(auth.uid())
  );

drop policy if exists "report_evidence_delete_admin_only" on storage.objects;
create policy "report_evidence_delete_admin_only"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'report-evidence'
    and public.is_admin(auth.uid())
  );

-- ─── 6. Shared helper ───────────────────────────────────────────────────────
-- Sensitive-action re-auth (plan §4.2): a password re-authentication
-- is valid for 10 minutes. The UI re-authenticates with the password
-- first (signInWithPassword refreshes the token), then calls the RPC.
-- The check itself is Phase 2's admin_fresh_auth() (0039) — it reads
-- auth_time in either form, the amr password timestamp, and the
-- session row, and fails closed. Do NOT re-implement it here with a
-- bare (auth.jwt() ->> 'auth_time')::timestamptz cast: 0039 documents
-- that GoTrue mints auth_time as epoch seconds, so that cast raises
-- on real tokens. This is an additional control on top of MFA, never
-- a substitute for it.
-- Priority rank, shared by the queue sort and its cursor paging:
-- critical first, then high, medium, low.
create or replace function public.report_priority_rank(p_priority text)
returns integer
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_priority
    when 'critical' then 0
    when 'high' then 1
    when 'medium' then 2
    else 3
  end;
$$;

comment on function public.report_priority_rank(text) is
  'Sort rank for a report priority: critical 0, high 1, medium 2, low 3. Used by the reports queue sort (priority, then oldest first).';

revoke all on function public.report_priority_rank(text) from public;
grant execute on function public.report_priority_rank(text) to authenticated;

-- ─── 7. submit_report ───────────────────────────────────────────────────────
-- A user reports another user, optionally attaching ONE message's text
-- as evidence. The evidence is a COPY of that message, made here, in
-- the database — the admin never reads the chat. The reporter must be
-- a member of the message's chat, and the message must be from the
-- reported user (or the target is derived from the message sender).
-- Duplicate rule (§2.5): same reporter + same target + same category
-- within 7 days with status open/investigating → the existing open
-- case id is returned, no new case is created.
create or replace function public.submit_report(
  p_target_user_id uuid,
  p_target_message_id uuid,
  p_category text,
  p_reason text,
  p_attach_message boolean
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_target uuid := p_target_user_id;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_existing uuid;
  v_report_id uuid;
  v_priority text;
  v_repeat integer;
  v_msg record;
begin
  if v_caller is null then
    raise exception 'Not signed in';
  end if;

  if p_category is null or p_category not in
    ('spam', 'harassment', 'impersonation', 'threat', 'scam', 'other') then
    raise exception 'Choose a category';
  end if;

  -- A report with no reason cannot be judged. 'other' especially
  -- needs the words — the category alone says nothing.
  if v_reason is null then
    raise exception 'Please say what happened';
  end if;

  -- When a message is attached, the copy comes from that message —
  -- and only when the reporter is a member of its chat. The target
  -- is the message's sender when no target was given, and must match
  -- the sender when one was given, so the evidence always belongs to
  -- the reported account.
  if p_target_message_id is not null then
    select m.id, m.chat_id, m.sender_id, m.content, m.content_type
    into v_msg
    from public.messages m
    where m.id = p_target_message_id;

    if not found then
      raise exception 'Message not found';
    end if;

    if not exists (
      select 1 from public.chat_members cm
      where cm.chat_id = v_msg.chat_id and cm.user_id = v_caller
    ) then
      raise exception 'Message not found';
    end if;

    if v_target is null then
      v_target := v_msg.sender_id;
    elsif v_target <> v_msg.sender_id then
      raise exception 'That message was not sent by the reported user';
    end if;
  end if;

  if v_target is null then
    raise exception 'Choose who to report';
  end if;

  if v_target = v_caller then
    raise exception 'You cannot report yourself';
  end if;

  if not exists (select 1 from public.profiles where id = v_target) then
    raise exception 'User not found';
  end if;

  -- Duplicate rule: link to the open case, do not create a new one.
  select id into v_existing
  from public.reports
  where reporter_id = v_caller
    and target_user_id = v_target
    and category = p_category
    and status in ('open', 'investigating')
    and created_at > now() - interval '7 days'
  order by created_at desc
  limit 1;

  if v_existing is not null then
    return v_existing;
  end if;

  -- Priority: threat/scam/impersonation start high; the rest start
  -- medium. A repeat target (2+ open reports against them, from
  -- anyone) bumps one level — to critical only when the category is
  -- threat/scam, otherwise capped at high. The bump sorts the queue;
  -- it never punishes anyone.
  v_priority := case when p_category in ('threat', 'scam', 'impersonation')
    then 'high' else 'medium' end;

  select count(*) into v_repeat
  from public.reports
  where target_user_id = v_target
    and status in ('open', 'investigating');

  if v_repeat >= 2 then
    if v_priority = 'medium' then
      v_priority := 'high';
    elsif p_category in ('threat', 'scam') then
      v_priority := 'critical';
    end if;
  end if;

  insert into public.reports
    (reporter_id, target_user_id, target_message_id, category, reason, priority)
  values
    (v_caller, v_target, p_target_message_id, p_category, v_reason, v_priority)
  returning id into v_report_id;

  -- The submitted copy: this message's text, and nothing else. No
  -- surrounding messages, no chat read — one row, one text.
  if coalesce(p_attach_message, false) and v_msg.id is not null
    and v_msg.content is not null then
    insert into public.report_evidence (report_id, evidence_type, content_text)
    values (v_report_id, 'message_text', v_msg.content);
  end if;

  return v_report_id;
end;
$$;

comment on function public.submit_report(uuid, uuid, text, text, boolean) is
  'File a report (Phase 4, plan §6.1 step 1). Returns the new report id, or the existing open case id when the same reporter+target+category was already reported within 7 days. Attaching a message copies THAT message''s text into report_evidence — never a chat read.';

revoke all on function public.submit_report(uuid, uuid, text, text, boolean) from public;
grant execute on function public.submit_report(uuid, uuid, text, text, boolean) to authenticated;

-- ─── 8. admin_list_reports ──────────────────────────────────────────────────
-- The moderation queue: priority first, then oldest first. Rows show
-- usernames only — never evidence content (served separately, by
-- admin_get_report). Cursor paging: p_cursor is the created_at of the
-- last row on the previous page. Because the sort is (priority,
-- created_at, id), a bare `created_at > cursor` filter would skip
-- lower-priority rows that predate the boundary, so the boundary row
-- is reconstructed first (the latest-in-sort-order row sharing the
-- cursor timestamp) and rows after it are returned. When no row
-- shares the cursor timestamp (e.g. it was deleted), the filter falls
-- back to created_at > cursor.
create or replace function public.admin_list_reports(
  p_status text,
  p_priority text,
  p_cursor timestamptz,
  p_limit int
)
returns setof jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_b_rank integer := null;
  v_b_id uuid := null;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_status is not null and p_status not in
    ('open', 'investigating', 'resolved', 'dismissed') then
    raise exception 'Invalid status filter';
  end if;
  if p_priority is not null and p_priority not in
    ('low', 'medium', 'high', 'critical') then
    raise exception 'Invalid priority filter';
  end if;

  if p_cursor is not null then
    select public.report_priority_rank(r.priority), r.id
    into v_b_rank, v_b_id
    from public.reports r
    where r.created_at = p_cursor
    order by public.report_priority_rank(r.priority) desc, r.id desc
    limit 1;
  end if;

  return query
  select jsonb_build_object(
    'id', r.id,
    'category', r.category,
    'priority', r.priority,
    'status', r.status,
    'reporter_username', rp.username,
    'target_username', tp.username,
    'created_at', r.created_at
  )
  from public.reports r
  left join public.profiles rp on rp.id = r.reporter_id
  left join public.profiles tp on tp.id = r.target_user_id
  where (p_status is null or r.status = p_status)
    and (p_priority is null or r.priority = p_priority)
    and (
      p_cursor is null
      or (v_b_rank is null and r.created_at > p_cursor)
      or (v_b_rank is not null and (
        public.report_priority_rank(r.priority) > v_b_rank
        or (public.report_priority_rank(r.priority) = v_b_rank
          and (r.created_at > p_cursor
            or (r.created_at = p_cursor and r.id > v_b_id)))
      ))
    )
  order by public.report_priority_rank(r.priority), r.created_at asc, r.id asc
  limit v_limit;
end;
$$;

comment on function public.admin_list_reports(text, text, timestamptz, int) is
  'Moderation queue (Phase 4, plan §7.6). Priority first, then oldest first, paged (limit ≤ 50). Rows carry usernames only — never evidence content.';

revoke all on function public.admin_list_reports(text, text, timestamptz, int) from public;
grant execute on function public.admin_list_reports(text, text, timestamptz, int) to authenticated;

-- ─── 9. admin_get_report ────────────────────────────────────────────────────
-- One case: the report, the SUBMITTED evidence copy only, the
-- target's history (upheld reports, warnings, account status, past
-- reports), and the internal case notes. No chat history beyond the
-- submitted copy — the evidence rows are the only message text this
-- function ever returns.
create or replace function public.admin_get_report(p_report_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_report record;
  v_upheld integer;
  v_warnings integer;
  v_status text;
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  select r.*, rp.username as reporter_username, tp.username as target_username
  into v_report
  from public.reports r
  left join public.profiles rp on rp.id = r.reporter_id
  left join public.profiles tp on tp.id = r.target_user_id
  where r.id = p_report_id;

  if not found then
    raise exception 'Report not found';
  end if;

  select count(*) into v_upheld
  from public.reports
  where target_user_id = v_report.target_user_id
    and status = 'resolved'
    and resolution in ('warned', 'suspended', 'banned');

  select count(*) into v_warnings
  from public.user_warnings
  where user_id = v_report.target_user_id;

  select account_status into v_status
  from public.profiles
  where id = v_report.target_user_id;

  return jsonb_build_object(
    'report', jsonb_build_object(
      'id', v_report.id,
      'category', v_report.category,
      'reason', v_report.reason,
      'status', v_report.status,
      'priority', v_report.priority,
      'reporter_username', v_report.reporter_username,
      'target_user_id', v_report.target_user_id,
      'target_username', v_report.target_username,
      'target_message_id', v_report.target_message_id,
      'assigned_to', v_report.assigned_to,
      'resolved_by', v_report.resolved_by,
      'resolved_at', v_report.resolved_at,
      'resolution', v_report.resolution,
      'resolution_reason', v_report.resolution_reason,
      'created_at', v_report.created_at,
      'updated_at', v_report.updated_at
    ),
    'evidence', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id,
        'evidence_type', e.evidence_type,
        'content_text', e.content_text,
        'storage_path', e.storage_path,
        'submitted_at', e.submitted_at
      ) order by e.submitted_at asc)
      from public.report_evidence e
      where e.report_id = p_report_id
    ), '[]'::jsonb),
    'target_history', jsonb_build_object(
      'upheld_reports_count', v_upheld,
      'warnings_count', v_warnings,
      'account_status', v_status,
      'reports', coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', h.id,
          'category', h.category,
          'status', h.status,
          'resolution', h.resolution,
          'created_at', h.created_at
        ) order by h.created_at desc)
        from (
          select id, category, status, resolution, created_at
          from public.reports
          where target_user_id = v_report.target_user_id
          order by created_at desc
          limit 20
        ) h
      ), '[]'::jsonb)
    ),
    'notes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id,
        'author_id', n.author_id,
        'author_username', ap.username,
        'note', n.note,
        'created_at', n.created_at
      ) order by n.created_at asc)
      from public.report_notes n
      left join public.profiles ap on ap.id = n.author_id
      where n.report_id = p_report_id
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.admin_get_report(uuid) is
  'One moderation case (Phase 4, plan §7.6). Returns the report, the submitted evidence copy ONLY, the target''s history, and the internal notes. Never chat history beyond the submitted copy.';

revoke all on function public.admin_get_report(uuid) from public;
grant execute on function public.admin_get_report(uuid) to authenticated;

-- ─── 10. admin_resolve_report ───────────────────────────────────────────────
-- The human decision (§6.1 steps 4–6): dismiss, warn, suspend, or
-- ban — each with a required reason. Suspend/ban require a fresh
-- sign-in within 10 minutes (admin_fresh_auth from 0039, plus the
-- Phase 2 functions' own re-auth). The punishment side effects reuse
-- the Phase 2 functions (which write their own audit rows — two audit
-- rows for one resolution is correct: the resolution + the action).
-- The reporter is notified in-app ("We looked at your report." +
-- "Action taken" / "No action needed") — never the punishment detail.
-- Dismiss is a decision too: recorded, reporter notified.
create or replace function public.admin_resolve_report(
  p_report_id uuid,
  p_resolution text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_report record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new_status text;
  v_side jsonb;
begin
  if not public.is_admin(v_admin) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(v_admin) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_resolution is null or p_resolution not in
    ('dismissed', 'warned', 'suspended', 'banned') then
    raise exception 'Choose a resolution';
  end if;
  if v_reason is null then
    raise exception 'A reason is required';
  end if;

  select * into v_report
  from public.reports
  where id = p_report_id
  for update;

  if not found then
    raise exception 'Report not found';
  end if;
  if v_report.status not in ('open', 'investigating') then
    raise exception 'Report already resolved';
  end if;

  -- Sensitive actions need a fresh sign-in first (Phase 2's
  -- admin_fresh_auth — see §6; never a bare auth_time cast).
  if p_resolution in ('suspended', 'banned') then
    if not public.admin_fresh_auth() then
      raise exception 'Re-authentication required — sign in again to continue';
    end if;
  end if;

  -- Side effects reuse the Phase 2 functions — never rebuilt here.
  -- They write their own audit rows and enforce their own re-auth.
  -- They return a jsonb envelope and NEVER raise on refusal, so the
  -- ok flag MUST be checked: an unchecked call would record a ban
  -- that never happened.
  if p_resolution = 'warned' then
    v_side := public.admin_warn_user(v_report.target_user_id, v_reason);
  elsif p_resolution = 'suspended' then
    v_side := public.admin_suspend_user(v_report.target_user_id, v_reason);
  elsif p_resolution = 'banned' then
    v_side := public.admin_ban_user(v_report.target_user_id, v_reason);
  end if;

  if p_resolution in ('warned', 'suspended', 'banned')
    and coalesce((v_side ->> 'ok')::boolean, false) is not true then
    raise exception '%', coalesce(v_side ->> 'message', 'Action failed');
  end if;

  v_new_status := case when p_resolution = 'dismissed' then 'dismissed' else 'resolved' end;

  update public.reports
  set status = v_new_status,
      resolved_by = v_admin,
      resolved_at = now(),
      resolution = p_resolution,
      resolution_reason = v_reason
  where id = p_report_id;

  perform public.log_admin_action(
    v_admin,
    'report_resolve',
    v_report.target_user_id,
    'report:' || p_report_id::text,
    v_reason,
    jsonb_build_object('status', v_report.status, 'resolution', v_report.resolution),
    jsonb_build_object('status', v_new_status, 'resolution', p_resolution)
  );

  -- Reporter notification: the outcome, not the punishment.
  -- Type 'report_update' was seeded for this phase by 0039.
  if v_report.reporter_id is not null then
    insert into public.notifications (user_id, type, title, body, related_user_id)
    values (
      v_report.reporter_id,
      'report_update',
      'We looked at your report.',
      case when p_resolution = 'dismissed' then 'No action needed.' else 'Action taken.' end,
      v_report.target_user_id
    );
  end if;

  return p_report_id;
end;
$$;

comment on function public.admin_resolve_report(uuid, text, text) is
  'Resolve a report (Phase 4, plan §6.1 steps 4–6). Dismissed | warned | suspended | banned, reason required; suspend/ban need a fresh sign-in within 10 minutes. Warn/suspend/ban reuse the Phase 2 functions. The reporter is notified without punishment detail.';

revoke all on function public.admin_resolve_report(uuid, text, text) from public;
grant execute on function public.admin_resolve_report(uuid, text, text) to authenticated;

-- ─── 11. admin_add_case_note ────────────────────────────────────────────────
-- Append-only internal note. No UPDATE/DELETE path exists for notes —
-- a wrong note is corrected by adding another note, never by editing.
create or replace function public.admin_add_case_note(
  p_report_id uuid,
  p_note text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_note_id uuid;
begin
  if not public.is_admin(v_admin) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(v_admin) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if v_note is null then
    raise exception 'Write the note first';
  end if;
  if char_length(v_note) > 2000 then
    raise exception 'Note is too long — maximum 2000 characters';
  end if;

  if not exists (select 1 from public.reports where id = p_report_id) then
    raise exception 'Report not found';
  end if;

  insert into public.report_notes (report_id, author_id, note)
  values (p_report_id, v_admin, v_note)
  returning id into v_note_id;

  perform public.log_admin_action(
    v_admin,
    'report_note',
    null,
    'report:' || p_report_id::text,
    left(v_note, 500),
    null,
    jsonb_build_object('note_id', v_note_id)
  );

  return v_note_id;
end;
$$;

comment on function public.admin_add_case_note(uuid, text) is
  'Append an internal case note (Phase 4, plan §2.5). Admin-only, append-only — no edit or delete path exists.';

revoke all on function public.admin_add_case_note(uuid, text) from public;
grant execute on function public.admin_add_case_note(uuid, text) to authenticated;

-- ─── 12. appeal_report_decision ─────────────────────────────────────────────
-- The affected user (the report's TARGET) appeals a decision made
-- against them. One appeal per decision: a second appeal on the same
-- decision is refused; a fresh appeal is allowed only after the case
-- is re-opened and decided again (the appeal must predate the current
-- resolved_at to count against this decision). Dismissed reports
-- cannot be appealed — nothing happened to anyone.
create or replace function public.appeal_report_decision(
  p_report_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_report record;
  v_appeal_id uuid;
begin
  if v_caller is null then
    raise exception 'Not signed in';
  end if;
  if v_reason is null then
    raise exception 'Please say why you are appealing';
  end if;

  select * into v_report
  from public.reports
  where id = p_report_id;

  if not found then
    raise exception 'Report not found';
  end if;
  if v_report.target_user_id is distinct from v_caller then
    raise exception 'Only the reported user can appeal this decision';
  end if;
  if v_report.status <> 'resolved' or v_report.resolution is null
    or v_report.resolution = 'dismissed' then
    raise exception 'There is no decision to appeal on this report';
  end if;

  if exists (
    select 1 from public.appeals a
    where a.appeal_type = 'report_decision'
      and a.related_id = p_report_id
      and a.created_at >= v_report.resolved_at
  ) then
    raise exception 'You already appealed this decision';
  end if;

  insert into public.appeals (user_id, appeal_type, related_id, reason)
  values (v_caller, 'report_decision', p_report_id, v_reason)
  returning id into v_appeal_id;

  return v_appeal_id;
end;
$$;

comment on function public.appeal_report_decision(uuid, text) is
  'Appeal a report decision (Phase 4, plan §6.3). The reported user only; one appeal per decision; dismissed reports cannot be appealed.';

revoke all on function public.appeal_report_decision(uuid, text) from public;
grant execute on function public.appeal_report_decision(uuid, text) to authenticated;

-- ─── 13. appeal_verification ────────────────────────────────────────────────
-- The declined verification requester appeals the decline. Phase 3
-- deliberately did not build this — Phase 4 owns it. Same one-appeal-
-- per-decision rule as appeal_report_decision, measured against the
-- request's decided_at.
create or replace function public.appeal_verification(
  p_request_id uuid,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_caller uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_request record;
  v_appeal_id uuid;
begin
  if v_caller is null then
    raise exception 'Not signed in';
  end if;
  if v_reason is null then
    raise exception 'Please say why you are appealing';
  end if;

  select * into v_request
  from public.verification_requests
  where id = p_request_id;

  if not found then
    raise exception 'Verification request not found';
  end if;
  if v_request.user_id is distinct from v_caller then
    raise exception 'Only the requester can appeal this decision';
  end if;
  if v_request.status <> 'declined' then
    raise exception 'Only a declined request can be appealed';
  end if;

  if exists (
    select 1 from public.appeals a
    where a.appeal_type = 'verification_decline'
      and a.related_id = p_request_id
      and a.created_at >= v_request.decided_at
  ) then
    raise exception 'You already appealed this decision';
  end if;

  insert into public.appeals (user_id, appeal_type, related_id, reason)
  values (v_caller, 'verification_decline', p_request_id, v_reason)
  returning id into v_appeal_id;

  return v_appeal_id;
end;
$$;

comment on function public.appeal_verification(uuid, text) is
  'Appeal a declined verification request (Phase 4, plan §7.4 — Phase 3 did not build this). The requester only; one appeal per decision.';

revoke all on function public.appeal_verification(uuid, text) from public;
grant execute on function public.appeal_verification(uuid, text) to authenticated;

-- ─── 14. admin_list_appeals ─────────────────────────────────────────────────
-- The appeals queue, newest first, with the linked case summarised:
-- for a report decision, the report's category + resolution; for a
-- verification decline, the request's badge + status. Cursor paging
-- on created_at (newest first).
create or replace function public.admin_list_appeals(
  p_status text,
  p_cursor timestamptz,
  p_limit int
)
returns setof jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_limit int := least(greatest(coalesce(p_limit, 25), 1), 50);
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_status is not null and p_status not in ('open', 'upheld', 'rejected') then
    raise exception 'Invalid status filter';
  end if;

  return query
  select jsonb_build_object(
    'id', a.id,
    'appeal_type', a.appeal_type,
    'status', a.status,
    'reason', a.reason,
    'user_id', a.user_id,
    'username', p.username,
    'created_at', a.created_at,
    'decided_by', a.decided_by,
    'decided_at', a.decided_at,
    'decision_reason', a.decision_reason,
    'case', case
      when a.appeal_type = 'report_decision' then jsonb_build_object(
        'kind', 'report',
        'report_id', r.id,
        'category', r.category,
        'resolution', r.resolution,
        'target_username', tp.username
      )
      when a.appeal_type = 'verification_decline' then jsonb_build_object(
        'kind', 'verification',
        'request_id', vr.id,
        'badge_id', vr.badge_id,
        'request_status', vr.status
      )
      else null
    end
  )
  from public.appeals a
  left join public.profiles p on p.id = a.user_id
  left join public.reports r on r.id = a.related_id and a.appeal_type = 'report_decision'
  left join public.profiles tp on tp.id = r.target_user_id
  left join public.verification_requests vr
    on vr.id = a.related_id and a.appeal_type = 'verification_decline'
  where (p_status is null or a.status = p_status)
    and (p_cursor is null or a.created_at < p_cursor)
  order by a.created_at desc, a.id desc
  limit v_limit;
end;
$$;

comment on function public.admin_list_appeals(text, timestamptz, int) is
  'Appeals queue (Phase 4, plan §7.6). Newest first, paged (limit ≤ 50), each appeal with its linked case summarised.';

revoke all on function public.admin_list_appeals(text, timestamptz, int) from public;
grant execute on function public.admin_list_appeals(text, timestamptz, int) to authenticated;

-- ─── 15. admin_decide_appeal ────────────────────────────────────────────────
-- upheld: the action stands, reason recorded. rejected: the action is
-- REVERSED — for a suspension/ban appeal, admin_unban_user (which
-- sets the account active; used for both unsuspend and unban); for a
-- verification decline, the request goes back to 'pending' with its
-- decision fields cleared; for a report decision, the report re-opens
-- AND, when the resolution had suspended or banned the target, the
-- account is restored too (a reversed ban that leaves the user banned
-- is not a reversal). A warning has no state to undo — the report
-- re-opening is the reversal there. Reversing a ban/suspension needs
-- a fresh sign-in within 10 minutes. The appellant is notified of
-- the outcome. A second appeal on the same decision is refused by
-- the appeal_* RPCs, not here.
create or replace function public.admin_decide_appeal(
  p_appeal_id uuid,
  p_decision text,
  p_reason text
)
returns uuid
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_admin uuid := auth.uid();
  v_appeal record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_report record;
  v_reverses_punishment boolean := false;
  v_side jsonb;
begin
  if not public.is_admin(v_admin) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(v_admin) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if p_decision is null or p_decision not in ('upheld', 'rejected') then
    raise exception 'Choose a decision';
  end if;
  if v_reason is null then
    raise exception 'A reason is required';
  end if;

  select * into v_appeal
  from public.appeals
  where id = p_appeal_id
  for update;

  if not found then
    raise exception 'Appeal not found';
  end if;
  if v_appeal.status <> 'open' then
    raise exception 'Appeal already decided';
  end if;

  -- Does this reversal undo a ban or a suspension? That decides
  -- whether a fresh sign-in is required first.
  if p_decision = 'rejected' then
    if v_appeal.appeal_type in ('suspension', 'ban') then
      v_reverses_punishment := true;
    elsif v_appeal.appeal_type = 'report_decision' then
      select * into v_report
      from public.reports
      where id = v_appeal.related_id;
      if found and v_report.resolution in ('suspended', 'banned') then
        v_reverses_punishment := true;
      end if;
    end if;
  end if;

  if v_reverses_punishment then
    if not public.admin_fresh_auth() then
      raise exception 'Re-authentication required — sign in again to continue';
    end if;
  end if;

  update public.appeals
  set status = p_decision,
      decided_by = v_admin,
      decided_at = now(),
      decision_reason = v_reason
  where id = p_appeal_id;

  if p_decision = 'rejected' then
    if v_appeal.appeal_type in ('suspension', 'ban') then
      -- Envelope, never a raise: check ok, or the reversal did not happen.
      v_side := public.admin_unban_user(v_appeal.user_id, v_reason);
      if coalesce((v_side ->> 'ok')::boolean, false) is not true then
        raise exception '%', coalesce(v_side ->> 'message', 'Action failed');
      end if;
    elsif v_appeal.appeal_type = 'verification_decline' then
      update public.verification_requests
      set status = 'pending',
          decided_by = null,
          decided_at = null,
          decision_reason = null,
          updated_at = now()
      where id = v_appeal.related_id;
    elsif v_appeal.appeal_type = 'report_decision' and v_report.id is not null then
      -- Re-open the case for a second human look.
      update public.reports
      set status = 'open',
          resolved_by = null,
          resolved_at = null,
          resolution = null,
          resolution_reason = null
      where id = v_appeal.related_id;
      -- And undo the punishment the decision applied. A warning is a
      -- record, not a state — there is nothing to undo for it.
      -- Envelope, never a raise: check ok, or the reversal did not happen.
      if v_report.resolution in ('suspended', 'banned') then
        v_side := public.admin_unban_user(v_report.target_user_id, v_reason);
        if coalesce((v_side ->> 'ok')::boolean, false) is not true then
          raise exception '%', coalesce(v_side ->> 'message', 'Action failed');
        end if;
      end if;
    end if;
  end if;

  perform public.log_admin_action(
    v_admin,
    'appeal_decide',
    v_appeal.user_id,
    'appeal:' || p_appeal_id::text,
    v_reason,
    jsonb_build_object('status', 'open'),
    jsonb_build_object('status', p_decision, 'reversed', p_decision = 'rejected')
  );

  -- Appellant notification. Type 'appeal_update' was seeded for
  -- this phase by 0039.
  insert into public.notifications (user_id, type, title, body, related_user_id)
  values (
    v_appeal.user_id,
    'appeal_update',
    'Your appeal was reviewed.',
    case when p_decision = 'upheld'
      then 'The original decision stands.'
      else 'Your appeal was accepted and the decision was reversed.' end,
    null
  );

  return p_appeal_id;
end;
$$;

comment on function public.admin_decide_appeal(uuid, text, text) is
  'Decide an appeal (Phase 4, plan §6.3 step 4). Upheld: the action stands. Rejected: the action is reversed (unban/unsuspend, verification request back to pending, or report re-opened — plus unban when the report decision had suspended or banned). Reversing a ban/suspension needs a fresh sign-in within 10 minutes. The appellant is notified.';

revoke all on function public.admin_decide_appeal(uuid, text, text) from public;
grant execute on function public.admin_decide_appeal(uuid, text, text) to authenticated;

-- ─── 16. admin_get_user_reports ─────────────────────────────────────────────
-- The target's report history for the user detail page (Phase 2's
-- page calls this) and the verification queue (Phase 3 typed it in
-- types/index.ts as UserReportSummary[] — the shape below matches
-- that entry exactly: one row per report, newest first, limit 50).
-- The upheld-report count is derived from these rows by the caller
-- (rows with resolution warned/suspended/banned); there is no
-- separate count field, because the return type is a row set. No
-- evidence content, no reporter identities — the detail page shows
-- what was decided about this user, not who reported them.
create or replace function public.admin_get_user_reports(p_user_id uuid)
returns table (
  id uuid,
  category text,
  status text,
  resolution text,
  created_at timestamptz
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not public.is_admin(auth.uid()) then
    raise exception 'Not an admin';
  end if;
  if not public.check_admin_rate_limit(auth.uid()) then
    raise exception 'Too many admin actions — try again shortly';
  end if;

  if not exists (select 1 from public.profiles where id = p_user_id) then
    raise exception 'User not found';
  end if;

  return query
  select r.id, r.category, r.status, r.resolution, r.created_at
  from public.reports r
  where r.target_user_id = p_user_id
  order by r.created_at desc
  limit 50;
end;
$$;

comment on function public.admin_get_user_reports(uuid) is
  'A user''s report history for the user detail page and the verification queue (Phase 4, plan §2.5). One row per report (id, category, status, resolution, created_at), newest first, limit 50. The upheld count is derived from these rows (resolution warned/suspended/banned). No evidence content, no reporter identities.';

revoke all on function public.admin_get_user_reports(uuid) from public;
grant execute on function public.admin_get_user_reports(uuid) to authenticated;
