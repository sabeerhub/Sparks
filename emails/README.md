# Sparks emails

Real HTML email templates — the ones that will actually send, not mockups.
Designed 2026-12-06, revised to v2 the same day (owner judged v1 8/10;
v2 adds the cartoons and the Apple-level refinements below). Local only.
Nothing here has been sent, applied to Supabase, deployed, or pushed.

## The files

| File | Subject | What it says | What the user should do |
|---|---|---|---|
| `security-alert.html` | Sparks security alert | Something happened on the account — what, and when. | Review the account. If it wasn't them, change the password right away. |
| `password-changed.html` | Your password was changed | The password was just changed. | Nothing, if it was them. If not, reset the password right away. |
| `email-changed.html` | Your email address was changed | The email was changed, old → new. | Nothing, if it was them. If not, contact us right away. |
| `identity-linked.html` | A new sign-in method was linked to your account | A {{ .Provider }} account was linked as a way to sign in. | Nothing, if it was them. If not, contact us right away. |
| `identity-unlinked.html` | A sign-in method was removed from your account | A {{ .Provider }} account was removed as a way to sign in. | Nothing, if it was them. If not, contact us right away. |
| `mfa-enrolled.html` | A new verification method was added to your account | A second step for signing in ({{ .FactorType }}) was added. | Nothing, if it was them. If not, contact us right away. |
| `mfa-unenrolled.html` | A verification method was removed from your account | The second step for signing in ({{ .FactorType }}) was removed. | Nothing, if it was them. If not, contact us right away. |
| `phone-changed.html` | Your phone number was changed | The phone number was changed, old → new. | Nothing, if it was them. If not, contact us right away. |

`preview.html` renders all eight exactly as they will send, with sample
values filled in. Regenerate it after any template change with
`python3 build-preview.py`. The preview inlines the logo so it shows
offline; the templates load it from the live site.

## Design

Apple's own account emails are the reference: plain white, one clear
headline, lots of white space, small calm text, one action, nothing
shouting. No gradients, no colour blocks, no emoji, no bold marketing
voice. The only brand mark is the Sparks wordmark + blue dot. White,
ink #1D1D1F, one blue #007AFF for the action only. Tables for layout,
inline styles only, no JavaScript, no SVG.

v2 refinements (what took it from 8/10):
- Headline 22px → 24px, the size Apple's own account emails use.
- The grey detail panels are gone. Facts are now plain rows — label in
  grey, value in ink, separated by 1px hairlines — the way Apple shows
  them. (security-alert, email-changed, phone-changed.)
- The MFA factor type no longer sits inside the sentence as raw
  "(totp)". It lives in its own quiet detail row ("Verification
  method"), so the sentence reads clean.
- One small calm cartoon per email (see below).

## Cartoons — one character, eight emotions

One consistent character across all eight: a tiny round soft-blue
droplet, dot eyes, small gentle smile — the same spirit as the small
calm characters on the Sparks landing. Each cartoon shows the emotion
of the action the email is about. All are small (88px wide in the
email) and calm, never loud, never dominating.

| Email | Cartoon | Emotion |
|---|---|---|
| `security-alert.html` | `email-cartoon-shield.png` | Protected and reassured — holding a round shield |
| `password-changed.html` | `email-cartoon-relieved.png` | Relieved and safe — eyes closed, small check above |
| `email-changed.html` | `email-cartoon-envelope.png` | Friendly and pleased — holding a white envelope |
| `identity-linked.html` | `email-cartoon-linked.png` | Welcoming — waving, two rings linked above |
| `identity-unlinked.html` | `email-cartoon-unlinked.png` | Calm and neutral — one ring, one drifting away |
| `mfa-enrolled.html` | `email-cartoon-mfa-on.png` | Confident — shield with a check |
| `mfa-unenrolled.html` | `email-cartoon-mfa-off.png` | Attentive and calm — holding a hollow shield |
| `phone-changed.html` | `email-cartoon-phone.png` | Friendly and pleased — holding a small phone |

Files live in `public/email-cartoon-*.png` (6–16 KB each, 192px wide,
auto-cropped and normalized to pure white by `optimize-cartoons.py`;
raw generations in `cartoons-raw/`). Templates load them from
`https://sparkes.vercel.app/email-cartoon-*.png`, so they go live with
the next deploy — until then they will not load in a test send. The
preview inlines them as base64, like the logo.

## Logo

`public/sparks-wordmark.png` — a crop of the approved share photo
(v1.13.0), not a new design. No standalone PNG wordmark existed in the
repo (only `wordmark-animated.svg`, which email clients do not render).
The templates load the logo from `https://sparkes.vercel.app/sparks-wordmark.png`,
so the image goes live with the next deploy — until then it will not
load in a test send.

## How each one goes live (when the owner approves)

- **Security alert** — the alert function (Sparks Control Phase 4) sends
  it via Resend. Fill in `{{EVENT_TITLE}}`, `{{EVENT_DETAIL}}`,
  `{{EVENT_TIME}}`, `{{ACCOUNT_EMAIL}}`. The plain-text version is in
  a comment at the bottom of the template file.
- **The other seven** — Supabase Auth notification emails. Paste each
  file's HTML into the matching template in the Supabase dashboard
  (Authentication → Email templates) or through the Management API auth
  config (`mailer_templates_*_notification_content`). Keep the GoTrue
  placeholders exactly as written (`{{ .Email }}`, `{{ .OldEmail }}`,
  `{{ .Provider }}`, `{{ .FactorType }}`, `{{ .OldPhone }}`,
  `{{ .Phone }}`). The subjects stay as configured — they are not in
  these files.

## Known weak spot (honest)

The MFA emails still show the raw factor type ("totp") — now as the
value of a quiet "Verification method" detail row instead of inside
the sentence, which reads better, but GoTrue only gives the raw value
and its templates cannot map it to words. If the owner dislikes it,
the detail row can be dropped entirely.

The mfa-unenrolled cartoon (hollow shield outline) is the quietest of
the eight — at 88px it reads as "holding a shield outline", which is
what it is, but it is the least expressive. Everything else was
checked by eye and reads clean.
