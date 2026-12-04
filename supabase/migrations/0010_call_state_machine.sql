-- ============================================================================
-- Sparks — Migration 0010: call state machine (T6)
-- ─────────────────────────────────────────────────────────────────────────
-- Before this migration, calls_update_participant (0006) let EITHER
-- participant set ANY status on a call, and acceptCall / declineCall /
-- endCall / markCallMissed in services/call-service.ts wrote client-side
-- timestamps (answered_at / ended_at = new Date().toISOString()). There
-- was no state-machine check in the database and no check that the
-- caller is the one who ends or the callee is the one who accepts. A
-- caller could mark a call "accepted" that was never answered, or set
-- any duration by choosing the timestamps (SYSTEM-ANALYSIS.md §5 T6).
--
-- Fix: a BEFORE UPDATE trigger that enforces, server-side:
--   1. Legal status transitions only:
--        ringing  → accepted | declined | missed | ended
--        accepted → ended
--        declined | missed | ended are terminal (no further change)
--   2. Who may do what (roles decided from a grep of the app's only
--      caller, hooks/useCall.ts — the only file that calls the
--      call-service status functions):
--        - accept / decline: ONLY the callee. (acceptIncoming /
--          declineIncoming run on the callee's side only.)
--        - missed: ONLY the caller. (markCallMissed is called only by
--          the caller's 45-second ring timeout in startCall; the
--          callee's own ring timeout only resets local state and never
--          marks the row. So "no answer" is the caller's observation
--          to record.)
--        - ended: EITHER participant. (hangUp runs on both sides —
--          the caller cancelling while ringing, or either side hanging
--          up an accepted call.)
--   3. Timestamps are stamped server-side and client values ignored:
--        - answered_at = now() when status becomes accepted
--        - ended_at    = now() when status becomes declined / missed /
--          ended
--        - on any other update the stored timestamps are kept as-is —
--          a client-supplied answered_at / ended_at is overwritten
--          with the old value, never trusted.
--   4. Identity columns are immutable: caller_id, callee_id,
--      call_type and started_at may never change after insert.
--
-- What this trigger does NOT do: it does not touch the signaling
-- broadcast channel (T7, a later wave), and it does not change the
-- missed-call notification trigger (0006), which still fires on the
-- transition into 'missed'.
-- ============================================================================

create or replace function public.enforce_call_state_machine()
returns trigger as $$
begin
  -- Identity columns are immutable after insert.
  if new.caller_id is distinct from old.caller_id
     or new.callee_id is distinct from old.callee_id
     or new.call_type is distinct from old.call_type
     or new.started_at is distinct from old.started_at then
    raise exception 'Call participants, type and start time cannot be changed';
  end if;

  -- No status change: keep the stored timestamps — any client-supplied
  -- answered_at / ended_at on a status-less update is ignored.
  if new.status = old.status then
    new.answered_at := old.answered_at;
    new.ended_at := old.ended_at;
    return new;
  end if;

  -- Terminal states: once declined, missed or ended, the call is history.
  if old.status in ('declined', 'missed', 'ended') then
    raise exception 'Call is already % — it cannot change state', old.status;
  end if;

  -- Legal transitions + who may make them.
  if old.status = 'ringing' and new.status = 'accepted' then
    if auth.uid() <> old.callee_id then
      raise exception 'Only the callee can accept a call';
    end if;
    new.answered_at := now();
    new.ended_at := old.ended_at;
  elsif old.status = 'ringing' and new.status = 'declined' then
    if auth.uid() <> old.callee_id then
      raise exception 'Only the callee can decline a call';
    end if;
    new.answered_at := old.answered_at;
    new.ended_at := now();
  elsif old.status = 'ringing' and new.status = 'missed' then
    if auth.uid() <> old.caller_id then
      raise exception 'Only the caller can mark a call as missed';
    end if;
    new.answered_at := old.answered_at;
    new.ended_at := now();
  elsif new.status = 'ended' and old.status in ('ringing', 'accepted') then
    if auth.uid() <> old.caller_id and auth.uid() <> old.callee_id then
      raise exception 'Only a call participant can end a call';
    end if;
    new.answered_at := old.answered_at;
    new.ended_at := now();
  else
    raise exception 'Illegal call status transition: % -> %', old.status, new.status;
  end if;

  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists trg_enforce_call_state_machine on public.calls;
create trigger trg_enforce_call_state_machine
  before update on public.calls
  for each row execute function public.enforce_call_state_machine();
