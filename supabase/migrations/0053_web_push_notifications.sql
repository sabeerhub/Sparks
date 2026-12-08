-- ============================================================================
-- Sparks — Migration 0053: web push subscriptions
-- ─────────────────────────────────────────────────────────────────────────
-- Web Push (W3C Push API + VAPID) so a message or call pops a system
-- notification on the phone even when Sparks is closed and the browser
-- is closed. Two tables, both new:
--   1. push_subscriptions — one row per browser/device a user enabled
--      push on. endpoint is the push-service URL (unique: enabling
--      push again on the same browser upserts instead of duplicating).
--      p256dh / auth are the encryption keys from the PushSubscription
--      object. RLS: a user owns only their own rows.
--   2. push_deliveries — idempotency log, one row per push actually
--      sent. (recipient, kind, ref) is unique, so a replayed trigger
--      can never double-notify. The send route inserts first with ON
--      CONFLICT DO NOTHING and only sends when the row is new.
-- Nothing else changes. The sender is app/api/push/send (Node
-- runtime, web-push, VAPID keys from env) — see services/
-- push-service.ts. The VAPID private key is never in this repo.
-- ============================================================================

-- ─── 1. push_subscriptions ────────────────────────────────────────────────
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

create index if not exists idx_push_subscriptions_user
  on public.push_subscriptions (user_id);

alter table public.push_subscriptions enable row level security;

drop policy if exists "push_subscriptions_select_own" on public.push_subscriptions;
create policy "push_subscriptions_select_own"
  on public.push_subscriptions for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists "push_subscriptions_insert_own" on public.push_subscriptions;
create policy "push_subscriptions_insert_own"
  on public.push_subscriptions for insert
  to authenticated
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_update_own" on public.push_subscriptions;
create policy "push_subscriptions_update_own"
  on public.push_subscriptions for update
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists "push_subscriptions_delete_own" on public.push_subscriptions;
create policy "push_subscriptions_delete_own"
  on public.push_subscriptions for delete
  to authenticated
  using (user_id = auth.uid());

-- ─── 2. push_deliveries (idempotency log) ─────────────────────────────────
create table if not exists public.push_deliveries (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null,
  ref_id uuid not null,
  created_at timestamptz not null default now(),
  constraint push_deliveries_unique unique (recipient_id, kind, ref_id)
);

create index if not exists idx_push_deliveries_recipient
  on public.push_deliveries (recipient_id, created_at desc);

alter table public.push_deliveries enable row level security;
-- No policies on purpose: only the server (service role, which
-- bypasses RLS) reads and writes this table. Authenticated users get
-- nothing — that is the default-deny.
