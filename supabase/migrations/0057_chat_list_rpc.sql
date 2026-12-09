-- 0057 — get_chat_list(): one-query chat list
-- ─────────────────────────────────────────────────────────────────────────
-- STATUS: NOT YET APPLIED. Run it with the owner's Supabase token
-- (Management API), then switch the client (services/chat-service.ts
-- fetchChatList) to a single rpc("get_chat_list") call. Until then the
-- client keeps using the current multi-query fetch — do NOT change the
-- client before this migration is live, or the chat list breaks.
--
-- WHY: fetchChatList does 2N+5 queries for N chats (2 per chat: latest
-- message + other-participant message ids), in 3 sequential rounds.
-- And the list is re-fetched on EVERY receipt write and EVERY app-focus
-- (hooks/useChatListReceiptSync.ts), so the N+1 is paid over and over.
-- For 10 chats that is ~25 separate requests from the phone just to
-- paint the list. This function returns the whole list in ONE query.
--
-- WHAT IT RETURNS (one row per chat the caller belongs to):
--   membership flags (is_pinned/is_muted/is_archived/last_read_at),
--   the chat row, the other participant's PUBLIC profile columns only
--   (as JSON — never select(*) so a future private column can't leak),
--   the latest message (content/content_type/deleted_at) for the preview,
--   and the unread count (other-participant messages with no 'read'
--   receipt for me, capped at 100 per chat — same cap as the client
--   today, so badges don't change).
--
-- SECURITY: SECURITY DEFINER so it can read across RLS in one query,
-- but it ONLY returns chats the caller belongs to (m.user_id =
-- auth.uid()) and takes NO user_id argument, so a caller can never ask
-- for someone else's list. Execute revoked from public, granted to
-- authenticated only (same pattern as 0055).
--
-- CLIENT NOTES (for the follow-up switch):
--   - Rows come ordered by last_message_at desc (the natural list order).
--   - other_user is NULL when the other participant's profile row is
--     missing — drop such rows, as fetchChatList does today.
--   - Apply the same preview text rules to latest_content /
--     latest_content_type / latest_deleted_at (deleted → "This message
--     was deleted", image → "Photo", voice → "Voice message",
--     file → "File", else the content).
--   - is_online still comes from presence (client-side), not this RPC.
--   - Dedupe duplicate self-chats client-side (keep the latest), as
--     fetchChatList v1.10.0 does today.

create or replace function public.get_chat_list()
returns table (
  chat_id uuid,
  is_pinned boolean,
  is_muted boolean,
  is_archived boolean,
  last_read_at timestamptz,
  chat_created_by uuid,
  is_group boolean,
  is_self_chat boolean,
  chat_created_at timestamptz,
  last_message_at timestamptz,
  other_user_id uuid,
  other_user jsonb,
  latest_content text,
  latest_content_type text,
  latest_deleted_at timestamptz,
  unread_count integer
)
language sql
security definer
stable
set search_path = public
as $$
  select
    m.chat_id,
    m.is_pinned,
    m.is_muted,
    m.is_archived,
    m.last_read_at,
    c.created_by,
    c.is_group,
    c.is_self_chat,
    c.created_at,
    c.last_message_at,
    coalesce(om.user_id, auth.uid()) as other_user_id,
    case when p.id is null then null else jsonb_build_object(
      'id', p.id,
      'username', p.username,
      'full_name', p.full_name,
      'avatar_url', p.avatar_url,
      'bio', p.bio,
      'website', p.website,
      'location', p.location,
      'is_verified', p.is_verified,
      'is_business_verified', p.is_business_verified,
      'is_premium', p.is_premium,
      'is_online', p.is_online,
      'last_seen_at', p.last_seen_at,
      'created_at', p.created_at
    ) end as other_user,
    lm.content as latest_content,
    lm.content_type as latest_content_type,
    lm.deleted_at as latest_deleted_at,
    (
      select count(*)::integer from (
        select 1
        from public.messages um
        where um.chat_id = m.chat_id
          and um.sender_id <> auth.uid()
          and not exists (
            select 1 from public.message_receipts r
            where r.message_id = um.id
              and r.user_id = auth.uid()
              and r.status = 'read'
          )
        order by um.created_at desc
        limit 100
      ) capped
    ) as unread_count
  from public.chat_members m
  join public.chats c on c.id = m.chat_id
  left join public.chat_members om
    on om.chat_id = m.chat_id and om.user_id <> auth.uid()
  left join public.profiles p
    on p.id = coalesce(om.user_id, auth.uid())
  left join lateral (
    select l.content, l.content_type, l.deleted_at
    from public.messages l
    where l.chat_id = m.chat_id
    order by l.created_at desc
    limit 1
  ) lm on true
  where m.user_id = auth.uid()
  order by c.last_message_at desc nulls last, c.created_at desc;
$$;

revoke execute on function public.get_chat_list() from public;
grant execute on function public.get_chat_list() to authenticated;
