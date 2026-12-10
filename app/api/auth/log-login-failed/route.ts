/**
 * app/api/auth/log-login-failed/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * F12 (migration 0062): the login-failed log, server-side.
 *
 * A failed sign-in has no session yet, so the browser cannot call
 * log_security_event() any more — the anon grant on that function
 * was revoked in 0062, because anyone on the internet could call it
 * and flood the audit log. This route is the replacement for the
 * email-login half of that path (the username-login half logs inside
 * its Edge Function, which already runs server-side).
 *
 * What it does, and nothing else:
 *   1. Accepts { method: "email" | "username" } — nothing else is
 *      read from the body. No identifier, no password, no error
 *      text is ever logged.
 *   2. Throttles per IP: at most 10 logged failures per IP per
 *      minute, counted on the login_failed rows themselves (the IP
 *      is stored only as a SHA-256 hash in details.ip_hash, never
 *      in plain text). Past the cap the row is silently dropped.
 *      The throttle is per-IP, not global, so one flooder cannot
 *      suppress another IP's logging. The IP comes only from
 *      x-real-ip or the last X-Forwarded-For entry — never the
 *      client-written first entry (G7, migration 0065).
 *   3. Writes one login_failed row through log_security_event()
 *      with the service-role key — the single-writer rule still
 *      holds, and the function itself never throws.
 *
 * It always answers 200: logging is best-effort and must never
 * break, delay, or reveal anything about login. The caller
 * (services/auth-service.ts) fires it and forgets it. A tampered
 * client simply won't call it; the reliable record is the
 * server-side logging in the RPCs and the Edge Function.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";

const MAX_LOGS_PER_IP_PER_MINUTE = 10;

/**
 * The client IP, from a source the client cannot write. Vercel's edge
 * sets x-real-ip to the IP that actually connected, and appends that
 * same IP as the LAST entry of x-forwarded-for. The FIRST
 * x-forwarded-for entry is written by the client itself, so it must
 * never be used: an attacker could log failures under a victim's IP
 * and eat that victim's 10/minute throttle (G7), or rotate a fake IP
 * per request and flood the log past the throttle entirely. Local dev
 * has neither header — then the IP is "unknown" and the throttle
 * counts those rows together, which only ever drops log rows, never
 * a login.
 */
function clientIp(request: NextRequest): string {
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const entries = forwarded.split(",").map((part) => part.trim()).filter(Boolean);
    const last = entries[entries.length - 1];
    if (last) return last;
  }
  return "unknown";
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function POST(request: NextRequest) {
  try {
    const body: unknown = await request.json().catch(() => null);
    const method = (body as { method?: unknown } | null)?.method;
    if (method !== "email" && method !== "username") {
      return NextResponse.json({ ok: false }, { status: 400 });
    }

    const serviceUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!serviceUrl || !serviceKey) {
      // Logging is unavailable — login itself is unaffected.
      return NextResponse.json({ ok: false });
    }
    const service = createClient(serviceUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const ipHash = await sha256Hex(clientIp(request));

    // Per-IP throttle, counted on the rows themselves.
    const windowStart = new Date(Date.now() - 60 * 1000).toISOString();
    const { data: recent, error: countError } = await service
      .from("security_events")
      .select("id")
      .eq("event_type", "login_failed")
      .eq("details->>ip_hash", ipHash)
      .gt("created_at", windowStart);
    if (countError) {
      return NextResponse.json({ ok: false });
    }
    if ((recent ?? []).length >= MAX_LOGS_PER_IP_PER_MINUTE) {
      return NextResponse.json({ ok: true });
    }

    await service.rpc("log_security_event", {
      p_event_type: "login_failed",
      p_details: { method, ip_hash: ipHash },
    });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false });
  }
}
