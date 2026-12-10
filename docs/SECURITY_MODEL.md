# Sparks — Security Model

> Version 2.2.0 — 2026-12-04. Fixes implemented in code.
> Built from `docs/SYSTEM-ANALYSIS.md`. Every threat T1–T15 now has a
> fix written in code (migrations 0009–0025, commits `218ed27`–
> `f80747a`; `npm run typecheck` and `npm run build` pass after every
> wave). **Nothing is verified yet:** no migration has ever run
> against a real database, nothing has been applied to live Supabase,
> and no retest has been run. A fix is not complete until it is
> implemented AND tested — see §11 for the exact owner steps and the
> retest that is still owed. Do not push these docs to the public repo
> until the critical fixes are applied and retested.
>
> Status labels: ✅ Holds (verified in code) · 🔧 Fixed in code,
> awaiting live apply + retest · ⚠️ Partial · ❌ Missing or broken ·
> 🔍 Verify live (cannot be read from the repo) · N/A.
>
> The one fact that decides everything in this system: **the database
> is the security boundary, not the app.** The Next.js app runs in the
> user's browser and can be tampered with, so every rule that matters
> must live in Postgres RLS or a SECURITY DEFINER function. Where that
> rule is broken, there is a hole.

## 1. The system, in short

There is no custom backend. The browser talks straight to Supabase
(Auth, Postgres + RLS, Realtime, Storage); calls go peer-to-peer over
WebRTC; Vercel only hosts the pages. Full map, trust boundaries, data
flows, and actors: `docs/SYSTEM-ANALYSIS.md` §§1–4.

## 2. What holds now (fixed in code, 2026-12-04)

- **Messages are member-only.** RLS + the `send_message` RPC
  re-check membership in the database. A non-member cannot read or
  send in a chat, even with a tampered client.
- **The Spark handshake protects messages AND calls.** `start_call`
  (0009) checks accepted-Spark + blocks + a rate limit (10 calls per
  10 minutes) before inserting a call row, mirroring
  `send_spark_request`. The direct-insert policy on `calls` is
  dropped — the RPC is the only way to create a call row.
- **Passwords are never touched by Sparks.** Supabase Auth hashes
  them server-side. Password/email changes now require the current
  password first (re-auth via `signInWithPassword`, account-service,
  Wave E). Google-only accounts must set a password via Forgot
  password first.
- **HTTPS everywhere.** Vercel enforces it; Supabase is HTTPS-only.
- **No secrets in the repo.** Only `.env.example` (placeholders) is
  tracked. The service-role key appears nowhere in client code. The
  three `eyJ` matches found by scanning are `Jwk` identifiers and
  JPEG base64, not tokens.
- **XSS is handled by design.** React escapes all rendered text;
  message content is rendered as text, never HTML. The only
  `dangerouslySetInnerHTML` is a constant theme script, never user
  input.
- **Queries are parameterized.** All access goes through the
  Supabase client or RPCs. No hand-built SQL with user input.
- **Rate limits are server-side.** Messages: `can_send_message()`
  (25/minute). Calls: `can_start_call()` (10 per 10 minutes, 0009).
  Spark Requests: 100 per rolling 7 days, enforced in
  `send_spark_request` (0018).
- **Calls table has RLS** (0006), and call state is now
  server-enforced: a trigger (0010) allows only ringing → accepted/
  declined/missed/ended and accepted → ended, stamps
  `answered_at`/`ended_at` server-side, and restricts accept/decline
  to the callee (missed is the caller's observation; either side may
  end).
- **Refresh tokens are never stored.** `user_sessions` holds only a
  SHA-256 hash of the refresh token (0011, `lib/session-token-hash.ts`).
  The plain-token column is dropped.
- **Revoke works.** The middleware checks `revoked_at` for the
  current session's hash on every authenticated request and signs
  the device out (0011). Fail-open when no session row matches
  (recorded limit — see §3 T5).
- **Date of birth is private.** It lives in `profile_private`,
  owner-only RLS (0012). Other users' profiles are read with named
  public columns only (`PUBLIC_PROFILE_COLUMNS`); the `Profile` type
  no longer carries `date_of_birth`. Since 0063, other users'
  profiles are read through the `profiles_public` view and the
  `profiles` table itself is owner-only for SELECT (F6) — a
  tampered client doing `select("*")` on `profiles` now gets only
  its own row, and `is_admin`, `deletion_requested_at`,
  `last_account_restored_at` and all notification/privacy
  preferences are unreadable by any other user. A closed account
  has no row in the view at all, so search and the profile page
  keep hiding it without ever exposing the deletion timestamp.
- **Anonymous oracles are closed.** `email_for_username` is dropped;
  username login goes through the `username-login` Edge Function,
  which returns only session tokens, never the email (0013).
  `cleanup_failed_signup` now requires the user id only the creating
  client knows, so knowing an email is no longer enough to delete a
  fresh account. `is_username_available` is capped at 30 checks per
  username per hour (fail-open).
- **Account deletion exists.** `delete_own_account()` is defined
  (0014); cascade audit found zero missing cascades. Storage
  metadata rows for the user are deleted too (bytes may remain in
  the backend — documented residual, see §3 T13).
- **Uploads are checked server-side.** `POST /api/upload` sniffs
  magic bytes, enforces the 25 MB cap, verifies chat membership, and
  stores with the verified MIME (0015). `send_message` verifies
  `media_path` belongs to the chat, the object exists and is owned
  by the caller, and the content type matches the object's real MIME
  family. Orphaned uploads older than 24h are cleaned by
  `cleanup_orphaned_uploads()` (0016).
- **Messages are length-limited.** `send_message` rejects content
  over 4,096 characters (0015). (Edits bypass it — see §3 T10.)
- **Pruning is real.** `GET /api/cron/cleanup` (CRON_SECRET-gated)
  calls the typing/rate-log/call-rate-log/orphan cleanups; Vercel
  cron runs it daily at 03:00 UTC (Hobby plan limit — every 5
  minutes needs Pro). The cleanup functions are granted to
  `service_role` only (0016).
- **Age is enforced server-side.** A trigger on `profile_private`
  rejects a DOB under 13 (0017, checked when present; pre-0008 and
  OAuth accounts may have no DOB row). Since 0063, an account can no
  longer be CREATED without a DOB at all (N8): `create_own_profile()`
  writes the profiles row and the profile_private row in one
  transaction and refuses without a birth date, and the direct client
  INSERT policy on `profiles` is dropped — the RPC is the only way a
  profiles row comes into being. Accounts that already exist with no
  DOB row are untouched.
- **Replies stay in their chat.** `send_message` rejects a
  `reply_to_id` that is not a message in the same chat (0018).
- **Search input is escaped.** `%`, `_`, and `,` are escaped before
  the PostgREST `.or()` filter (chat-service, Wave G).
- **Reads are bounded.** `markChatRead` marks at most the most
  recent 200 message ids; `fetchChatList` fetches the latest message
  per chat plus at most 100 ids for the unread badge (per chat).
- **The auth redirect is allowlisted.** `next` must be a path
  starting with `/`, with no `://`, no leading `//`, no backslash;
  anything else falls back to `/`.
- **Profile patches check usernames.** `updateOwnProfile` runs the
  availability + format check when the patch includes a username.
- **Refusals are logged and persist.** `security_events` + 
  `log_security_event()` (0019) record refusals server-side inside
  `start_call`, `send_message`, and `send_spark_request`. The three
  RPCs return refusals as a jsonb envelope (`{ok, error_code,
  message}`) instead of raising (0025), so the log rows commit
  instead of rolling back. Client callers throw the same message, so
  UI behaviour is unchanged.
- **Security headers are set.** `next.config.js` returns CSP,
  `X-Frame-Options: DENY`, HSTS, nosniff, Referrer-Policy for all
  routes. `script-src 'unsafe-inline'` is required by the inline
  theme script — a known weakness, recorded, not a nonce CSP.
- **The live database is described by migrations.** `is_self_chat`
  + `get_or_create_self_chat`, `contact_nicknames` (+ RLS),
  `avatars` bucket + policies, `spark_transactions` stub, and the
  Realtime publication for messages/typing/profiles/receipts/
  reactions are all migrated (0021–0024). `profiles.is_admin`
  (0020) + an owner-only SELECT policy on `security_events` make the
  log readable by a future admin dashboard; a trigger blocks any
  client-role change to `is_admin`.
- **CSRF is a non-issue by architecture.** There are no Server
  Actions and no cookie-authenticated mutating endpoints; mutations
  carry a Bearer token, so a cross-site form cannot perform them.
  (A checklist would demand CSRF tokens here. This system does not
  need them.)
- **Production has no debug mode.** Vercel serves production builds.

## 3. The threats — status after the 2026-12-04 fixes

Ordered worst first, as before. 🔧 = fixed in code, awaiting live
apply + retest. Full detail: `docs/SYSTEM-ANALYSIS.md` §5 + the
fixes record at the top of that file.

### Critical — all fixed in code

**T1. Calls bypass the Spark handshake — 🔧 Fixed.**
`start_call` RPC (0009, commit `218ed27`): accepted-Spark + block
checks + 10 calls per 10 minutes per user. Direct insert policy
dropped. `initiateCall()` calls the RPC.

**T2. Full refresh tokens in plain text — 🔧 Fixed.**
Only a SHA-256 hash is stored (0011, commit `43ac0b8`; migration
backfills hashes from the old values in SQL, then drops the plain
column). `lib/session-token-hash.ts` is shared by browser and
middleware so both compute the identical fingerprint.

**T3. Date of birth readable by all — 🔧 Fixed.**
Split into owner-only `profile_private` (0012, commit `ee8332a`).
Named public columns only for other users. Settings-like columns
(theme, font size, notification prefs) deliberately stay in the
public profile — they reveal nothing identifying; moving them was
recorded as not worth the refactor risk. Not claimed fixed.

**T4. Anonymous oracles — 🔧 Fixed.**
`email_for_username` dropped; username login via Edge Function
`username-login` (0013, commit `8d666f8`). `cleanup_failed_signup`
now takes `(p_email, p_user_id)` and deletes only on id match.
`is_username_available` capped at 30/hour per username (fail-open).
Residuals: timing oracle (negligible — usernames are public by
design); bulk enumeration across many usernames cannot be stopped
DB-side (no client IP visible to the function).

**T5. "Revoke this device" does not sign out — 🔧 Fixed.**
Middleware checks `revoked_at` for the current session hash and
signs the device out (0011, commit `43ac0b8`). Limits, recorded:
fail-open when no session row matches (a device whose row was never
recorded cannot be revoked this way); if Supabase rotates the
refresh token, the stored hash goes stale and the check stops
matching — a stable session identifier (or re-recording the hash on
refresh) is follow-up work, not done.

### High — all fixed in code

**T6. Call state client-asserted — 🔧 Fixed.**
Trigger (0010, commit `218ed27`): legal transitions only, server
timestamps, role checks (accept/decline = callee; missed = caller;
end = either). Identity columns immutable after insert.

**T7. Call signaling open to anyone with the call id — 🔧 Fixed in code (migration 0049, 2026-12-07).**
Signaling moved off Realtime broadcast onto a `call_signals` table:
every signal is a row, readable only by the call's two participants
(RLS, applied by Realtime to the postgres_changes subscription), sent
only through the `send_call_signal` RPC (SECURITY DEFINER:
participation from the `calls` row, call still ringing/accepted,
event allowlist, 16 KB payload cap, 120/minute per sender), and
joined only after `authorize_call_signaling` returns ok. Refusals
return a jsonb envelope and log `call_signal_refused`
(severity medium, source rpc) to security_events — visible in
Control → Safety. The call state machine (T6) is untouched; the
offer/answer/ICE/ready/hangup set is identical. Broadcast RLS on
`realtime.messages` was considered and rejected as the enforcement:
its policies only run when the client asks for a private channel, so
a tampered client can open the same topic as a public channel and
bypass them, and it depends on a dashboard setting that cannot be
verified from here. The table approach is enforced by Postgres for
every client, with no flags. The call id is still never logged or
put in a URL — hygiene, not the protection. **Not verified:** the
migration has never run on a real database; the live proof test
(§11, T7 retest) is still owed.

**T8. Password/email changes need no re-auth — 🔧 Fixed.**
Current password required first, via `signInWithPassword` with the
user's own email (Wave E, commit `c76d8e2`). Settings page collects
it per row. Google-only accounts must set a password via Forgot
password first. Old-address notice: Supabase sends confirmation to
both addresses by default; owner must verify "Secure email change"
is ON in the dashboard (see §11).

**T9. Uploads checked only on the phone — 🔧 Fixed.**
Server upload route with magic-byte sniffing + 25 MB cap +
membership check (Wave F, commit `181a947`); `media_path` verified
in `send_message`; orphan cleanup (24h). Allowed types = exactly
what the composer offers (images incl. HEIC/HEIF, PDF/Office/ZIP/
TXT/CSV, voice WebM/MP3/WAV/OGG/M4A); executables, HTML, scripts,
and SVG denied. Residual: deleting a `storage.objects` row removes
metadata/URLs but may leave backend bytes.

**T13. Account deletion called but not defined — 🔧 Fixed, reworked after a live failure.**
`delete_own_account()` defined (0014, commit `c76d8e2`). Cascade
audit: zero missing cascades. `contact_nicknames` and
`spark_transactions` deleted explicitly (guarded by `to_regclass`).
**Live failure, 2026-12-04:** the 0014 function deleted
`storage.objects` rows from SQL — Supabase forbids direct DELETE on
storage tables, so the whole function failed (HTTP 403, code 42501)
and nothing was deleted. **Rework (code only, not deployed, not
retested):** the RPC is redefined without the storage delete (0026)
and a `delete-account` Edge Function deletes the caller's files
through the Storage API first — fail-closed, so a file-deletion
failure does NOT delete the account — then calls the RPC. The delete
flow also offers the data download before the typed DELETE
confirmation (download optional, at the user's own risk). **90-day
grace period (owner decision 2026-12-04, migration 0027):** deletion
is no longer immediate. Asking to delete closes the account at once
(`deletion_requested_at` set — the middleware signs the account out
of the app and search + the public profile page hide it) and the
account is only permanently erased after 90 days, by a daily cron
job through the `delete-account` Edge Function (cron-only,
service-role). **Ask before restoring + one restore per year (owner
decisions 2026-12-06, migration 0028, code only, not deployed, not
retested):** the owner tested the delete flow live and found signing
in again brought the account straight back with no warning — so
signing in now only ASKS ("Come back" / "Keep it deleted") and
restores only on an explicit "Come back". A restore is allowed only
once a year: `profiles.last_account_restored_at` records the last
restore, and `cancel_account_deletion()` (redefined in 0028 to
return 'restored' / 'nothing_to_cancel' / 'expired' /
'restore_used_this_year') refuses in the database when a restore
happened within the last 365 days — the login screen then says so
plainly and offers only "Keep it deleted". The delete screen tells
the user the rule honestly before they delete. After the 90 days the
account cannot come back. Permanent deletion refuses accounts with open safety reports
(`reports` table, Sparks Control plan §3.5 — NOT built yet — so the
guard finds no table today; the requirement is recorded here, not
implemented: reported evidence is kept separately even after
deletion, and data is handed over only on a real legal request).
Known consequence: deleting an account deletes the 1-to-1 chats that
user created — and with them the other member's messages in those
chats.

### Medium — fixed in code, with residuals

**T10. No message size limit; rate log never pruned — 🔧 Fixed, one residual.**
4,096-character limit in `send_message` (0015); real prune via
Vercel cron (0016 + `app/api/cron/cleanup`, Wave F). Residual:
`editMessage()` updates `content` directly, bypassing the 4,096
limit — a later wave could bound edits with a trigger or CHECK.

**T12. Age + password rules only in the browser — 🔧 Partially fixed.**
Age: trigger on `profile_private` (0017, commit `93a6e66`).
Since 0063 (N8), an account can no longer be created with NO DOB at
all: `create_own_profile()` writes the profiles row and the
profile_private row in one transaction and refuses without a birth
date, and the direct client INSERT policy on `profiles` is dropped.
Password rules: dashboard-only — owner step in §11 (minimum length
8, "lowercase, uppercase and digits"). Existing users keep short
passwords until they change them.

**T15. Small gaps — 🔧 Fixed, one left open.**
- Spark Request spam: 100 per rolling 7 days enforced (0018).
  Re-sends and auto-accepts are not counted (already bounded).
- Cross-chat replies: rejected in `send_message` (0018).
- Search escaping: fixed (chat-service, Wave G).
- Unbounded reads: bounded (200 / 100-per-chat, Wave G). Residual:
  unread badges can persist for very old backlogs (badge caps at
  100 per chat).
- `next` redirect: allowlisted (Wave G).
- Profile patch: username availability + format check (Wave G).
- **Still open: presence is client-asserted.** `is_online` and
  `last_seen_at` are written by the client, not observed by the
  server. No fix was specified for it; it remains open, not fixed.

### Multiplier — fixed in code, verification owed

**T11. No monitoring, no audit trail, no alert — 🔧 Fixed in code.**
`security_events` (0019) + server-side logging in the three RPCs +
client-side failed-login logging + the jsonb refusal envelope (0025,
commit `f80747a`) so log rows commit. Owner-only read via
`is_admin` (0020); read-SQL recorded in migration 0019's header.
Still owed: the owner must choose the alert channel (email via Edge
Function + Resend, or an uptime/status check) — until chosen, the log
is read manually. Other RPCs (`create_direct_chat`,
`respond_to_spark_request`, etc.) still raise and are not logged —
a separate contract change per function, not done.

### Known trade-off — unchanged, say it plainly

**T14. Messages are plain text — readable by the database owner.**
Unchanged. RLS, HTTPS, and encryption at rest protect rows from
other users — but anyone with database access reads every message.
This is why T2 mattered so much: the same database read that yielded
refresh tokens also yielded every message. Fix direction: true E2E
(planned V4/V5). Until then, never claim otherwise.

## 4. What the repo did NOT describe — now migrated

§6 of the analysis is resolved by migrations 0020–0024, except one
row: `user_sessions.ip_address` exists but is never written — still
open, untouched. Everything else is migrated; each migration flags
its "verify live" items in its header:
- `is_self_chat` + `get_or_create_self_chat` + `contact_nicknames`
  (+ RLS) — 0021. Live note: the live DB holds two self-chats for
  the test account; the RPC reuses the latest but cannot merge the
  duplicate (cleanup SQL is in the header).
- `avatars` bucket + policies (public read, owner-only write to own
  path) — 0022. Live note: a hand-made policy under a different name
  granting broader access would survive the migration; verify
  post-apply.
- Realtime publication for messages/typing/profiles/receipts/
  reactions — 0023. Live note: run the `pg_publication_tables`
  check, then test with two accounts.
- `spark_transactions` minimal stub — 0024. Recorded as a stub with
  no awarding logic; the real ledger design (`spark_point_events`)
  is still an unapproved draft.
- `profiles.is_admin` + owner-only SELECT on `security_events` —
  0020. A trigger blocks client-role changes to `is_admin`
  (required: `profiles_update_self` lets any user update any column
  of their own row). Since 0063 (F6), the flag's VALUE is no longer
  readable by other users either: the `profiles` table is
  owner-only for SELECT and other users read through the
  `profiles_public` view, which has no `is_admin` column — and
  `is_admin()` / `admin_role()` answer only about the caller (F19),
  so no user can probe whether any other user is an admin.

Consequence, still true: **no security claim in this file can be
fully verified from the repo alone.** The migrations have never run;
the live database must be checked before any of it is trusted.

## 5. What is NOT protected

- **Message content from database access.** See T14.
- **End-to-end encryption.** Removed for V1 reliability.
  `lib/crypto.ts` still contains ECDH/AES helpers, but only key-pair
  generation is used at signup, to store a public key for a future
  version.
- **Forward secrecy / ratcheting.** There is no E2E key model in V1.
- **Private-key storage.** There is no private key in V1.
- **Spark Request limits.** Now enforced (100/week, 0018) — removed
  from this list.
- **Monitoring.** Now exists as a log (T11) — but nothing watches it
  until the owner chooses an alert channel.
- **The live dashboard settings.** Auth rules, password-reset
  expiry, the Realtime publication, and the `avatars` bucket
  policies are set in dashboards, not in this repo — and have never
  been verified (see §11).
- **Presence.** `is_online` / `last_seen_at` are client-asserted.
- **Message edits.** `editMessage()` bypasses the 4,096 limit.
- **Admin identity.** Since 0063 (F6 + F19), no logged-in user can
  see who the admin is: `is_admin` is not in the `profiles_public`
  view, and `is_admin()` / `admin_role()` answer only about the
  caller (see §4).

## 6. Calls security

- Signaling (offer/answer/ICE) goes through the `call_signals`
  table (migration 0049) — one row per signal, participant-only RLS,
  sent only via the `send_call_signal` RPC, joined only after
  `authorize_call_signaling`. Delivered over a postgres_changes
  subscription. Refusals log `call_signal_refused` to
  security_events. No broadcast channel remains in the call flow.
- Media flows peer-to-peer and is encrypted by WebRTC itself
  (DTLS for the handshake, SRTP for media). The relay (Google STUN,
  or the public OpenRelay demo relay when no TURN is configured)
  learns both callers' IPs and sees encrypted packets; it cannot
  hear the call.
- The `calls` table has RLS (0006): select/insert/update limited to
  the call's participants, no client delete policy.
- **Now fixed:** calls require an accepted Spark (T1, 0009); call
  state is server-enforced with server timestamps (T6, 0010).
- **Still accepted risk:** ~~signaling is open to anyone who learns
  the call id (T7)~~ — fixed in code by migration 0049 (see §3 T7);
  the live proof test is still owed.
- **Call points can be farmed with a fabricated signal (F17, audit
  2026-12-09) — ACCEPTED LIMIT, not fixed.** `trg_award_call`
  (0052) pays 50/100 points when a call ends with an 'answer' or
  'ice-candidate' signal row and ≥ 60 s wall-clock duration — and
  any call participant can write such a row with any contents
  through `send_call_signal` (0049 validates only the event name,
  JSON shape and 16 KB size). Two cooperating accounts can start a
  call, send one fake `answer`, wait 60 s muted, end it, and each
  earn points, up to the 20-awards-per-user-per-day cap in
  `award_sparks()` (0050). Real media proof is NOT feasible here:
  calls are peer-to-peer WebRTC, there is no media server that
  could witness bytes flowing, and any client-reported proof
  (RTC stats, SDP shape) is forgeable by the same client that
  fakes the signal — checking SDP shape would only block casual
  fakes while risking real calls, so it was deliberately NOT
  added. Points are not money and the daily cap bounds the damage;
  if points ever gain monetary value, calls must move to a media
  server (SFU) that reports real media flow before this limit can
  be closed.

## 7. Other controls

- **Blocking:** `blocked_users` — blocked users cannot message you
  and now cannot ring you either (T1, 0009). Enforced in
  `send_spark_request`, the chat flow, and `start_call`.
- **Sessions:** `user_sessions` tracks device sessions; Security
  Center can revoke a session or log out all devices — and
  single-device revoke now actually invalidates, via the middleware
  `revoked_at` check (T5, 0011). Fail-open + token-rotation limits
  apply (see §3 T5). **Ban (0058, 2026-12-09; step-up fixed 0065,
  2026-12-10):** banning also sets the GoTrue ban via `POST
  /api/admin/set-auth-ban` (blocks sign-in and refresh at once;
  unban clears it). Already-issued access tokens still live until
  they expire (default 1 hour) — reads with them stay open, but a
  suspended/banned caller can no longer WRITE anything through the
  database (0058 blocks every write policy and RPC path). **G12:**
  the ban flow used to fail BOTH halves on the normal path — the
  page re-authenticated with password only (AAL1) while the RPCs
  and the route demand AAL2 — and retrying repeated the failure.
  Sensitive admin actions now step up with password + authenticator
  code (`reauthenticateAdminStepUp`, services/admin-mfa-service.ts)
  before the RPC, so both halves land; a retry (fresh password +
  fresh code) can actually succeed because the RPCs are idempotent.
  Unproven live: whether GoTrue's MFA verify keeps the password amr
  timestamp `admin_fresh_auth()` reads — the retest must ban a TEST
  user through the UI and confirm both halves land. Suspend and
  session-revoke-only have no Auth-level step in the installed
  client (admin.signOut takes a JWT, not a user id) — the database
  blocks + middleware do their work.
- **Account deletion:** Settings → Account → Delete Account (typed
  "DELETE" confirmation) — the RPC now exists (T13, 0014).
- **Storage:** message media lives in Supabase Storage with bucket
  policies (chat members can read, only the uploader can delete);
  uploads are now verified server-side (T9). The `avatars` bucket
  policies are migrated (0022) but must be verified live.
- **Secrets:** env var names only in the repo, never values. The
  service-role key must never appear in client code or in
  `NEXT_PUBLIC_` variables. It IS required in Vercel env vars for
  the cron route (server-only) — see §11.
- **Share preview:** `/og-image` is public by design (v1.13.0). It
  serves a static image and changes no state. It is listed in
  `PUBLIC_ROUTES` on purpose — do not "fix" it back behind login,
  or link previews break.
- **Third parties that learn something on every login:** ipapi.co
  receives the user's IP at every sign-in (city/country lookup,
  decorative, 3 s timeout, no consent asked). Google STUN/TURN sees
  callers' IPs. That is the system's real third-party exposure —
  name it, don't hide it.

## 8. Rules for every future build (derived from this system)

These are not suggestions. A build that breaks one is not shippable
until it is fixed or the exception is written down here with a
reason. Each rule exists because this system broke it once.

1. **Server decides, client asks.** Every permission, limit, and
   ownership check runs in the database or on the server. If a check
   exists only in the client, it does not exist. (Broken by: T1, T9,
   T12, T15.)
2. **RLS default-deny on every new table, the same day it is
   created — and the policy must name its columns.** A policy of
   `using (true)` on a whole row is not a policy for sensitive
   columns. (Broken by: T3.)
3. **No bearer credentials in app tables.** Never store a token, a
   session, or anything that signs in as a user in a table the app
   reads. Store a hash or a fingerprint. (Broken by: T2.)
4. **Every feature enforces the product's own gates.** If messages
   need an accepted Spark, calls need one too. A gate that covers
   one feature and not the next is a hole with a sign on it.
   (Broken by: T1.)
5. **A revoke must revoke.** A button that says "sign this device
   out" must invalidate the real token, or the session must be
   checked against the revoke list on every request. A flag nobody
   reads is a lie. (Broken by: T5.)
6. **No `dangerouslySetInnerHTML` with user data.** Ever.
7. **No function granted to `anon` may read or delete another
   user's data.** If a helper exists for signup or login, it must
   not return emails and must not delete accounts. (Broken by: T4.)
8. **Uploads are verified server-side** — type by sniffing the
   bytes, size by enforcing the cap where the file lands, and the
   path checked against the chat it is posted in. (Broken by: T9.)
9. **Security headers on every response.** If a header is missing
   live, the deploy is not done.
10. **Rate-limit every public write**, not just messages — Spark
    Requests, calls, signups. (Broken by: T1, T15.)
11. **Dependencies audited on every change** (`npm audit`, fix or
    record why not).
12. **Git history scanned before launch** and after any secret scare.
13. **Every migration describes the live database.** If a table,
    bucket, or RPC is created by hand, it is written into a
    migration the same day — or it does not exist as far as this
    file is concerned. (Broken by: §4 drift.)
14. **Refusals are returned, not raised, when they must be logged.**
    A log row written inside a transaction that raises is rolled
    back with it. If a refusal must leave a record, return it as
    data (jsonb envelope) and let the client throw. (Learned in
    Wave H/J: T11.)
15. **A privilege flag must be unchangeable by the client.** If a
    column like `is_admin` exists on a table the user can update,
    a trigger must block client-role changes to it — otherwise the
    flag is decorative. (Learned in Wave I.)
16. **Retest report before launch.** Findings are Fixed + retested,
    Still open (with next step), or Passed. "Probably safe" is not
    a status.
17. **No E2E claims until E2E ships and is tested.** See §9.

## 9. The future E2E plan (not built)

True E2E with a proper recovery-key flow is planned for a future
version (V4/V5 in the original notes), without changing the auth
model. It needs, at minimum: a private key wrapped by a
password-derived key (or WebAuthn), a recovery flow, per-chat shared
keys, and a migration plan for existing plain-text history. It is a
substantial project, not a small tweak. Do not claim E2E until it
ships and is tested.

## 10. The 27-check cross-check (the reel, after the analysis)

The reel's list (breakingbreach, 2026-10-29) is a pre-launch
checklist for a generic vibe-coded app. Used *after* the analysis
above, here is how it lands on Sparks now. Full table:
`docs/SYSTEM-ANALYSIS.md` §7.

- Fits and holds: proper auth (with T8/T12 gaps now fixed in code),
  hide API keys, HTTPS, hash passwords, XSS, parameterized queries,
  env vars, debug mode off, exposed-files check, security headers
  (now set — was missing), upload checks (now server-side).
- Fits and now true here: server-side validation (message path,
  age, uploads, Spark note — password rules are a dashboard step),
  rate limiting (messages, calls, Spark Requests — signups still
  rely on Supabase Auth defaults), log and monitor (log exists;
  alerting still needs the owner's channel choice).
- **Does not apply to this system:** admin routes (none exist),
  payments (none exist), CSRF tokens as written (no Server Actions,
  no cookie-authenticated mutations — Bearer tokens make CSRF a
  non-issue here).
- Not run: dependency audit, Git history scan, retest report,
  pen-test.
- What the generic list would have missed entirely: the
  call-handshake bypass (T1), refresh tokens in plain text (T2),
  the DOB exposure (T3), the anonymous oracles (T4), the fake
  session revoke (T5), and the repo/live drift (§4).

## 11. Pre-launch gate — what is done in code, what the owner must do, what is still open

### Done in code (typecheck + build pass after every wave)

- [x] T1 `start_call` RPC + call rate limit (0009, `218ed27`)
- [x] T2 refresh-token hash (0011, `43ac0b8`)
- [x] T3 DOB split into `profile_private` (0012, `ee8332a`)
- [x] T4 anon oracles closed, username login via Edge Function (0013, `8d666f8`)
- [x] T5 middleware `revoked_at` check (0011, `43ac0b8`)
- [x] T6 call state machine trigger (0010, `218ed27`)
- [x] T7 hygiene (no call id logged or in URLs); server-side channel check NOT done — accepted risk
- [x] T8 re-auth before password/email change (Wave E, `c76d8e2`)
- [x] T9 server-side upload checks + `media_path` check + orphan cleanup (0015, 0016, `181a947`)
- [x] T10 message length limit + real prune cron (0015, 0016, `181a947`)
- [x] T11 security-events log + refusal envelope so rows persist (0019, 0025, `bafe084`, `f80747a`)
- [x] T12 age-13 trigger (0017, `93a6e66`)
- [x] T13 `delete_own_account` migration (0014, `c76d8e2`)
- [x] T15 all seven items except presence (0018 + code, `93a6e66`)
- [x] Security headers in `next.config.js` (Wave H, `bafe084`)
- [x] Drift migrated (0020–0024, `4725f95`, `e694572`)
- [x] Dashboard readiness: `is_admin` + owner-only read of `security_events` (0020) — NO dashboard built

### Owner steps — in this exact order (nothing here is done until these run)

1. **Deploy the Edge Function first:** from the repo root, with the
   project linked — `supabase functions deploy username-login`. No
   secrets to set (`SUPABASE_URL`, `SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY` are injected by Supabase). Do this
   BEFORE running migration 0013, or username login breaks.
2. **Run migrations 0009–0025 in order** in the Supabase SQL Editor.
   Notes: run 0012 before deploying the new code (or signup breaks);
   run 0013 only after step 1; run 0015 before 0016; run 0025 before
   deploying the new code (or refusals are still raised and their log
   rows still roll back).
3. **Set Vercel env vars** (Project Settings → Environment Variables):
   `SUPABASE_SERVICE_ROLE_KEY` (for the cron route) and `CRON_SECRET`
   (long random secret, e.g. `openssl rand -hex 32`; Vercel sends it
   as the Bearer header on cron invocations). Values never written
   anywhere in the repo.
4. **Deploy the app code** (commits `218ed27`–`f80747a`). The
   `vercel.json` cron then runs daily at 03:00 UTC.
5. **Supabase dashboard settings to verify/set:**
   - Authentication → Providers → Email → Password Security: minimum
     length `8`, required characters "lowercase, uppercase and
     digits" (matches the UI rule; do NOT pick the symbols level).
     Also enable leaked-password protection in the same section
     (recommended).
   - Authentication → Providers → Email → "Secure email change" is
     ON (default — confirm nobody turned it off).
   - Authentication → Emails: enable the "Email changed" and
     "Password changed" security notification emails if off.
6. **Make yourself admin** (for the future dashboard + reading the
   security log): in the SQL Editor, find your user id in
   Authentication → Users, then run
   `update public.profiles set is_admin = true where id = '<your user id>';`
7. **Choose the alert channel** for security events: email alerting
   (Edge Function + Resend on a threshold) or an uptime/status check.
   Until chosen, read the log manually with the SQL in migration
   0019's header.

### Still open (not done, not claimed done)

- [ ] **Apply migration 0065 + deploy the code, then RETEST as an
  attacker would** — the per-fix steps are in the migration header:
  banned user injecting a call signal directly, probing
  can_view_profile('A','B') for a third-party friendship, inserting
  an appeal directly, spoofing X-Forwarded-For to eat another IP's
  login-failed throttle, typing in a chat after being blocked,
  oversized avatar POST, evidence-upload spam, presence reporting
  while banned, and — the important one — banning a TEST user
  through the Control UI (password + authenticator code) and
  confirming BOTH halves land (DB flag AND GoTrue ban), then lifting
  it the same way. If the RPC refuses with "Too many admin actions"
  the G12 fix did NOT work.
- [ ] **Apply the migrations + deploy, then RETEST as an attacker
  would** — ring a stranger, ring a blocker, exceed 10 calls/10
  min, read another user's DOB, harvest an email, delete a fresh
  account, revoke one device and try to keep using it, upload a
  renamed executable, send a 5,000-character message, trigger each
  RPC refusal and check `security_events`. Record the report:
  Fixed + retested, Still open, or Passed. **This is the step that
  makes the fixes complete. Nothing above counts as complete until
  it runs.**
- [ ] `npm audit` run where registry access works; findings fixed.
- [ ] Unused packages removed.
- [ ] Git history scanned (e.g. gitleaks); anything found rotated.
- [ ] Key-rotation runbook written.
- [ ] Session cookie flags verified live (HttpOnly, Secure,
  SameSite).
- [ ] Password-reset link expiry confirmed in Supabase Auth settings.
- [ ] `user_sessions.ip_address` drift row: column exists, never
  written — decide: write it or drop it.
- [ ] Presence (`is_online` / `last_seen_at`) still client-asserted.
- [ ] Message edits still bypass the 4,096 limit.
- [ ] Refresh-token rotation can stale the stored hash (T5 limit) —
  needs a stable session identifier or re-recording on refresh.
- [ ] `create_direct_chat`, `respond_to_spark_request` and other RPCs
  still raise on refusal and are not logged — separate contract
  change per function if wanted.
- [ ] External review or pen-test booked (not just this file).
- [ ] **Do NOT push these docs to the public repo** until the
  critical fixes are applied and retested — the doc names the exact
  holes and the repo is public.

## 12. Changelog

- **v2.6.0 (2026-12-10)** — G4–G12 from the SECOND Cloudflare
  security-audit run (2026-12-10 ~01:02 WAT), fixed in code
  (migration 0065 + app code). Every gap was re-verified in the
  actual code before fixing — none was taken on the audit's word.
  G4: the direct call_signals INSERT policy is dropped —
  send_call_signal() is the only writer, so a banned participant
  can no longer inject signals past the RPC's ban check. G5:
  can_view_profile() now answers only about auth.uid() (the
  p_viewer argument is ignored) — the friendship oracle is closed;
  the view and the policy already pass auth.uid(), so they are
  unchanged. G6: the appeals_insert_own policy is dropped —
  appeal_report_decision() / appeal_verification() are the only
  writers, so the one-appeal-per-decision and dismissed rules can
  no longer be bypassed. G7: the login-failed throttle no longer
  trusts the client-written first X-Forwarded-For entry — the IP
  comes from x-real-ip, else the LAST forwarded entry. G8: the
  typing INSERT policy now refuses when another chat member blocked
  the typer (the block check messages and calls already had), and a
  missing UPDATE policy that silently broke the typing upsert is
  added under the same gate. G9: /api/avatar refuses an oversized
  Content-Length before buffering (the F11 pattern). G10:
  /api/evidence/upload shares the 10/minute per-user upload limit.
  G11: report_presence() refuses suspended/banned callers and
  clears their stale online flag. G12 — the biggest find, WORSE
  than the audit framed it: since 0058/F1 put an AAL2 gate in
  check_admin_rate_limit(), EVERY sensitive admin action (not just
  ban) failed on the normal path, because the pages re-authenticated
  with password only, which drops the session to AAL1 — the RPC
  itself was refused as 'rate_limited', the set-auth-ban route
  would have refused too, and retrying repeated the same failure
  forever. Fixed with one shared step-up helper
  (reauthenticateAdminStepUp: password re-auth, then an immediate
  TOTP verify to get back to AAL2, then the RPC, then the route),
  used by all four Control pages; the four password-only copies are
  removed and the AAL2 gate is NOT weakened. DEPLOY ORDER: run 0065
  first, then deploy the code immediately — deploy them together,
  migration first. **Not verified:** the migration has never run on
  a real database; the live apply + the retest steps in the migration
  header are still owed. One residual is unproven live: whether
  GoTrue's MFA verify keeps the password amr timestamp that
  admin_fresh_auth() reads — the G12 retest must ban a TEST user
  through the UI and confirm BOTH halves land. Honest rating after
  G1–G12, in code only: about 8/10 — live stays unproven until the
  retests run, and a third audit run is still owed.
- **v2.5.0 (2026-12-10)** — G1/G2/G3 from the SECOND Cloudflare
  security-audit run (2026-12-10 ~01:02 WAT), fixed in code
  (migration 0064 + app code). The second run confirmed F1–F3
  genuinely hold, but revised the honest rating DOWN to 7/10 in
  code because these three were only partly fixed. G1: the
  reports_insert_own policy is dropped — submit_report() is the
  only writer now, so the 3/hr + 10/day cap and the 7-day
  duplicate rule can no longer be bypassed by a direct insert.
  G2: message_receipts was doing two jobs and only one was gated
  — the client upsert flipped 'delivered' rows to 'read' through
  the UPDATE path, past the INSERT-only trigger. Receipts now go
  only through mark_chat_read() / the new mark_messages_read()
  RPC, a BEFORE UPDATE trigger backstops the toggle, and the
  unread badge is fixed by splitting the jobs apart: the shared
  receipt (sender's ticks) and the private chat_members.
  last_read_at stamp (the reader's own badge, never shared), which
  the RPCs write even with receipts off. The old direct-upsert
  fallback survives only as a private last_read_at stamp. G3:
  is_online / last_seen_at are removed from profiles_public
  (presence only via get_visible_presence() and the masked
  get_chat_list() fields), and the view now enforces
  profile_visibility via can_view_profile(), with exceptions for
  pending Spark requests and blocked users so those lists keep
  working. Live presence freeze (0063 regression) fixed in the
  client: useProfilePresence polls get_visible_presence() every
  15 s while a chat is open, since Realtime profiles updates are
  blocked by the owner-only SELECT policy. DEPLOY ORDER: run
  0064 first, then deploy the code immediately — the new code
  calls mark_messages_read(), and the old code selects presence
  columns the view no longer has. **Not verified:** the migration
  has never run on a real database; the live apply + the retest
  steps in the migration header are still owed. G4–G12 from the
  second run are NOT fixed here and stay open. Honest rating
  after these three, in code only: about 8/10 — live stays
  unproven until the retests run.
- **v2.4.0 (2026-12-10)** — F6/F15/F16/F18/F19/N8 from the Cloudflare
  security-audit run, fixed in code (migration 0063 + app code).
  F6: `profiles_public` view (public columns only, closed accounts
  have no row) + owner-only SELECT on the `profiles` table — a
  tampered client doing `select("*")` now gets only its own row;
  all other-user reads go through the view. F15: recovery-code
  input capped at 64 characters in the route and in
  `verify_admin_recovery_code()`. F16: the spend is one atomic
  `UPDATE … WHERE used_at IS NULL RETURNING id` — a code can only
  ever be spent once. F18: the client INSERT/UPDATE policies on the
  verification-evidence and report-evidence buckets are dropped;
  verification evidence uploads only through POST
  `/api/evidence/upload` (magic-byte sniffing, images + PDF only,
  10 MB cap, own open request only). F19: `is_admin()` /
  `admin_role()` answer only about the caller. N8: `create_own_profile()`
  writes the profiles row and the DOB row in one transaction and
  refuses without a birth date; the direct client INSERT policy on
  `profiles` is dropped. F17 (call points farmed with a fake
  signal) is NOT fixed — recorded as a known accepted limit in §6:
  real media proof is not feasible on peer-to-peer WebRTC. N6 (the
  `next` encoded-slash edge) was verified safe in code and left
  alone. KNOWN CONSEQUENCE of F6: Realtime `postgres_changes` on
  `profiles` is governed by the owner-only policy, so
  `useProfilePresence` stops receiving other users' live online
  updates until presence is reworked (F7). **Not verified:** the
  migration has never run on a real database; the live apply +
  retest in §11 is still owed.
- **v2.3.0 (2026-12-09)** — F1/F2/F3 from the Cloudflare
  security-audit run, fixed in code (migration 0058 + app code).
  F1: AAL2 enforced inside the database — check_admin_rate_limit
  (the choke point every admin RPC passes through) now refuses
  password-only sessions, and grant/revoke_admin_role +
  admin_total_spark_points carry the same guard; is_admin /
  admin_role deliberately NOT gated (the MFA challenge page and
  enrolment live at AAL1). F2: the direct messages INSERT policy is
  dropped — sends are RPC-only, like calls and Spark requests. F3:
  ban sets the GoTrue ban via POST /api/admin/set-auth-ban (blocks
  sign-in + refresh; unban clears it), and suspended/banned callers
  can no longer write through the database (write RLS policies +
  create_direct_chat / respond_to_spark_request / send_call_signal /
  mark_chat_read + /api/upload). Residual, stated plainly: an
  already-issued access token lives until it expires (default 1
  hour) and reads with it stay open; writes are closed. N1 (can a
  password-only attacker enrol their own TOTP factor?) and N2
  (which migrations are actually live?) still unanswered — both
  need live tests, N1 on a TEST account only. **Not verified:** the
  migration has never run on a real database; the live apply +
  retest in §11 is still owed.
- **v2.2.0 (2026-12-04)** — All fixes implemented in code.
  T1 `start_call` RPC + call rate limit (0009); T2 refresh-token
  hash (0011); T3 DOB split into `profile_private` (0012); T4 anon
  oracles closed, username login via Edge Function (0013); T5
  middleware `revoked_at` check (0011); T6 call state machine
  (0010); T7 hygiene only — accepted risk; T8 re-auth (code); T9
  server-side upload checks (0015/0016 + `/api/upload`); T10
  message length + real prune cron (0015/0016 + `/api/cron/
  cleanup`); T11 security-events log + refusal envelope (0019/0025);
  T12 age trigger (0017); T13 `delete_own_account` (0014); T15 all
  items except presence (0018 + code); security headers
  (`next.config.js`); drift migrated (0020–0024); dashboard
  readiness (`is_admin` + owner-only log read, 0020). Commits
  `218ed27`–`f80747a`; typecheck + build pass after every wave.
  **Not verified:** no migration has run on a real database, nothing
  applied live, no retest run. The pre-launch gate (§11) lists the
  owner steps and the retest that is still owed.
- **v2.1.0 (2026-12-04)** — System-first rewrite, built from
  `docs/SYSTEM-ANALYSIS.md`. Found by reading the system, not a
  list: calls bypass the Spark handshake (T1), full refresh tokens
  in plain text (T2), DOB readable by all (T3), anonymous oracles
  (T4), fake session revoke (T5), client-asserted call state (T6),
  open signaling channel (T7), no re-auth on password/email change
  (T8), server-side upload gaps (T9), unpruned rate log (T10), no
  monitoring (T11), client-only age/password rules (T12), account
  deletion RPC missing (T13), repo/live drift (§4). The 27 generic
  checks moved to a cross-check (§10). v2.0.0 is superseded.
- **v2.0.0 (2026-12-04)** — Global-standard rewrite from the
  27-point pre-launch checklist, verified against the v1.13.0 code.
  Superseded the same day: it was built checklist-first and missed
  the system's own threats. Kept in history as the lesson.
- **v1.1.0** — First version. Corrected the false E2E claim. Noted
  the (then true) missing `calls` RLS.
