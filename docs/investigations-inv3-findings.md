# Sparks Control — Pre-implementation investigation INV-3: retention review

Written 2026-12-06. LOCAL ONLY — never push to the public repo.
This finding gates §9.4 / Phase 5 of the Sparks Control plan
(`docs/admin-dashboard-plan-v2.md`). Nothing in Phase 5 can be built
until this review sets a definite period for every row. Each finding
gives real numbers with sources; anything not verified from an official
source is flagged, not asserted.

---

## What this review decides

The plan's §9.4 listed retention periods as **starting points**, and
two rows were left **under review**: the audit log (`admin_actions`)
and the platform-settings history. Approved decision 10 says: no
indefinite retention by default, and the audit log's "forever"
proposal is NOT approved. This review sets a definite number for
every row, so Phase 5 has something to build. The short version:
**keep six of the seven starting points exactly as proposed, set the
audit log to 2 years, and let the settings history inherit that same
2 years.** Nothing in this policy keeps ordinary data longer than
2 years, and nothing is kept forever.

---

## 1. The law, in plain words (Nigeria)

Sparks serves Nigerian users and the owner is in Nigeria, so Nigerian
law is the law that matters here.

- **The rule: keep data only as long as you need it for the reason
  you collected it.** Section 24(1)(d) of the Nigeria Data Protection
  Act 2023 says personal data must be "retained for not longer than
  is necessary to achieve the lawful bases for which the personal
  data was collected or further processed". That is the whole test.
  The Act does **not** give a number of days or years — any period
  we pick has to be justified by a real purpose, and the purpose
  has to be written down.
- **The fallback numbers, if no period is stated.** The Nigeria Data
  Protection Regulation (NDPR) Implementation Framework, Article 8,
  says that where no retention period is stated in the privacy
  policy or terms, the default is: **3 years after the last active
  use of a digital platform** (6 years after the last transaction
  in a contract). Three independent Nigerian sources agree on this
  reading. Two consequences for this review: (1) **every period in
  this policy must be written into the Terms / privacy policy** —
  the Framework requires the period to be stated in a binding
  document, and stating it is what makes our periods lawful instead
  of falling back to the 3-year default; (2) **no period in this
  policy goes past 3 years** — the longest period recommended here
  is 2 years, which sits under that ceiling.
- **Deleting on request.** The same Framework says personal data
  must be deleted immediately on the data subject's request, **unless
  the person is the subject of an investigation or suit that needs
  the data**. That exception is exactly what the owner's safety-file
  rule already does: the account is erased, but reported evidence
  is kept separately while a case or a legal request needs it (see
  §5). The Act also gives a right to erasure without undue delay
  where data is no longer necessary (section 35).
- **What the law does not do:** it does not demand that we keep
  anything for a minimum time, and it does not set a fixed period
  for logs, reports or audit trails. Every number below is our own
  choice, justified by purpose — which is what the law asks for.

## 2. What the app holds, and how big it gets (cost and size)

Verified from Supabase's own official pricing text
(`supabase.com/llms-full.txt`, read 2026-12-06 — the pricing page's
comparison table is JavaScript-rendered and could not be read as
text, the same honest limit as INV-1):

| Free plan ($0) | Pro ($25/month) |
|---|---|
| 500 MB database size per project | 8 GB disk per project |
| 1 GB file storage | 100 GB file storage |
| 5 GB egress (+ 5 GB cached) | 250 GB egress |
| 50,000 monthly active users | 100,000 monthly active users |
| 2 active projects; paused after 1 week of inactivity | Never paused |
| **No automatic backups** | Daily backups kept 7 days |

Row sizes below are **estimates from the row shapes in the
migrations and the plan** (a `security_events` row is capped at
2,000 characters of details; an `admin_actions` row is ids plus
short text plus small JSON) — not measurements, because these tables
do not exist yet except `security_events`.

| Table | Typical row | At today's scale (7 users) | At 100 events/actions a day (heavy) |
|---|---|---|---|
| `security_events` | ~250 bytes (max ~2.3 KB) | A handful of rows | ~9 MB per year |
| `admin_actions` | ~0.5–1 KB | Zero rows (not built yet); owner-only admin, a few actions a day at most | ~7 MB per year |
| `reports` + `report_evidence` | ~0.5 KB per report; evidence is a message copy (max ~4 KB) or an image in Storage | Zero rows (not built yet) | A few MB per year |
| `verification_evidence` | An ID photo, ~0.5–2 MB per file, in the `verification-evidence` bucket | Zero rows (not built yet) | Capped by the 30-day delete (see §4) |
| `user_warnings`, `appeals` | ~0.5 KB per row | Zero rows (not built yet) | Under 1 MB per year |

The conclusion from the numbers: **at today's scale (7 users) all
of these tables together are well under 1 MB, and at 1,000 users
with proportional activity they are still tens of MB — the 500 MB
free tier is not the binding constraint at any plausible near-term
scale.** The periods below are driven by the law and by what the
work needs, not by running out of space. Pro ($25/month, 8 GB) is
not needed for retention reasons. Two side notes: (1) Free has no
automatic backups, so a deleted row does not linger in a backup —
one less thing to worry about. On Pro, daily backups are kept 7
days, so a deleted row could exist in a backup for up to 7 days;
that is normal (backups are not live data) and acceptable.
(2) File storage (1 GB free) is the only tight limit, and only the
verification-evidence bucket touches it — which is why the 30-day
delete on ID documents matters (see §4).

## 3. Row-by-row recommendations

### 3.1 `security_events` informational / low — 90 days (KEEP)

Starting point was 90 days; keep it. Low and informational events
are things like a message refused because it was too long, or a
Spark request refused because one is already pending. Their purpose
is short-lived: spotting a pattern (one user probing the limits
over days or weeks) and answering a user who asks "why was my
message refused last month?" Ninety days covers both. After that
they are noise, and keeping them longer would only grow the table
for no purpose — which is what section 24(1)(d) forbids.

### 3.2 `security_events` medium and higher — 1 year (KEEP)

Starting point was 1 year; keep it. Medium and higher events are
failed-login bursts, call abuse, admin access attempts, suspicious
patterns — the kind of thing an investigation, an appeal, or a real
legal request refers to months later. A year covers a full cycle of
those: a complaint in January can still be checked against an attack
in the previous spring. It is also well under the NDPR 3-year
default ceiling. It is far longer than Supabase's own Auth audit
logs (24 hours on Free, 7 days on Pro, from the same official
pricing text) — but those are Supabase's internal logs, not ours;
our table is our own record, and a year is what the work needs.

**Enforcement note (important):** the live `security_events`
table (migration 0019) has **no severity column** — only
`event_type` and `details`. The plan's migration 0030 adds the
`severity` column before this retention job runs, and the job
depends on it. If the column is ever missing, the job must fall
back to classifying by event type (`login_failed`,
`call_refused`, `rate_limit_hit` = medium or higher;
`send_blocked`, `spark_refused` = low) — never delete by guessing,
and never keep everything because the column is absent.

### 3.3 `admin_actions` (audit log) — 2 years (SET — this was under review)

This is the row the "forever" proposal was rejected for, so it
needs a real number. **Set it to 2 years.** The reasons:

- **It must outlive the things it records.** The audit log is the
  proof of what the admin did — who banned whom, who changed a
  setting, who granted a badge. Reports, warnings and appeals are
  all kept 1 year. If the audit log were also 1 year, the proof of
  a decision could vanish at the same moment as the decision
  itself. Two years means the proof survives a full year past the
  thing it proves, which covers a late complaint ("why was I banned
  14 months ago?") and a legal request about an old action.
- **It must still end.** "Forever" was rejected for a reason:
  section 24(1)(d) does not allow keeping personal data with no
  end date, and the NDPR default ceiling is 3 years. Two years is
  a definite end, under that ceiling, and long enough for the
  purpose.
- **Its privacy weight is low.** The log holds admin, action,
  target, reason and previous/new state — no message content, no
  passwords, no tokens, no dates of birth (the plan forbids those
  in the log). That is why 2 years is justifiable where 2 years
  for message copies would not be.

**Enforcement note (important):** the plan gives the audit log a
trigger that raises on ANY UPDATE or DELETE, to stop tampering.
A retention job that deletes old rows would trip that same
trigger — so the 2-year period is **unenforceable unless the
migration also carves out the retention job**. The migration must
let the retention function delete (for example, the function sets
a session flag the trigger honours) and nothing else. Without
that carve-out, rows accumulate forever and the rejected
"forever" comes back silently through a bug. "Append-only" still
holds: nobody edits history; the retention job is the only
deleter, and it deletes whole old rows on schedule, never edits
one. One more implementation note: `admin_id` and
`target_user_id` in this table must be `ON DELETE SET NULL`, so
deleting an admin's account neither fails nor wipes the log —
the row survives and the actor simply becomes unknown.

### 3.4 `reports` + evidence — evidence: case close + 90 days (KEEP); case record: 1 year (KEEP)

Starting points were case close + 90 days for the evidence and
1 year for the case record; keep both.

- **The evidence** is a copy of a reported message — someone
  else's private words, submitted voluntarily by the reporter.
  Its purpose ends when the case is decided. Ninety days after
  the case closes covers a late appeal, a follow-up report about
  the same person, or a legal request that arrives just after the
  decision. After that, keeping another person's message copy
  serves no purpose and the law says to let it go.
- **The case record** (category, decision, reason — no message
  copy) is kept 1 year because the repeat-offender check needs
  history: if the same person is reported again months later, the
  admin needs to see the earlier decision. A year covers that,
  and the record holds no message content, so its privacy weight
  is low.

### 3.5 `verification_requests` + evidence — evidence: decision + 30 days (KEEP); request record: 1 year (KEEP)

Starting points were decision + 30 days for the evidence and
1 year for the request record; keep both.

- **The evidence is the most sensitive thing in the system** —
  a government ID or an official document. Its purpose ends the
  moment the decision is made. Thirty days after the decision is
  a short grace for "you declined me, let me see why" or for
  correcting a wrong decision. Longer would leave ID documents
  lying in a bucket for no reason, which data minimisation
  forbids. It also keeps the file-storage pile small (see §2).
  One supporting anchor, secondary source only: Meta deletes a
  government ID 30 days after review — the same number, arrived
  at independently.
- **The request record** (who asked, which badge, the decision,
  the reason — no documents) is kept 1 year to stop
  re-application spam and to answer "why was I declined?" A
  year covers that.

### 3.6 `user_warnings` — 1 year (KEEP)

Starting point was 1 year; keep it. A warning's purpose is
repeat-offender history: if the same user is reported again, the
admin needs to see they were already warned. A year covers that.
After a year with no further trouble the warning is stale, and
keeping it longer would punish someone forever for one warning.
The user can see their own warning, so the period is not hidden
from them. On account deletion the row goes with the account
(`user_id` cascade), which is right — a deleted account has no
future behaviour to warn about.

### 3.7 `appeals` — 1 year after the decision (KEEP)

Starting point was 1 year after the decision; keep it. An
appeal's purpose is to reverse a wrong decision and to prove the
process was fair. A year after the decision covers a second
complaint or a legal question about the same decision. The clock
starts at `decided_at`; **open appeals are never deleted by the
job** — they are still live work, and only decided ones age out.
On account deletion the row goes with the account (cascade),
which is right: the appeal was that user's challenge to an action
against their account, and the account is gone.

### 3.8 `platform_settings` history — 2 years, same as the audit log (SET — this was under review)

This row is resolved by inheritance, not by a new number. The
settings history **is** the `admin_actions` previous/new state —
there is no separate history table (§3.8: changing a value writes
an `admin_actions` row with previous/new state). So its period is
whatever the audit log's period is: **2 years**, enforced by the
same job, with no separate job and no separate number. The
"under review" is closed by this sentence.

## 4. How retention and the 90-day deletion erase interact

The owner decided on 2026-12-04: an account that asks to delete
is closed at once and permanently erased after 90 days, and
reported evidence is kept separately in a safety file, handed over
only on a real legal request. These are the rules for how the two
systems meet — stated here so Phase 5 does not have to guess:

1. **Erasing an account does not erase the safety file.** The
   safety file is `reports` + `report_evidence`: a separate copy
   of what the reporter submitted. When a user is deleted, the
   report rows stay (the user ids become null — `ON DELETE SET
   NULL` in the plan) and the evidence stays until **its own**
   clock runs out (case close + 90 days). That is the design
   working as intended, not a leak: the file was kept separately
   precisely so deleting the account cannot wipe the proof.
2. **The retention periods are maximums, not minimums.** If an
   account is deleted, its warnings and appeals go with it at
   once (cascade), and its verification evidence goes with the
   request at once (cascade) — earlier deletion is never a
   violation of a rule that says "keep no longer than this".
   The clocks in §3 are the latest a row may live, not a promise
   to keep it that long.
3. **A legal request freezes the clock.** If a real legal request
   arrives for data that is still inside its period, that data
   must not be deleted while the request is live. See §5 — the
   retention job must check for a hold first.
4. **If the data is already gone, the answer is "we no longer
   hold it".** If a legal request arrives after the retention
   period ran out and the row was deleted, there is nothing to
   hand over — and that is lawful, because the law requires
   keeping data no longer than necessary. The retention schedule
   is the reason the data is gone, and it should be stated in the
   Terms so the answer is honest and checkable.

## 5. Legal holds — one small thing Phase 5 must build

Without this, the cron job could delete evidence the police have
asked for. Phase 5 must add a tiny `legal_holds` table (what is
held, why, who set it, when it was released) and every prune
function must skip anything under a hold. A hold **pauses** the
clock; it does not reset it — when the hold is released, the
original clock resumes. Only the owner sets or releases a hold.
This is a small table and a check in each prune function, not a
new system.

## 6. Enforcement — how the periods actually happen

- **The mechanism already exists.** The cleanup route
  (`app/api/cron/cleanup/route.ts`) is CRON_SECRET-guarded (exact
  match with `timingSafeEqual`, fails closed with 500 if the
  secret is not set, 401 without it), runs through a service-role
  client, and calls prune functions. The retention jobs extend
  that same route — one prune function per table, with the periods
  as constants in the SQL, not magic numbers in the route — and
  the route reports how many rows each job deleted, so the owner
  can see it worked. The delete-expired-accounts cron already
  follows the same pattern at 03:30 UTC.
- **Once a day is enough.** Vercel's Hobby plan runs cron jobs at
  most once a day, firing anywhere inside the scheduled hour
  (verified from Vercel's own cron docs, 2026-12-06; expressions
  more frequent than daily fail the deployment). The existing
  cleanup runs daily at 03:00 UTC. A row deleted a day late is
  not a legal problem — the law asks for a schedule that is
  actually honoured, not to-the-minute deletion. No Pro plan is
  needed for this.
- **Storage files need a two-step delete.** Deleting a
  `report_evidence` or `verification_evidence` row does **not**
  delete the file in the bucket. The job must delete the file
  first through the Storage API (service role), then delete the
  row — the same lesson as the T13 delete bug, where deleting
  `storage.objects` rows directly from SQL is forbidden. If the
  file delete fails, keep the row and retry tomorrow (fail
  closed). If the job only deletes rows, evidence files pile up
  in the bucket forever and the retention promise is silently
  broken.
- **What cannot be enforced automatically:** (a) the audit-log
  trigger carve-out (§3.3) has to be designed in the migration —
  the cron cannot do it alone; (b) a legal hold (§5) is a human
  decision — the job can only check for it; (c) the periods have
  to be written into the Terms / privacy policy (§1) — no job
  does that. Everything else — every row in §3 — is a date
  comparison in a prune function, fully automatic.
- **Cron Jobs are legacy.** Vercel's own docs say Cron Jobs will
  be migrated to Schedules (beta). That is a future migration
  note, not a blocker: the daily retention job works on Cron
  Jobs today, and moving it to Schedules later changes the
  trigger, not the periods.

## 7. What I could not verify (honest gaps)

- **The big apps' moderation-log periods: not verified, so not
  copied.** I could not find a published, citable retention
  period for moderation logs or reports at Instagram, WhatsApp
  or X. Meta's policy keeps data as long as it decides it needs
  it, with no fixed period (secondary summaries of the policy).
  The only hard numbers found are about account deletion, not
  moderation: a 2024 Incogni study found Facebook, Instagram,
  YouTube, Messenger and Discord keep personal data 180 days
  after an account is deleted, WhatsApp 90 days, X 30 days
  (secondary source, 2024 — the numbers may have changed since).
  Meta deletes a government ID 30 days after review (secondary
  summary of a policy change). None of these is a moderation-log
  standard to copy, so this review sets its periods from Nigerian
  law and operational need instead — and says so plainly.
- **The Supabase pricing page's comparison table** is
  JavaScript-rendered and could not be read as text (same honest
  limit as INV-1). The free-tier numbers in §2 come from
  Supabase's own official pricing text (`supabase.com/llms-full.txt`),
  which states the same limits — that is the verification.
- **Row sizes in §2 are estimates from the row shapes**, not
  measurements — the tables do not exist yet except
  `security_events`. The conclusion (the free tier is not the
  binding constraint) holds with a wide margin even if the
  estimates are off by a factor of ten.
- **The NDPR Framework's 3-year default** is cited from three
  independent Nigerian sources that agree (Legal500, UUBO, and a
  training deck), not from the Framework document itself — I
  could not read the Framework's Article 8 text directly. If the
  owner wants it checked against the original, that is a
  follow-up, not a blocker: the Act's own section 24(1)(d) text
  was read directly.

## 8. Verdict

Keep six of the seven starting points exactly as proposed, set the
audit log to 2 years, and let the settings history inherit that
same 2 years — because the audit log must outlive the decisions it
proves but must still end, because evidence about other people
should go as soon as its case is over, and because the most
sensitive thing in the system, an ID document, should never sit
around longer than 30 days after the decision. Publish every period
in the Terms so the law's "state it in writing" rule is met, build
the legal-hold check and the two-step file delete into the prune
jobs, and carve the retention job out of the audit log's
tamper-trigger — otherwise the periods in this review are words on
a page, not a system that actually deletes. Nothing here needs a
paid plan, and nothing here keeps data forever.

| Data | Final period | Change from starting point |
|---|---|---|
| `security_events` informational / low | 90 days | Keep |
| `security_events` medium and higher | 1 year | Keep |
| `admin_actions` (audit log) | **2 years** | **Set (was under review; "forever" stays rejected)** |
| `reports` evidence | Case close + 90 days | Keep |
| `reports` record | 1 year | Keep |
| `verification_requests` evidence | Decision + 30 days | Keep |
| `verification_requests` record | 1 year | Keep |
| `user_warnings` | 1 year | Keep |
| `appeals` | 1 year after decision | Keep |
| `platform_settings` history | **2 years (same as `admin_actions`)** | **Set (was under review; inherits the audit log)** |

## Sources (INV-3)

- Nigeria Data Protection Act 2023, section 24(1)(d) (Act text):
  https://ig.ncc.gov.ng/etiti/1084/echiche
- NDPA 2023, section 24 (second source, same text):
  https://lawcarenigeria.com/nigeria-data-protection-act-2023/
- NDPR Implementation Framework Article 8 default periods
  (3 years after last active use; state the period in the terms)
  — three agreeing Nigerian sources:
  https://www.legal500.com/intelligence/nigeria/privacy/record-retention-compliance-for-business-organisationssup1-sup
  https://uubo.org/wp-content/uploads/2023/04/DO-YOU-KNOW-HOW-LONG-YOUR-ORGANISATION-CAN-RETAIN-CUSTOMERS-PERSONAL-DATA.pdf
  https://businessamlive.com/reflection-on-ndprs-retention-of-records/
- NDPA section 24 principles and section 35 erasure (summary):
  https://policypilot.sabiapps.com/frameworks/ndpa
- Supabase official pricing text, Free plan limits (500 MB
  database, 1 GB file storage, 5 GB egress, 50,000 MAU, no
  automatic backups; Pro 8 GB / 100 GB / daily backups 7 days):
  https://supabase.com/llms-full.txt
- Vercel Cron Jobs usage and pricing (Hobby: 100 jobs, once per
  day, per-hour precision; legacy, migrating to Schedules):
  https://vercel.com/docs/cron-jobs/usage-and-pricing
- Big-app retention figures (secondary, account deletion not
  moderation — see §7):
  https://www.digit.fyi/social-media-data-retention/
  https://termsbrief.com/facebook/privacy
- Plan sections relied on: §3.2 (verification), §3.4 (warnings),
  §3.5 (reports, evidence, appeals), §3.6 (security events),
  §3.7 (audit log), §3.8 (settings), §9.4 (retention table),
  §12.0 (INV-3), and migrations 0019 (`security_events`) and
  `app/api/cron/cleanup/route.ts` (existing prune route).
