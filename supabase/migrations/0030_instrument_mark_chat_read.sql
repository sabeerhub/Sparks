-- ============================================================================
-- Sparks — Migration 0030: instrument mark_chat_read (diagnostic, TEMPORARY)
-- ─────────────────────────────────────────────────────────────────────────
-- WHY: migration 0029's mark_chat_read RPC works when called directly
-- (returns 1, marks read), the app code calling it is confirmed live in
-- the served JS, yet the browser never writes a 'read' receipt for gm —
-- the app is not calling the RPC, or the call fails silently. The test
-- browser has no console, so the failure is invisible. This migration
-- makes the RPC log every call into security_events (which Kavi can read
-- from the DB), so the next browser test shows definitively whether the
-- app called it, for which chat, and what it returned.
--
-- The log row: event_type 'mark_chat_read_called', details
-- { chat_id, result_count, is_member }. result_count 0 + is_member false
-- means the caller is not a member (wrong chat id); result_count 0 +
-- is_member true means the chat had no unread messages; result_count > 0
-- means it marked that many. A missing row means the app never called it.
--
-- REMOVE this logging once the root cause is found (a follow-up migration
-- drops the insert). It writes one row per chat-open, which is low volume.
-- ============================================================================

create or replace function public.mark_chat_read(p_chat_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
  v_member boolean;
begin
  v_member := public.is_chat_member(p_chat_id);

  if not v_member then
    insert into public.security_events (user_id, event_type, details)
    values (auth.uid(), 'mark_chat_read_called',
            jsonb_build_object('chat_id', p_chat_id, 'result_count', 0, 'is_member', false));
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

  insert into public.security_events (user_id, event_type, details)
  values (auth.uid(), 'mark_chat_read_called',
          jsonb_build_object('chat_id', p_chat_id, 'result_count', v_count, 'is_member', true));

  return v_count;
end;
$$;

revoke all on function public.mark_chat_read(uuid) from public;
grant execute on function public.mark_chat_read(uuid) to authenticated;
