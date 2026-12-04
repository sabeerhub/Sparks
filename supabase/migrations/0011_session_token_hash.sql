-- ============================================================================
-- Sparks — Migration 0011: store only a hash of the refresh token (T2)
-- ─────────────────────────────────────────────────────────────────────────
-- Before this migration, services/session-service.ts recordSession() wrote
-- the WHOLE Supabase refresh token — a bearer credential that signs in
-- as the user — into user_sessions.refresh_token_id. The column name
-- said "id" but the code stored the full token (SYSTEM-ANALYSIS.md §5
-- T2). Anyone who could read the database (service-role key holder,
-- dashboard user, a future SQL bug) owned every account at once, with
-- no password needed. RLS kept the rows owner-only, but a database
-- read must never be a full account takeover.
--
-- Fix: the table now holds only the SHA-256 hex hash of the refresh
-- token (refresh_token_hash), computed client-side with Web Crypto in
-- lib/session-token-hash.ts. A hash is one-way: a database read yields
-- no usable token. The hash is still enough to identify "this device"
-- — recordSession / touchSession / listSessions / revokeAllOtherSessions
-- all match rows by hash instead of by full token.
--
-- How the plain values leave the table, in this migration itself:
--   1. Add refresh_token_hash, backfill it IN SQL from the existing
--      plain tokens with pgcrypto (digest + hex encode) — so no
--      plain value needs to survive the migration, and no app code
--      has to read the old column to convert it.
--   2. DROP the plain-token column outright, and drop its index
--      (0004 idx_user_sessions_refresh_token). After this migration
--      no full refresh token exists in the table.
--
-- Deploy order is safe either way: recordSession() is best-effort and
-- never throws, so if the migration lands first the old code simply
-- fails to record the row (login still works), and if the new code
-- lands first its insert fails the same harmless way until the
-- migration is applied. New code + this migration together is the
-- working combination.
--
-- No RLS policy changes: the user_sessions policies (0002) are
-- owner-only for select/insert/update and are column-agnostic, so
-- they need no touch here.
-- ============================================================================

create extension if not exists "pgcrypto";

-- 1. New column + backfill from the plain tokens, in SQL.
alter table public.user_sessions
  add column if not exists refresh_token_hash text;

update public.user_sessions
  set refresh_token_hash = encode(digest(refresh_token_id, 'sha256'), 'hex')
  where refresh_token_hash is null
    and refresh_token_id is not null;

-- Every row had a token (the old column was NOT NULL), so the hash is
-- NOT NULL too — a row without a hash cannot be matched to a device.
alter table public.user_sessions
  alter column refresh_token_hash set not null;

comment on column public.user_sessions.refresh_token_hash is
  'SHA-256 hex hash of the Supabase refresh token for this device. The full token itself is NEVER stored (T2).';

-- 2. Remove the plain tokens and their index for good.
drop index if exists public.idx_user_sessions_refresh_token;

alter table public.user_sessions
  drop column if exists refresh_token_id;

-- 3. Re-create the lookup index on the hash instead of the plain token.
create index if not exists idx_user_sessions_refresh_token_hash
  on public.user_sessions (refresh_token_hash);
