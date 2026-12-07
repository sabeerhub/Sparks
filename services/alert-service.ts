/**
 * services/alert-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — critical security-event email alerts (INV-2, plan
 * §12.0, approved decision 9).
 *
 * STATUS: READY-BUT-OFF. Nothing calls sendCriticalAlert() yet — there
 * is deliberately no call site in this repo. Do not wire one up until
 * the owner confirms the alert address (see below).
 *
 * What it would send: one plain email per CRITICAL security event —
 * subject "Sparks security alert: <event_type>", body with the event
 * id, type, severity, and time (UTC), and a pointer to the Safety
 * dashboard. The email NEVER carries the event details object: the
 * log must never hold identifiers, tokens, passwords, or message
 * content, and an inbox is the wrong place for them even if it did.
 *
 * How it sends: the Resend /emails API over HTTPS (the INV-2 finding:
 * Resend is already used by Sparks, free tier 3,000/month, 100/day
 * as published on 2026-12-06 — re-check at wiring time; critical
 * alerts use about 1% of it). No Resend client library exists in this
 * repo, so this is a plain fetch to the Resend API — the same shape
 * as the existing contact-notify Edge Function. No API key and no
 * address is in this file: the key comes from process.env
 * RESEND_API_KEY and the recipient from process.env
 * SPARKS_ALERT_EMAIL, the sender from RESEND_FROM_EMAIL when set.
 *
 * WHAT IS STILL NEEDED BEFORE ANY CALL SITE EXISTS:
 *   1. The owner confirms the alert address (SPARKS_ALERT_EMAIL) —
 *      the address already used for contact reports, or another one
 *      he names. Until it is set, sendCriticalAlert() returns
 *      { ok: false, reason: "alert_address_not_configured" } and
 *      sends nothing.
 *   2. Confirm RESEND_API_KEY exists where the sender will run
 *      (Supabase secrets if the call site is an Edge Function,
 *      Vercel env vars if it is a server route). The INV-2 finding
 *      flags this as unverified for the Sparks project.
 *   3. A throttle at the call site: at most one email per event type
 *      per hour, so an attack cannot burn the quota or flood the
 *      inbox (INV-2). This module is stateless and does not throttle
 *      — the caller owns that.
 *
 * SERVER-SIDE ONLY. Never import this module from a client component:
 * it reads process.env secrets that must never reach the browser.
 * It never throws — every failure is returned as { ok: false } so a
 * logging path can never break the code that detected the event.
 */

export interface CriticalAlertEvent {
  id: string;
  event_type: string;
  severity: string;
  created_at: string;
}

export interface AlertSendResult {
  ok: boolean;
  /** Machine-readable reason when not ok: 'alert_address_not_configured' | 'alert_key_not_configured' | 'resend_error' | 'network_error'. */
  reason: string;
}

const RESEND_API_URL = "https://api.resend.com/emails";
// Resend's onboarding sender — the same default the contact emails
// use. Overridable with RESEND_FROM_EMAIL once the owner has a
// verified sending domain.
const DEFAULT_FROM = "Sparks Security <onboarding@resend.dev>";

export async function sendCriticalAlert(event: CriticalAlertEvent): Promise<AlertSendResult> {
  const to = (process.env.SPARKS_ALERT_EMAIL ?? "").trim();
  if (!to) {
    return { ok: false, reason: "alert_address_not_configured" };
  }

  const apiKey = (process.env.RESEND_API_KEY ?? "").trim();
  if (!apiKey) {
    return { ok: false, reason: "alert_key_not_configured" };
  }

  const from = (process.env.RESEND_FROM_EMAIL ?? "").trim() || DEFAULT_FROM;

  try {
    const response = await fetch(RESEND_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `Sparks security alert: ${event.event_type}`,
        text:
          `A critical security event was recorded in Sparks.\n\n` +
          `Event: ${event.event_type}\n` +
          `Severity: ${event.severity}\n` +
          `Time (UTC): ${event.created_at}\n` +
          `Event ID: ${event.id}\n\n` +
          `Review it in Sparks Control → Safety. ` +
          `This email carries no event details — the dashboard is the record.`,
      }),
    });

    if (!response.ok) {
      return { ok: false, reason: "resend_error" };
    }
    return { ok: true, reason: "sent" };
  } catch {
    return { ok: false, reason: "network_error" };
  }
}
