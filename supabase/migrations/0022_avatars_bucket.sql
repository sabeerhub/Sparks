-- ============================================================================
-- Sparks — Migration 0022: avatars Storage bucket + policies (drift, §6)
-- ─────────────────────────────────────────────────────────────────────────
-- SYSTEM-ANALYSIS.md §6: the `avatars` Storage bucket exists in the
-- live database but in NO migration, and its policies are unverified —
-- "if they allow any authenticated user to write any path, anyone
-- could overwrite anyone's avatar." This migration writes the bucket
-- down to match exactly what the code expects.
--
-- What the code expects, read from services/chat-service.ts
-- uploadAvatar() and every place an avatar URL is displayed:
--   • uploadAvatar uploads to path `{userId}/avatar.jpg` (ext is
--     hardcoded "jpg") with upsert: true, then calls
--     getPublicUrl(path) and stores the URL in profiles.avatar_url.
--   • Avatars are displayed with components/ui/Avatar.tsx, which
--     renders next/image with the stored URL — a plain image load
--     that sends NO auth headers (and Vercel's image optimizer
--     fetches the URL server-side). So reads MUST be public: a
--     private bucket would make every avatar fail to load.
--     The URL is the avatar itself — public by design, like a
--     profile photo on any social app. (The profiles SELECT policy
--     already makes avatar_url readable by every authenticated user;
--     the bucket being public only matches that.)
--   • Writes MUST be owner-only, own path only: only the user whose
--     id is the first folder may write under it. The path is the
--     user's own id, so the check is
--     (storage.foldername(name))[1] = auth.uid()::text.
--   • upsert: true in uploadAvatar means a re-upload does an UPDATE
--     on the existing object, so an UPDATE policy with the same
--     owner-only check is required too — without it, changing your
--     avatar the second time would fail. (This is the part the live
--     bucket most likely gets wrong if it was created by hand with
--     only SELECT + INSERT.)
--   • A DELETE policy (owner-only, own path) is included for
--     symmetry with chat-media (0002) even though no client code
--     deletes avatars today. delete_own_account (0014) deletes
--     storage.objects rows directly as SECURITY DEFINER, so it does
--     not depend on this policy.
--
-- ⚠️ VERIFY LIVE — the live bucket's current policies cannot be
-- verified from this repo. If the live bucket was created by hand in
-- the dashboard, applying this migration REPLACES its policies with
-- the ones below (DROP POLICY IF EXISTS + CREATE POLICY on the known
-- names). Before applying, check the live bucket in the dashboard
-- (Storage → avatars → Policies): if a policy with a DIFFERENT name
-- grants broader access (e.g. any authenticated user writing any
-- path), it will SURVIVE this migration — drop it by hand. After
-- applying, verify from a second account that uploading to
-- `{someone-else}/avatar.jpg` is refused and that your own avatar
-- still loads in a logged-out browser tab (public read).
--
-- LOCAL ONLY — like 0006–0021, this is written for the project, not
-- applied by this repo. It CANNOT be executed here (no local Postgres)
-- and must NOT be applied to live Supabase except by the owner.
-- ============================================================================

-- ─── Bucket ─────────────────────────────────────────────────────────────────
-- public = true: reads need no auth (see header — next/image loads
-- the URL with no headers). on conflict do nothing so a re-run after
-- a partial apply does not fail.
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

-- ─── Policies ───────────────────────────────────────────────────────────────
-- Public read: anyone with the URL can load the image (chat lists,
-- profiles, call screens, and logged-out link previews all render it).
drop policy if exists "avatars_select_public" on storage.objects;
create policy "avatars_select_public"
  on storage.objects for select
  to public
  using (bucket_id = 'avatars');

-- Owner-only write, own path only: the first folder must be your id.
drop policy if exists "avatars_insert_own_path" on storage.objects;
create policy "avatars_insert_own_path"
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Same check for UPDATE: uploadAvatar uses upsert: true, so the
-- second avatar upload is an update, not an insert.
drop policy if exists "avatars_update_own_path" on storage.objects;
create policy "avatars_update_own_path"
  on storage.objects for update
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- Owner-only delete, own path only (no client code deletes avatars
-- today; included so a future delete path is safe by default).
drop policy if exists "avatars_delete_own_path" on storage.objects;
create policy "avatars_delete_own_path"
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = auth.uid()::text
  );
