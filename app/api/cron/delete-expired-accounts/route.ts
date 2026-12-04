/**
 * app/api/cron/delete-expired-accounts/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * T13 — the permanent step of the 90-day grace period (owner decision
 * 2026-12-04, migration 0027). When a user asks to delete, the account
 * closes immediately (deletion_requested_at set) but is only erased
 * after 90 days. This route runs once a day, finds accounts whose 90
 * days are up, and permanently deletes each one through the
 * `delete-account` Edge Function (files via the Storage API first,
 * fail-closed, then the `permanently_delete_account` RPC, which
 * enforces the grace period and the evidence guard itself).
 *
 * Callable ONLY by Vercel Cron. Same pattern as /api/cron/cleanup:
 * Vercel sends `Authorization: Bearer <CRON_SECRET>` on cron
 * invocations, where CRON_SECRET is an env var the owner sets in
 * Vercel. Anything without that exact header is rejected with 401 —
 * and if CRON_SECRET is not set at all, the route fails closed with
 * 500 instead of running unauthenticated. The middleware lists this
 * path as public (middleware/auth-middleware.ts) ONLY so the login
 * redirect does not swallow the cron call; the CRON_SECRET check
 * below is the real gate, not the middleware.
 *
 * The Edge Function is called with the service-role key (it accepts
 * ONLY service-role JWTs — a user can never invoke permanent
 * deletion), so the route needs SUPABASE_SERVICE_ROLE_KEY plus the
 * anon key (the `apikey` header the function gateway requires) and
 * NEXT_PUBLIC_SUPABASE_URL. All three are server-only env vars the
 * owner sets in Vercel; no values appear in this file.
 *
 * Results: each due account reports `deleted`, `skipped` (not due
 * yet — the RPC refused, so the cron's own cutoff and the RPC agree
 * it stays pending — or open safety reports, so the account stays
 * closed-pending for the owner to review), or `failed` (a real
 * error). Skips do not fail the run; failures do (HTTP 500), so a
 * broken deletion is visible in the Vercel cron logs instead of
 * silently passing.
 *
 * Schedule: vercel.json runs this once a day at 03:30 UTC (30
 * minutes after the cleanup job, so both jobs never hit Supabase at
 * the same instant). Vercel's Hobby plan only allows cron jobs once a
 * day; daily is enough here — an account becomes due once, and a
 * one-day delay in erasing it changes nothing.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

const GRACE_DAYS = 90;

function secretsEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}

type AccountResult = {
  user_id: string;
  status: "deleted" | "skipped" | "failed";
  error_code?: string;
};

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    // Fail closed: without a secret there is nothing to check
    // against, so the route must not run at all.
    return NextResponse.json({ error: "Cron is not configured" }, { status: 500 });
  }

  const auth = request.headers.get("authorization");
  if (!auth || !auth.startsWith("Bearer ") || !secretsEqual(auth.slice("Bearer ".length), cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !serviceKey || !anonKey) {
    return NextResponse.json({ error: "Supabase is not configured" }, { status: 500 });
  }

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Accounts whose 90 days are up: requested at least 90 days ago.
  const cutoff = new Date(Date.now() - GRACE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data: due, error: listError } = await supabase
    .from("profiles")
    .select("id, deletion_requested_at")
    .not("deletion_requested_at", "is", null)
    .lte("deletion_requested_at", cutoff);

  if (listError) {
    return NextResponse.json({ ok: false, error: "Could not list accounts due for deletion" }, { status: 500 });
  }

  const results: AccountResult[] = [];
  let allOk = true;

  for (const row of (due ?? []) as { id: string; deletion_requested_at: string }[]) {
    let result: AccountResult;
    try {
      const res = await fetch(`${url}/functions/v1/delete-account`, {
        method: "POST",
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${serviceKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ user_id: row.id }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error_code?: string;
      } | null;
      if (res.ok && body && body.ok === true) {
        result = { user_id: row.id, status: "deleted" };
      } else if (
        body &&
        (body.error_code === "open_reports" || body.error_code === "not_due")
      ) {
        // Expected skips, not failures: open safety reports keep the
        // account closed-pending for the owner to review; "not due"
        // means the RPC and this route disagreed on the cutoff, so
        // the account stays pending and is retried tomorrow.
        result = { user_id: row.id, status: "skipped", error_code: body.error_code };
      } else {
        result = {
          user_id: row.id,
          status: "failed",
          error_code: body?.error_code ?? "delete_failed",
        };
        allOk = false;
      }
    } catch {
      result = { user_id: row.id, status: "failed", error_code: "delete_failed" };
      allOk = false;
    }
    results.push(result);
  }

  return NextResponse.json(
    { ok: allOk, deleted: results.filter((r) => r.status === "deleted").length, results },
    { status: allOk ? 200 : 500 },
  );
}
