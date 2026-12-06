-- ============================================================================
-- Sparks — Migration 0029: mark_chat_read RPC (unread-badge fix)
-- ─────────────────────────────────────────────────────────────────────────
-- WHY THIS EXISTS
-- The unread badge never cleared live (2026-12-06). Opening a chat — or
-- long-pressing "Mark as read" — cleared the badge only in the local
-- store; a reload brought it straight back (Fresh Probe badge "2",
-- "must bb" 6, "Test guy" 15). Live evidence, read from the database:
-- the reader had ZERO 'read' receipts even after opening the chat twice.
-- The client-side upsert in markChatRead (select the other participant's
-- message ids, then upsert 'read' receipts) silently failed in the
-- browser — every error is swallowed by .catch(() => {}) — while the
-- IDENTICAL queries work fine through the REST API and the 'delivered'
-- upsert works in the app. The failure is client-side and not observable
-- from outside the browser (the controlled test browser has no console),
-- so the write is moved server-side where it cannot be blocked by
-- whatever is breaking the client upsert.
--
-- WHAT IT DOES
-- mark_chat_read(p_chat_id) marks EVERY message from other participants
-- in that chat as 'read' for the caller, in one upsert. Security definer,
-- so it bypasses RLS entirely; membership is checked explicitly with
-- is_chat_member (a non-member gets 0, not an error, so the UI stays
-- quiet). Returns how many messages were marked.
--
-- It also removes the old 200-message cap: the client version only
-- marked the most recent 200 messages from the other participant, so a
-- chat with a larger unread backlog could never clear its badge
-- (recorded residual in chat-service.ts). This version marks all of them.
--
-- DEPLOY ORDER: run this migration BEFORE deploying the code that calls
-- it (services/chat-service.ts markChatRead). The RPC must exist first.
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
  -- Only a member of the chat can mark it read. Non-members get 0.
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
