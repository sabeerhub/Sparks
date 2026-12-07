-- ============================================================================
-- Sparks — Migration 0031: fix mark_chat_read (remove broken logging)
-- ─────────────────────────────────────────────────────────────────────────
-- WHY: migration 0030 added a diagnostic log insert into security_events
-- with event_type 'mark_chat_read_called'. That value violates the
-- security_events_event_type_check constraint, so the insert fails and
-- the WHOLE function rolls back — no receipts are written and the RPC
-- returns HTTP 400. That is why the badge clears in the live view (the
-- app updates its local store) but comes back after a reload (no receipt
-- was ever saved). The instrumentation proved the app IS calling the RPC;
-- the logging itself was the bug. This migration restores the working
-- 0029 version of the function (no logging insert).
-- ============================================================================

create or replace function public.mark_chat_read(p_chat_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_count integer;
begin
  if not public.is_chat_member(p_chat_id) then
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
