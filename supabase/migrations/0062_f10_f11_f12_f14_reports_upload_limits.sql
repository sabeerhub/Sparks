-- Sparks — Migration 0062: report rate limit (F10) + log_security_event anon revoke (F12)
--
-- Two audit findings from the 2026-12-09 Cloudflare security audit
-- (research_notes/cloudflare-security-audit-20261209/NOTES.md).
-- Local only, not applied by this repo — same as every migration
-- before it. Apply with the Supabase CLI / dashboard, then deploy the
-- matching app code (route.ts, auth-service.ts) in the same release.
--
--   F10 — submit_report() had no rate limit: the 7-day duplicate rule
--     only blocks the SAME reporter + target + category twice. An
--     attacker could file unlimited reports across many targets and
--     all six categories, burying real reports. Fixed here, inside
--     submit_report(): 3 reports per rolling hour and 10 per rolling
--     24 hours per user, counted on rows actually created — a
--     duplicate return consumes nothing. The 7-day duplicate rule is
--     unchanged.
--
--   F12 — log_security_event() was granted to anon, with no throttle,
--     so anyone on the internet could flood the audit log. Fixed
--     here two ways: (1) the anon grant is revoked — only
--     authenticated callers (and server-side callers) may log now;
--     (2) the function itself silently drops log rows past 30 per
--     user per minute, so one signed-in account cannot flood it
--     either. The function still never throws.
--     The one legitimate anonymous caller was the login-failed path
--     (services/auth-service.ts, which has no session yet when a
--     sign-in fails). That path moves server-side instead of dying:
--     the browser now calls POST /api/auth/log-login-failed, and the
--     username-login Edge Function logs its own failures with the
--     service-role key. Both server paths call this same function,
--     so the single-writer rule still holds.
--
--   F11 + F14 are code-only fixes in app/api/upload/route.ts (same
--   release, no SQL): F11 rejects on Content-Length before
--   formData() buffers the body; F14 sniffs the WHOLE file for
--   .txt/.csv instead of only the first 8 KB. (F14's other half —
--   MP4 video brands misread as audio — was already fixed by 0059;
--   verified in route.ts before writing this.)
--
-- Nothing here touches 0058 or 0059. No other function is redefined.

-- ═══ F10: submit_report — 0041 body, carried forward unchanged ═══
-- ─── except the rate-limit block before the INSERT. ─────────────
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

  -- F10 rate limit (audit 2026-12-09): 3 reports per rolling hour,
  -- 10 per rolling 24 hours, per reporter. Counted on rows actually
  -- created — the duplicate return above consumes nothing, and a
  -- refused report consumes nothing either. The caps are deliberately
  -- generous for a real user (nobody files 3 genuine reports in an
  -- hour) and tight enough that one account cannot bury the queue.
  if (select count(*) from public.reports
       where reporter_id = v_caller
         and created_at > now() - interval '1 hour') >= 3 then
    raise exception 'Too many reports — please wait a while before reporting again';
  end if;

  if (select count(*) from public.reports
       where reporter_id = v_caller
         and created_at > now() - interval '24 hours') >= 10 then
    raise exception 'You have filed the maximum number of reports for today — try again tomorrow';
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
  'File a report (Phase 4, plan §6.1 step 1). Returns the new report id, or the existing open case id when the same reporter+target+category was already reported within 7 days. Attaching a message copies THAT message''s text into report_evidence — never a chat read. F10 (0062): at most 3 reports per rolling hour and 10 per rolling 24 hours per reporter.';

revoke all on function public.submit_report(uuid, uuid, text, text, boolean) from public;
grant execute on function public.submit_report(uuid, uuid, text, text, boolean) to authenticated;

-- ═══ F12: log_security_event — 0042 body, carried forward unchanged ═══
-- ─── except the per-user throttle and the revoked anon grant. ──────
-- The throttle counts the caller's own rows in the last 60 seconds
-- and silently drops past 30/minute. It only applies when
-- auth.uid() is set: server-side callers (service role, Edge
-- Functions) log with a null uid and are not throttled this way —
-- their volume is already bounded by the paths that call them
-- (Auth rate limits for failed sign-ins, admin-only RPCs for the
-- rest). The function still never throws.
create or replace function public.log_security_event(
  p_event_type text,
  p_details jsonb default null,
  p_severity text default 'low',
  p_source text default null
)
returns void as $$
declare
  v_severity text := 'low';
  v_source text := null;
begin
  if p_event_type is null or p_event_type not in (
    'send_blocked',
    'rate_limit_hit',
    'call_refused',
    'login_failed',
    'spark_refused',
    'login_pattern_suspicious',
    'account_creation_spike',
    'session_anomaly',
    'bot_like_activity',
    'password_reset_suspicious',
    'admin_access_attempt',
    'policy_violation_repeat',
    'upload_failed',
    'call_abuse',
    'admin_rate_limit'
  ) then
    return;
  end if;

  if p_details is not null and char_length(p_details::text) > 2000 then
    return;
  end if;

  if p_severity in ('informational', 'low', 'medium', 'high', 'critical') then
    v_severity := p_severity;
  end if;

  if p_source in ('rpc', 'middleware', 'client', 'cron', 'layout') then
    v_source := p_source;
  end if;

  -- F12 throttle: one signed-in account may not write more than 30
  -- log rows a minute. Past that, the row is silently dropped — the
  -- same never-throw rule as an invalid type. A tampered client
  -- flooding the log only ever fills its own 30 rows a minute.
  if auth.uid() is not null and (
    select count(*) from public.security_events
    where user_id = auth.uid()
      and created_at > now() - interval '60 seconds'
  ) >= 30 then
    return;
  end if;

  insert into public.security_events (user_id, event_type, details, severity, source)
  values (auth.uid(), p_event_type, coalesce(p_details, '{}'::jsonb), v_severity, v_source);
exception when others then
  return;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.log_security_event(text, jsonb, text, text) is
  'The only writer for security_events (0019, extended in 0042). Never throws; invalid types / oversized details are silently dropped. Severity defaults to low, source to null; both are validated against their allowlists. Never log an identifier, a token, a password, or message content. F12 (0062): the anon grant is revoked — only signed-in users and server-side callers may log — and one user may not write more than 30 rows a minute.';

-- F12: anonymous callers can no longer write to the audit log at all.
-- The only legitimate anonymous path (failed sign-ins) now logs
-- server-side: POST /api/auth/log-login-failed for email logins, and
-- the username-login Edge Function for username logins. Both call
-- this function with the service-role key.
revoke all on function public.log_security_event(text, jsonb, text, text) from public;
revoke execute on function public.log_security_event(text, jsonb, text, text) from anon;
grant execute on function public.log_security_event(text, jsonb, text, text) to authenticated;

-- Live verification (after applying, before trusting it):
--   -- F10: as a test account, file 3 reports against 3 different
--   --   targets; the 4th within the hour must be refused with
--   --   'Too many reports'. Filing the same reporter+target+
--   --   category twice within 7 days must still return the
--   --   existing case id, not a new row and not a rate error.
--   -- F12: as anon (no session), rpc log_security_event must be
--   --   refused (42501 / permission denied). A failed email sign-in
--   --   must still write one login_failed row; a failed username
--   --   sign-in must still write one login_failed row.
