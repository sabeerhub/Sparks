/**
 * app/api/admin/use-recovery-code/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — TOTP recovery (Phase 1, plan §4.2, INV-1). When the
 * admin loses their authenticator app, a recovery code is the way back
 * in. A recovery code does NOT elevate the session to AAL2 — Supabase
 * Auth cannot do that for an app-built code. Instead, a valid code
 * authorises this route to REMOVE the admin's TOTP factors (GoTrue
 * Admin API, service-role key); the owner then signs in with password
 * only and re-enrols a new authenticator in Settings → Security.
 *
 * Safety, in order:
 *   1. The caller must be signed in (a session cookie). The route
 *      only ever touches the SIGNED-IN user's own factors — the body
 *      carries the code and nothing else; there is no target user id
 *      to tamper with.
 *   2. The code is verified by the SECURITY DEFINER RPC
 *      verify_admin_recovery_code(), which hashes it server-side,
 *      marks it used in the same statement that finds it
 *      (single-use — atomic UPDATE … WHERE used_at IS NULL
 *      RETURNING, migration 0063, F16), caps the input at 64
 *      characters (migration 0063, F15), and rate-limits server-side
 *      (5 failures in 15 minutes). A wrong code never reaches step 3.
 *   3. Factor removal uses the service-role key (server-only env var
 *      SUPABASE_SERVICE_ROLE_KEY, already set in Vercel for the cron
 *      routes). If the key is not set, the route fails closed with
 *      500 instead of pretending the recovery worked.
 *   4. Ordering: verify-then-delete. If factor removal fails AFTER
 *      the code is spent, the admin simply uses another code (there
 *      are 10, and a spent code is spent by design). The reverse order
 *      would let a wrong code burn the admin's factors — worse.
 *
 * Raw fetch against the Auth Admin API (not the supabase-js admin
 * client) so the route does not depend on which admin MFA methods the
 * installed client version exposes. The list response is accepted as
 * either a bare array or { factors: [...] }.
 */
import { NextResponse, type NextRequest } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

interface AdminFactor {
  id: string;
  factor_type?: string;
  status?: string;
}

export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "Sign in first, then try the recovery code." },
      { status: 401 }
    );
  }

  const body = (await request.json().catch(() => null)) as { code?: unknown } | null;
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!code) {
    return NextResponse.json(
      { ok: false, error: "Enter a recovery code." },
      { status: 400 }
    );
  }

  // F15 (migration 0063): a real recovery code is 16 characters (19
  // with the dashes the UI shows). Refuse anything longer before it
  // is sent to the database to be hashed — an arbitrarily long string
  // must never reach the hash. 64 leaves room for dashes, spaces
  // and paste artefacts. The RPC enforces the same cap server-side.
  if (code.length > 64) {
    return NextResponse.json(
      { ok: false, error: "That recovery code is too long. Check it and try again." },
      { status: 400 }
    );
  }

  // Step 1 — verify the code server-side (single-use, rate-limited).
  // A wrong code stops here: the factors are never touched.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: valid, error: verifyError } = await (supabase as any).rpc(
    "verify_admin_recovery_code",
    { p_code: code }
  );
  if (verifyError || valid !== true) {
    return NextResponse.json(
      {
        ok: false,
        error:
          "That recovery code did not work. Check it and try again — after 5 wrong tries, wait 15 minutes.",
      },
      { status: 403 }
    );
  }

  // Step 2 — remove the admin's TOTP factors via the Auth Admin API.
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!serviceRoleKey || !supabaseUrl) {
    // Fail closed: the code is spent, but the authenticator was NOT
    // removed — say so plainly instead of pretending it worked.
    console.error("use-recovery-code: SUPABASE_SERVICE_ROLE_KEY is not set");
    return NextResponse.json(
      {
        ok: false,
        error:
          "The code was accepted but the authenticator could not be removed. Contact support — the server is missing a setting.",
      },
      { status: 500 }
    );
  }

  const factorsUrl = `${supabaseUrl}/auth/v1/admin/users/${user.id}/factors`;
  const headers = {
    apikey: serviceRoleKey,
    Authorization: `Bearer ${serviceRoleKey}`,
  };

  let factors: AdminFactor[] = [];
  try {
    const listRes = await fetch(factorsUrl, { headers });
    if (!listRes.ok) {
      throw new Error(`list factors failed: ${listRes.status}`);
    }
    const listBody = (await listRes.json().catch(() => null)) as
      | AdminFactor[]
      | { factors?: AdminFactor[] }
      | null;
    factors = Array.isArray(listBody) ? listBody : (listBody?.factors ?? []);
  } catch (e) {
    console.error("use-recovery-code: list factors failed", e);
    return NextResponse.json(
      {
        ok: false,
        error:
          "The code was accepted but the authenticator could not be removed. Try another code, or contact support.",
      },
      { status: 500 }
    );
  }

  const totpFactors = factors.filter((f) => f.factor_type === "totp");
  for (const factor of totpFactors) {
    try {
      const delRes = await fetch(`${factorsUrl}/${factor.id}`, {
        method: "DELETE",
        headers,
      });
      if (!delRes.ok) {
        throw new Error(`delete factor ${factor.id} failed: ${delRes.status}`);
      }
    } catch (e) {
      console.error("use-recovery-code: delete factor failed", e);
      return NextResponse.json(
        {
          ok: false,
          error:
            "The code was accepted but the authenticator could not be fully removed. Try signing in again — if it still asks for a code, use another recovery code.",
        },
        { status: 500 }
      );
    }
  }

  // All TOTP factors are gone. The owner signs in with password only
  // and re-enrols a new authenticator in Settings → Security.
  return NextResponse.json({ ok: true });
}
