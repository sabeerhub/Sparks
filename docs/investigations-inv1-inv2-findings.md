# Sparks Control — Pre-implementation investigations INV-1 and INV-2

Written 2026-12-06. LOCAL ONLY — never push to the public repo.
These findings gate the parts of the plan they name (INV-1 gates §4.2 / Phase 1,
INV-2 gates §6.4 / Phase 4). Each finding gives real numbers with sources;
anything not verified from an official source is flagged, not asserted.

---

## INV-1 — MFA availability and cost (gates admin login, Phase 1)

**Verdict: Supabase's own TOTP MFA covers the need on the Free plan at $0.
The one gap is recovery codes — Supabase Auth does NOT provide them for app
users, so they must be built (small, free) or covered by a second enrolled
factor. No paid plan or external service is needed.**

### TOTP on the Free plan

- TOTP (app-authenticator) MFA is part of every Supabase project, including
  Free ($0, 50,000 MAU). The only MFA add-on Supabase sells is Advanced MFA
  (Phone): $75/month for the first project, then $10/month per extra project.
  TOTP is not a paid add-on.
- No per-user and no per-verification charge for TOTP: the code is computed
  locally by the user's authenticator app and verified by Supabase Auth —
  no SMS, no third-party call.
- Honest limit: the official pricing page's comparison table is
  JavaScript-rendered and could not be read in text form, so Free-plan
  inclusion rests on Supabase's own `llms-full.txt` add-on list plus six
  independent comparisons that all agree — not on a direct read of the
  pricing table.
- How it is enabled: at project level, in the dashboard under
  Authentication → Multi-Factor (TOTP enrol + verify toggles — visible in
  the owner's own dashboard sidebar), then per-user enrolment in the app.
  No plan upgrade, no support ticket.

### What Supabase provides built-in vs. what must be built

| Piece | Status |
|---|---|
| TOTP secret storage, code verification, AAL in JWT | Built-in (Supabase Auth) |
| Enable MFA at project level | Dashboard toggle (Multi-Factor) |
| Enrolment UI (QR code + code entry) | Must be built — one screen in /control settings |
| Challenge screen on admin sign-in | Must be built — after password sign-in, check the AAL level; if it is `aal1` with `aal2` next, show the code screen |
| Enforcement on /control | Must be built — Supabase does NOT force MFA by itself for app users. The app must check the `aal` claim (`aal2`) in middleware and/or RLS before serving /control |
| Unenrol / factor management UI | Must be built |
| Recovery codes | Must be built if wanted (see below) |
| Cleanup of abandoned enrolments | Must be handled — an interrupted enrolment leaves an unverified factor, and unverified factors count toward the 10-factor limit |

### Recovery codes — the trap: two different Supabase MFAs

- For the Supabase **dashboard account** (the owner's login to supabase.com):
  recovery codes EXIST — 10 one-time codes, shown once at setup. **This is
  not the app's MFA.**
- For Supabase **Auth** (end users of Sparks, i.e. the admin signing into
  /control): recovery codes are NOT supported. The official JavaScript
  reference states it plainly: "Recovery codes are not supported but users
  can enroll multiple factors, with an upper limit of 10."
- Two ways to meet the owner's requirement ("TOTP with recovery codes"):
  (a) **build recovery codes** — generate ~10 one-time codes at enrolment,
  store only HMAC-SHA256 hashes (pepper kept in Supabase Vault, never in
  the repo), verify server-side as a fallback, single-use, rate-limited;
  (b) enrol a second TOTP factor on a second device as the backup — free,
  no code, but not a recovery *code* and no help if both devices are lost
  at once.

### Lockout — can the admin be locked out, and how to recover?

- Yes, lockout is possible: lose the authenticator app with no recovery code
  and no second factor, and /control is closed to him.
- Recovery path (verified): the GoTrue Admin API exposes
  `DELETE /admin/users/{user_id}/factors/{factor_id}` — an admin operation
  using the service-role key that removes a user's MFA factor, after which
  the owner signs in with password only and re-enrols. Must run server-side
  (Edge Function or a one-off call with the service-role key) — never from
  the browser.
- Not verified: whether the Supabase dashboard has a one-click button to
  remove a user's MFA factor. Do not assume it exists — the safe recovery
  path is the Admin API above.
- Prevention (cheap): enrol a second TOTP factor on a second device at
  setup, and store the recovery codes (once built) offline. Record the
  lockout-recovery procedure in the runbook before /control launches.

### Alternatives (only if Supabase TOTP is rejected)

- **Build recovery codes on top of Supabase TOTP — $0, recommended.** The
  pattern is established for Next.js + Supabase (see sources).
- **Self-hosted TOTP with `otplib` — $0, not recommended.** The app would
  own secret storage, enrolment, verification, replay protection and AAL
  enforcement itself — strictly more work and more risk, no advantage
  while the app stays on Supabase Auth.
- **External IdP (Clerk / Auth0) — paid, not recommended.** MFA sits
  behind Clerk Pro ($25/month) and Auth0 Essentials ($35/month). No reason
  to pay this when Supabase TOTP is $0.

### Recommendation (INV-1)

Use Supabase Auth TOTP for /control, on the Free plan ($0). Build the
enrolment screen, the sign-in challenge screen, and the `aal2` gate on
/control, plus a factor-management screen. **Build the recovery codes** —
the only missing piece of the owner's stated requirement, $0, and it
closes the lockout risk. Enrol a second factor on a second device at setup
as belt-and-braces. Document the Admin-API factor-removal recovery path in
the runbook. Do not buy Pro and do not bring in Clerk/Auth0 for this. The
launch gate ("no /control until admin auth is adequate") is satisfiable on
Free: TOTP + recovery codes + AAL2 enforcement + a tested lockout recovery.

### Sources (INV-1)

- Official TOTP guide: https://supabase.com/docs/guides/auth/auth-mfa/totp
- Official MFA overview: https://supabase.com/docs/guides/auth/auth-mfa
- Official JS reference (recovery codes NOT supported; 10-factor limit): https://supabase.com/docs/reference/javascript/auth-mfa
- Official platform MFA page (dashboard-account MFA, 10 recovery codes): https://supabase.com/docs/guides/platform/multi-factor-authentication
- Official pricing page (table JS-rendered): https://supabase.com/pricing
- Official docs text (Free $0 / 50,000 MAU; only paid MFA add-on is Advanced MFA (Phone) $75/mo): https://supabase.com/llms-full.txt
- Independent pricing check, 7 Nov 2026: https://zeroraised.com/blog/clerk-vs-supabase-auth-for-bootstrapped-saas
- Independent pricing check, 13 Oct 2026: https://dawloom.com/blog/clerk-vs-auth0-vs-supabase-auth-cost/
- Recovery-code pattern for Next.js + Supabase: https://www.buildthisnow.com/blog/guide/development/claude-code-two-factor-auth
- GoTrue Admin API (DELETE factor — lockout recovery): https://pkg.go.dev/github.com/supabase-community/gotrue-go@v1.2.0/endpoints
- otplib: https://otplib.yeojz.dev/guide/getting-started.html

---

## INV-2 — Email-alert option for critical security events (gates §6.4 / Phase 4)

**Verdict: Resend email — already in use by Sparks, $0, no new account,
no new secret, no new cost. Critical alerts only (a handful a day at most)
use about 1% of the free quota.**

### Comparison (all numbers read from the official pages on 2026-12-06)

| Service | Free limit (verified) | Cost above free | Fit |
|---|---|---|---|
| **Resend Free** | 3,000/month, **100/day**, 3 domains, 3 inboxes, 30-day retention | Pro $20/month (50,000/month, +$0.90/1,000). Free has no pay-as-you-go: over the limit, sending stops and Resend offers an upgrade | **Best** — already integrated, same key, volume ~1% of quota |
| **Supabase built-in email** | **2/hour**, Auth flows only — no general "send any email" API | Custom SMTP/hook: no Supabase charge, but you still pay the provider behind it | **Not usable alone** — can't send app alerts; needs a provider anyway |
| **Brevo Free** | 300/day (~9,000/month), Brevo footer, account approval required | Starter $9/month (5,000/month) — secondary sources only, not verified on Brevo's own pricing page | Viable backup. Gotcha: free accounts can be deleted after 4 months without a login |
| **Mailgun Free** | 100/day, 1 domain, 1-day log retention | Basic $15/month (10,000/month) | Viable backup, but a new account + domain setup for no gain over Resend |
| **SendGrid** | **Could not verify** — pricing page is now a Twilio landing page with no numbers | Not verified | Not recommended on unverified numbers |

### How it would work

- Server-side sender (Edge Function, same pattern as the existing
  contact-notify function) calls the Resend `/emails` API with the existing
  `RESEND_API_KEY` secret, to the owner's email (the address already used
  for contact reports).
- Throttle to at most one email per event type per hour, so an attack can't
  burn the quota or flood the inbox.
- Secrets needed: none new. If the key is already in the Sparks project's
  Supabase secrets, the owner does nothing; if not, he adds it once (same
  step as for contact reports). No purchase, no card, no new domain.
- At the limit: on Free, sending stops and Resend offers an upgrade. At
  expected volume (under 30 alerts a month) this never happens; the
  one-per-hour throttle is the mitigation.

### Honest gaps

- Whether `RESEND_API_KEY` already exists in the **Sparks** Supabase
  project's secrets — the implementation step should confirm the key is
  there before relying on it. (It was set by the owner for the Qovu
  contact-notify function; Sparks has its own project and secret store.)
- Brevo Starter $9/month is secondary-source only; SendGrid's free tier
  could not be verified at all.

### Recommendation (INV-2)

Use Resend email for critical security alerts. It is the alert channel
choice the owner still has to make — nothing to buy, nothing new to set
up beyond confirming the key.

### Sources (INV-2)

- Resend pricing: https://resend.com/pricing
- Supabase Auth rate limits: https://supabase.com/docs/guides/auth/rate-limits
- Mailgun pricing: https://www.mailgun.com/pricing/
- Brevo free plan (300/day): https://www.brevo.com/blog/best-email-marketing-services/ (Brevo's own pricing page would not load readable text on 2026-12-06; Starter $9/month is secondary-source only)
- SendGrid pricing: https://sendgrid.com/en-us/pricing (no numbers available)
