-- ============================================================================
-- Sparks — Migration 0024: spark_transactions stub table (drift, §6)
-- ─────────────────────────────────────────────────────────────────────────
-- SYSTEM-ANALYSIS.md §6: services/account-service.ts exportAccountData()
-- queries `spark_transactions` (select "*" where user_id = me), but NO
-- migration defines the table — so the export silently returns an
-- empty list for it, and the owner believes the export is complete
-- when it is not.
--
-- DECISION — option (a): create a minimal table. Option (b) (remove
-- the query from exportAccountData) was rejected, because the export
-- is the user's own data and the points system it belongs to is a
-- real, approved direction (docs/points-system-design.md, from the
-- product recommendations doc — build ALL except Spark ID). Deleting
-- the query would hide the gap instead of fixing it; a stub table
-- makes the export honest today and gives the points build a place
-- to land tomorrow.
--
-- What the stub IS: the columns exportAccountData needs — it selects
-- "*", so the table must exist with the columns the points feature
-- would write:
--   • id, user_id, amount (points delta; positive for earned,
--     negative for a future deduction), reason (why the points
--     moved, plain text), created_at.
-- What the stub is NOT: there is NO awarding logic anywhere. No
-- function writes to this table, no UI reads it, and no points are
-- earned. The real points ledger design (docs/points-system-design.md)
-- uses a DIFFERENT table name, `spark_point_events`, with an
-- append-only ledger and a SECURITY DEFINER award_sparks() RPC —
-- that design is still a draft awaiting the owner's yes, and this
-- stub must not be mistaken for it. When the points system is built,
-- it either adopts this table (and then the awarding RPC + the
-- history screen land with it) or builds spark_point_events per the
-- design doc and this stub is migrated/dropped — that is a
-- points-build decision, recorded here so nobody builds on the stub
-- by accident.
--
-- RLS: owner-only SELECT. No client INSERT/UPDATE/DELETE policy —
-- points must only ever be awarded server-side (SECURITY DEFINER
-- RPC, per the design doc), never by a client writing its own rows.
-- user_id references profiles(id) ON DELETE CASCADE, so account
-- deletion removes the rows — matching the to_regclass-guarded
-- delete in delete_own_account (0014), which now finds a real table
-- instead of skipping.
--
-- LOCAL ONLY — like 0006–0023, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- STUB — see header. No awarding logic writes to this table yet.
create table if not exists public.spark_transactions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles(id) on delete cascade,
  amount     integer not null,
  reason     text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_spark_transactions_user
  on public.spark_transactions (user_id, created_at desc);

alter table public.spark_transactions enable row level security;

-- Owner-only read: your own points history, nobody else's.
drop policy if exists "spark_transactions_select_own" on public.spark_transactions;
create policy "spark_transactions_select_own"
  on public.spark_transactions for select
  to authenticated
  using (user_id = auth.uid());

-- Deliberately NO insert/update/delete policy for clients: points are
-- awarded server-side only (future SECURITY DEFINER RPC, per
-- docs/points-system-design.md). A client that could insert its own
-- rows could give itself unlimited points.
