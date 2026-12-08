-- ============================================================================
-- Sparks — Migration 0055: "Show my Sparks count" setting + friend-only total
-- ──────────────────────────────────────────────────────────────────────────
-- OWNER DECISION (2026-12-08, Snapchat-like rule):
--   The Sparks count on a profile is NOT public to everyone. It is a
--   setting the user chooses, and only accepted friends can see it.
--     • profiles.show_sparks_count — boolean, default true (visible to
--       friends). Toggled in Settings → Privacy ("Show my Sparks count").
--     • get_visible_spark_total(p_user_id) — the ONLY way a client reads
--       another user's total. Returns the total when the caller may see
--       it, NULL when they may not. The rule, enforced server-side:
--         – the caller IS the owner → always sees it (your own score is
--           yours; the setting only gates what OTHER people see);
--         – otherwise the owner's setting must be ON, AND there must be
--           an accepted Spark connection between caller and owner
--           (either direction);
--         – a stranger, or anyone when the setting is OFF, gets NULL —
--           and the client then shows NO stat at all (no placeholder,
--           no zero, nothing leaks).
--   Why an RPC: spark_point_balances is owner-or-admin SELECT only
--   (migration 0050) — a client can never read another user's total
--   directly, and must never be able to. This SECURITY DEFINER function
--   is the one narrow, rule-checked window.
--   The detailed "Why I earned" history stays owner-only (unchanged).
-- ============================================================================

alter table public.profiles
  add column if not exists show_sparks_count boolean not null default true;

comment on column public.profiles.show_sparks_count is
  'Owner choice (Settings → Privacy): when true, accepted friends can see this user''s Sparks total on their profile; when false, nobody but the owner sees it. Default true.';

create or replace function public.get_visible_spark_total(p_user_id uuid)
returns integer as $$
declare
  v_caller uuid := auth.uid();
  v_show boolean;
  v_friend boolean;
begin
  if v_caller is null then
    return null;
  end if;

  -- Your own total is always yours to see.
  if v_caller = p_user_id then
    return coalesce((select total from public.spark_point_balances where user_id = p_user_id), 0);
  end if;

  -- The owner's setting must be ON …
  select show_sparks_count into v_show from public.profiles where id = p_user_id;
  if v_show is not true then
    return null;
  end if;

  -- … and the viewer must be an accepted friend (either direction).
  select exists (
    select 1 from public.spark_requests
    where status = 'accepted'
      and ((sender_id = v_caller and receiver_id = p_user_id)
        or (sender_id = p_user_id and receiver_id = v_caller))
  ) into v_friend;
  if not v_friend then
    return null;
  end if;

  return coalesce((select total from public.spark_point_balances where user_id = p_user_id), 0);
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

comment on function public.get_visible_spark_total(uuid) is
  'Friend-gated read of a user''s Sparks total for the profile stats row. Returns the total when the caller is the owner, or when the owner''s show_sparks_count setting is ON and the caller is an accepted Spark friend; otherwise NULL (client shows no stat at all). The only way to read another user''s total — spark_point_balances stays owner-only.';

revoke all on function public.get_visible_spark_total(uuid) from public;
grant execute on function public.get_visible_spark_total(uuid) to authenticated;
