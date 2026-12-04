-- ============================================================================
-- Sparks — Migration 0023: Realtime publication (drift, §6)
-- ─────────────────────────────────────────────────────────────────────────
-- SYSTEM-ANALYSIS.md §6: the app subscribes to postgres_changes on
-- five tables, but the migrations only add spark_requests (0005) and
-- calls (0006) to the supabase_realtime publication. If the live
-- database was built from these migrations alone, live message /
-- typing / receipt / reaction / profile updates silently receive
-- nothing — the app would only update on refresh.
--
-- Subscriptions, read from the code (every postgres_changes listener):
--   • messages          — hooks/useRealtime.ts useRealtimeMessages
--                         (INSERT + UPDATE, per chat)
--   • typing_status     — hooks/useRealtime.ts useTypingIndicator
--                         (all events, per chat)
--   • profiles          — hooks/useRealtime.ts useProfilePresence
--                         (UPDATE, per user — the chat header's
--                         online dot / "Last seen")
--   • message_reactions — app/(chat)/chats/[chatId]/page.tsx
--                         (all events, per chat — NOT in useRealtime.ts)
--   • message_receipts  — hooks/useRealtime.ts useReceiptUpdates
--                         (all events, per chat)
-- spark_requests (0005) and calls (0006) are already in the
-- publication and are NOT touched here.
--
-- Idempotency: ALTER PUBLICATION ... ADD TABLE ERRORS if the table is
-- already in the publication, so a plain ADD TABLE would fail on
-- re-run — and would fail outright on a live database where the
-- tables were added by hand in the dashboard. The DO block below
-- checks pg_publication_tables first and only adds tables that are
-- missing, so this migration is safe to run twice and safe to run
-- after a hand-fixed live database.
--
-- ⚠️ VERIFY LIVE — whether these tables are in the live publication
-- cannot be verified from this repo. After applying, verify in the
-- SQL Editor:
--   select tablename from pg_publication_tables
--   where pubname = 'supabase_realtime' and schemaname = 'public'
--   order by tablename;
-- All seven tables (the five above + spark_requests + calls) must be
-- listed. Then verify live behaviour with two accounts: send a
-- message and watch it arrive without a refresh.
--
-- LOCAL ONLY — like 0006–0022, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'messages',
    'typing_status',
    'profiles',
    'message_reactions',
    'message_receipts'
  ] loop
    if not exists (
      select 1
      from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
