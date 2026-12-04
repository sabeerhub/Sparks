-- ============================================================================
-- Sparks — Migration 0016: orphan-upload cleanup + service_role-only
-- grants for the cleanup functions (T9 + T10)
-- ─────────────────────────────────────────────────────────────────────────
-- T9 — orphan cleanup. The upload lands in Storage BEFORE the message
-- RPC runs (SYSTEM-ANALYSIS.md §3.4), so a failed send leaves a file
-- with no message pointing at it. cleanup_orphaned_uploads() deletes
-- chat-media objects older than 24 hours that no message references.
--   Window chosen: 24 hours. A legitimate upload is referenced by its
--   message within seconds of landing, so 24 hours is far past any
--   in-flight send/retry; it also matches the daily cron schedule
--   (vercel.json) — one cleanup run per day catches everything that
--   aged out since the last run.
--   Only objects with NO message referencing them are deleted, so a
--   soft-deleted message (which keeps its media_path) still protects
--   its file, and a file uploaded seconds ago is untouched.
-- DOCUMENTED RESIDUAL (same class as Wave E, 0014): deleting a
-- storage.objects row removes the metadata, so no URL or signed URL
-- can ever be issued for that file again — but it does NOT delete the
-- underlying file bytes from the storage backend; only the Storage
-- API does that. Orphan bytes may therefore remain in the bucket
-- backend, unreachable, until purged via the dashboard / Storage API.
-- Recorded here, not hidden.
--
-- T10 — real prune, access control. cleanup_stale_typing_status() and
-- prune_rate_log() (0003) and prune_call_rate_log() (0009, Wave A)
-- were SECURITY DEFINER with no grants, so they were callable by
-- anyone (functions default to EXECUTE for PUBLIC) — and called by
-- no one: the cron route they were written for did not exist. Now:
--   - EXECUTE is revoked from PUBLIC on all four cleanup functions
--     (this one included) and granted to service_role ONLY — never
--     to authenticated, never to anon. Only the cron route, which
--     runs with the service-role key server-side, can call them.
--   - The cron route (app/api/cron/cleanup/route.ts) calls all four.
--
-- DEPLOY ORDER: run this migration in the Supabase SQL Editor AFTER
-- 0015, then deploy the app code (which adds the cron route and
-- vercel.json). Until the migration runs, the cron route's RPC calls
-- fail with "permission denied" and the route returns 500 — the
-- cleanup simply does not happen yet; nothing else breaks.
--
-- LOCAL ONLY — like 0006–0015, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── 1. cleanup_orphaned_uploads ────────────────────────────────────────────
create or replace function public.cleanup_orphaned_uploads()
returns integer as $$
declare
  v_deleted integer;
begin
  -- SECURITY DEFINER bypasses Storage RLS: the function itself is the
  -- access control (service_role only, see the grants below), and the
  -- WHERE clause is the safety — bucket + age + "no message points
  -- at it". Returns how many objects were removed, for the cron log.
  delete from storage.objects o
  where o.bucket_id = 'chat-media'
    and o.created_at < now() - interval '24 hours'
    and not exists (
      select 1 from public.messages m where m.media_path = o.name
    );

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$ language plpgsql security definer set search_path = public, storage, pg_temp;

-- ─── 2. Cleanup functions are service_role only ─────────────────────────────
-- Revoke the default PUBLIC execute first (a function created without
-- an explicit grant is executable by everyone), then grant to
-- service_role only. The cron route is the sole caller.
revoke execute on function public.cleanup_stale_typing_status() from public;
revoke execute on function public.prune_rate_log() from public;
revoke execute on function public.prune_call_rate_log() from public;
revoke execute on function public.cleanup_orphaned_uploads() from public;

grant execute on function public.cleanup_stale_typing_status() to service_role;
grant execute on function public.prune_rate_log() to service_role;
grant execute on function public.prune_call_rate_log() to service_role;
grant execute on function public.cleanup_orphaned_uploads() to service_role;

-- No CREATE POLICY in this migration: the functions are the access
-- control (service_role grant only), so the DROP POLICY rule does not
-- apply here.
