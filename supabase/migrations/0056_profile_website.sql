-- ============================================================================
-- Sparks — Migration 0056: profile website link
-- ──────────────────────────────────────────────────────────────────────────
-- OWNER DECISION (2026-12-08):
--   The user can add one link on their bio, set in Edit Profile.
--     • profiles.website — text, nullable, no default. One link only.
--   The Profile shows it as a tappable link row under the bio (like
--   the TikTok sample). The app validates it as a URL and prepends
--   https:// when the scheme is missing, so the tap always works.
--   The link comes ONLY from this field — a URL typed inside the bio
--   stays plain bio text, never shown twice (the v2 behaviour that
--   auto-extracted a URL out of the bio is removed in the same change).
-- ============================================================================

alter table public.profiles
  add column if not exists website text;

comment on column public.profiles.website is
  'Owner-set link shown under the bio on their profile (Edit Profile → Link). One link only; the app prepends https:// when the scheme is missing.';
