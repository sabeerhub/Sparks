/**
 * app/api/admin/set-auth-ban/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — F3 (Cloudflare security-audit run, 2026-12-09,
 * migration 0058). Banning in Sparks used to write only a flag in
 * Sparks' own tables: the user's real Supabase login tokens were
 * never cancelled, so a banned user could keep refreshing them and
 * keep using the app through direct Supabase calls.
 *
 * This route is the Auth-level half of the ban. It sets (or clears)
 * the GoTrue ban on the target user with the service-role key:
 *   banned = true  → updateUserById({ ban_duration: '87600h' }) — 10 years.
 *   banned = false → updateUserById({ ban_duration: 'none' }) — lifts it.
 * A GoTrue ban blocks sign-in AND refresh immediately. What it does
 * NOT do, stated plainly: an access token already issued keeps
 * working until it expires (Supabase default 1 hour). The database
 * half of F3 (migration 0058: suspended/banned callers cannot write
 * through RLS or the RPCs) closes the rest.
 *
 * There is deliberately NO "sign out everywhere" step for suspend or
 * session-revoke-only here: the installed @supabase/supabase-js
 * 2.45 has no Auth-level global sign-out by user id —
 * auth.admin.signOut takes the target's JWT, which the admin does
 * not have (verified against the installed client and the current
 * Supabase JS docs). For those actions the database write-blocks +
 * the middleware's revoked_at check + user_sessions.revoked_at do
 * the work, and the caller is told so in services/admin-users-service.ts.
 *
 * Safety, in order:
 *   1. The caller must be signed in (session cookie).
 *   2. The caller must be an admin (is_admin RPC) AND at AAL2
 *      (getAuthenticatorAssuranceLevel, same check as the Control
 *      middleware). A password-only admin cannot ban anyone.
 *   3. The caller cannot ban their own account (the owner banning
 *      themself would lock the only admin out of Auth too).
 *   4. The service-role key must be set (already in Vercel for the
 *      cron routes); if it is not, fail closed with 500.
 *   5. The RPC (admin_ban_user / admin_unban_user) runs FIRST, in
 *      the client — this route only ever touches the Auth ban, never
 *      the Sparks status. If this route fails after the RPC, the
 *      client throws LOUDLY so the admin knows the user may still
 *      be signed in; the ban is never silently half-done.
 */
import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase-server";

export const dynamic = "force-dynamic";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: "Sign in first, then try again." },
      { status: 401 },
    );
  }

  // Admin only, at AAL2 — same two checks as the Control middleware.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: isAdmin, error: adminError } = await (supabase as any).rpc(
    "is_admin",
    { p_user: user.id },
  );
  if (adminError || !isAdmin) {
    return NextResponse.json(
      { ok: false, error: "Admin access required." },
      { status: 403 },
    );
  }
  const { data: aal, error: aalError } =
    await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalError || aal?.currentLevel !== "aal2") {
    return NextResponse.json(
      {
        ok: false,
        error: "Sign in with your authenticator first, then try again.",
      },
      { status: 403 },
    );
  }

  const body = (await request.json().catch(() => null)) as {
    user_id?: unknown;
    banned?: unknown;
  } | null;
  const targetId = typeof body?.user_id === "string" ? body.user_id : "";
  const banned = body?.banned;
  if (!UUID_RE.test(targetId) || typeof banned !== "boolean") {
    return NextResponse.json(
      { ok: false, error: "That request was not valid. Try again." },
      { status: 400 },
    );
  }
  if (banned && targetId === user.id) {
    return NextResponse.json(
      {
        ok: false,
        error: "You cannot ban your own account.",
      },
      { status: 400 },
    );
  }

  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!serviceRoleKey || !supabaseUrl) {
    console.error("set-auth-ban: SUPABASE_SERVICE_ROLE_KEY is not set");
    return NextResponse.json(
      {
        ok: false,
        error:
          "The login server is missing a setting, so the sign-out could not be done. Contact support — the Sparks ban itself still stands.",
      },
      { status: 500 },
    );
  }

  // Stateless admin client: no session is persisted or refreshed.
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { error: banError } = await admin.auth.admin.updateUserById(
    targetId,
    // 10 years. 'none' lifts the ban. (ban_duration is a Go duration
    // string; the installed client types it as string | 'none'.)
    { ban_duration: banned ? "87600h" : "none" },
  );
  if (banError) {
    console.error("set-auth-ban: updateUserById failed", banError.message);
    return NextResponse.json(
      {
        ok: false,
        error:
          "The login server could not be reached, so the sign-out may not have happened. Try again.",
      },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, banned });
}
