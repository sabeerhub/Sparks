/**
 * middleware/auth-middleware.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Re-exported from the root middleware.ts. Handles:
 *   1. Refreshing the Supabase session cookie on every request.
 *   2. Redirecting unauthenticated users away from protected routes.
 *   3. Redirecting authenticated users away from auth screens into the app.
 *   4. Signing out a device whose session row was revoked (T5): the
 *      current session's refresh-token hash is looked up in
 *      user_sessions, and a row with revoked_at set signs the device
 *      out and sends it to /login. Costs one extra DB query per
 *      authenticated request to a protected route.
 *   5. Signing out a closed account (T13 grace period, migration
 *      0027): a profile with deletion_requested_at set is signed out
 *      and sent to /login, where signing in again ASKS first ("Come
 *      back" / "Keep it deleted", owner decision 2026-12-06) and only
 *      restores on an explicit "Come back", once a year (0028).
 *      A closed account deciding on /login is NOT bounced to /chats
 *      (that would sign it straight back out again) — it stays on
 *      the login screen until it chooses. Costs one more DB query
 *      per authenticated request to a protected route, plus one when
 *      a signed-in user opens /login.
 *   6. Sparks Control (Phase 1, migrations 0032–0033): the admin
 *      panel lives at a hidden random path (see CONTROL_PATH below),
 *      admin-only and MFA-gated. A non-admin is redirected to
 *      /chats before any page renders (fail closed); an admin at
 *      AAL1 goes to the MFA challenge when a verified factor
 *      exists, or to Settings → Security to enrol one when it does
 *      not. Costs one RPC call per admin-panel request only.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { hashRefreshToken } from "@/lib/session-token-hash";

const PUBLIC_ROUTES = [
  "/",
  "/og-image", // v1.13.0: share-preview photo — crawlers (WhatsApp/X) fetch it logged-out
  "/sparks-wordmark.png", // Email templates: wordmark header — mail clients fetch it logged-out
  "/email-cartoon-shield.png", // Email templates: security-alert cartoon
  "/email-cartoon-relieved.png", // Email templates: password-changed cartoon
  "/email-cartoon-envelope.png", // Email templates: email-changed cartoon
  "/email-cartoon-linked.png", // Email templates: identity-linked cartoon
  "/email-cartoon-unlinked.png", // Email templates: identity-unlinked cartoon
  "/email-cartoon-mfa-on.png", // Email templates: MFA-enrolled cartoon
  "/email-cartoon-mfa-off.png", // Email templates: MFA-unenrolled cartoon
  "/email-cartoon-phone.png", // Email templates: phone-changed cartoon
  "/api/cron/cleanup", // T10 (Wave F): Vercel Cron calls this logged-out;
  // the route itself enforces CRON_SECRET — this entry only stops
  // the login redirect from swallowing the cron call.
  "/api/cron/delete-expired-accounts", // T13 (grace period): same as above.
  "/login",
  "/signup",
  "/verify-email",
  "/forgot-password",
  "/reset-password",
  "/auth/callback",
  "/onboarding",
];

// Sparks Control — hidden admin-panel path. 2026-12-07, owner-directed:
// the panel must NOT live at a predictable URL such as /control —
// anyone enumerating links would find it and try to attack it. The
// sole entry is the owner-only "Open Control" item in Settings →
// Security. This path is an extra layer, NOT the lock: the admin
// check + MFA in the guard below are the real protection, and they
// hold even if this path is ever discovered. Do not put this string
// in any user-facing text.
const CONTROL_PATH = "/tgqqwxsuw6ymonp9";

export async function authMiddleware(request: NextRequest) {
  let response = NextResponse.next({ request: { headers: request.headers } });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
        set(name: string, value: string, options: CookieOptions) {
          response.cookies.set({ name, value, ...options });
        },
        remove(name: string, options: CookieOptions) {
          response.cookies.set({ name, value: "", ...options });
        },
      },
    }
  );

  const { data: { user } } = await supabase.auth.getUser();
  const path = request.nextUrl.pathname;
  const isPublicRoute = PUBLIC_ROUTES.some(
    (r) => path === r || path.startsWith(r + "/")
  );

  // T5 — enforce single-device revoke. revokeSession() only sets
  // revoked_at; nothing else in the system reads it, so the check
  // lives here, on every authenticated request to a protected route.
  // The current session is identified by the SHA-256 hash of its
  // refresh token (never the token itself — T2).
  //
  // Fail-open by design: if there is no matching row (the session was
  // never recorded — recordSession() is best-effort — or the stored
  // hash went stale after a refresh-token rotation), the request is
  // allowed. Failing closed here would lock out users whose device
  // row simply failed to record. The trade-off is that revocation
  // only bites for sessions whose row can still be matched by hash.
  if (user && !isPublicRoute) {
    const { data: { session } } = await supabase.auth.getSession();
    const tokenHash = await hashRefreshToken(session?.refresh_token);
    if (tokenHash) {
      const { data: sessionRow } = await supabase
        .from("user_sessions")
        .select("revoked_at")
        .eq("user_id", user.id)
        .eq("refresh_token_hash", tokenHash)
        .maybeSingle();

      if (sessionRow?.revoked_at) {
        // Sign out (clears the session cookies on `response`), then
        // redirect to /login carrying those cleared cookies over —
        // returning a fresh redirect response would drop them.
        try {
          await supabase.auth.signOut();
        } catch {
          // Still redirect: the revoked check fires again on the next
          // protected request, so the device stays locked out of the app.
        }
        const redirect = NextResponse.redirect(new URL("/login", request.url));
        for (const cookie of response.cookies.getAll()) {
          redirect.cookies.set(cookie);
        }
        return redirect;
      }
    }
  }

  // T13 — 90-day grace period (migration 0027). A closed account
  // (deletion_requested_at set) cannot use the app — not even on a
  // device that stayed signed in after the request. Sign out (same
  // cookie-carry pattern as T5) and send it to /login, where signing
  // in again asks first ("Come back" / "Keep it deleted") and only
  // restores on an explicit choice, once a year (0028) — or refuses
  // it after the 90 days. Fail-open like T5: if the flag cannot be
  // read (migration not run yet), the request is allowed.
  if (user && !isPublicRoute) {
    const { data: profileRow } = await supabase
      .from("profiles")
      .select("deletion_requested_at")
      .eq("id", user.id)
      .maybeSingle();

    if (
      (profileRow as { deletion_requested_at?: string | null } | null)
        ?.deletion_requested_at
    ) {
      try {
        await supabase.auth.signOut();
      } catch {
        // Still redirect: the check fires again on the next protected
        // request, so the closed account stays locked out of the app.
      }
      const redirect = NextResponse.redirect(new URL("/login", request.url));
      for (const cookie of response.cookies.getAll()) {
        redirect.cookies.set(cookie);
      }
      return redirect;
    }
  }

  // Sparks Control (Phase 1, migrations 0032–0033): the admin panel
  // lives at a hidden random path (NOT /control — the owner decided
  // 2026-12-07 that a predictable URL is a target for anyone
  // enumerating links; the sole entry is the owner-only "Open
  // Control" item in Settings → Security). The panel is admin-only
  // AND MFA-gated, checked before any page renders.
  // Three checks, in order — each refusal leaks nothing (a plain
  // redirect, no error text naming the admin area or the reason):
  //   1. Role: the SECURITY DEFINER is_admin() RPC reads admin_roles
  //      (which has no client policies, so a direct table read would
  //      return zero rows). Fail CLOSED: an RPC error refuses, it
  //      never allows — this is the admin area, the opposite of the
  //      fail-open T5/T13 checks above, which guard ordinary routes.
  //   2. AAL: an admin whose session is AAL1 (password only, MFA not
  //      completed) is refused. getAuthenticatorAssuranceLevel()
  //      decodes the JWT locally when the session is already AAL2 and
  //      lists factors only when it is AAL1, so an elevated admin pays
  //      no extra round trip.
  //   3. Destination: an admin WITH a verified factor goes to the
  //      challenge (CONTROL_PATH + "/mfa") to elevate; an admin with
  //      NO factor enrolled yet goes to Settings → Security to enrol
  //      first (enrolment lives there, not under the panel, so it
  //      stays reachable). The challenge page itself is exempt from
  //      the AAL redirect, or the admin could never reach it.
  // The role check runs for the challenge page too — a non-admin must
  // never reach it. Costs one RPC call (plus one Auth call at AAL1)
  // per admin-panel request only; ordinary routes pay nothing.
  // The hidden path is an extra layer, NOT the lock: the admin check
  // + MFA above are the real protection, and they hold even if the
  // path is ever discovered.
  if (user && (path === CONTROL_PATH || path.startsWith(CONTROL_PATH + "/"))) {
    // 2026-12-07 — pass user.id explicitly. The RPC defaults to
    // auth.uid(), but on a fresh sign-in the middleware's RPC call can
    // run without the JWT attached, so auth.uid() is null and the check
    // wrongly refuses the owner (sent to /chats). user.id here comes
    // from getUser(), which already verified the session.
    const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin", { p_user: user.id });
    if (adminError || !isAdmin) {
      if (adminError) {
        console.error("control role check failed", adminError);
      }
      return NextResponse.redirect(new URL("/chats", request.url));
    }

    if (path !== CONTROL_PATH + "/mfa") {
      const { data: aal, error: aalError } =
        await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      const currentLevel = aal?.currentLevel ?? "aal1";
      const nextLevel = aal?.nextLevel ?? "aal1";
      if (aalError || currentLevel !== "aal2") {
        if (aalError) {
          console.error("control AAL check failed", aalError);
        }
        // A verified factor exists but this session has not used it:
        // send the admin to the challenge to elevate.
        if (!aalError && nextLevel === "aal2") {
          return NextResponse.redirect(new URL(CONTROL_PATH + "/mfa", request.url));
        }
        // No verified factor (or the check failed): enrol first.
        // Fail closed — the panel stays shut either way.
        return NextResponse.redirect(new URL("/settings/security", request.url));
      }
    }
  }

  if (!user && !isPublicRoute) {
    const redirectUrl = new URL("/login", request.url);
    redirectUrl.searchParams.set("redirectTo", path);
    return NextResponse.redirect(redirectUrl);
  }

  // Redirect logged-in users away from auth pages — and from the
  // landing page — back into the app. A logged-in user never sees
  // the landing, the splash, or the login screen: straight to /chats.
  // One exception (T13): a closed account deciding on /login stays
  // there — bouncing it to /chats would sign it straight back out
  // through the check above and lose the choice screen on refresh.
  if (
    user &&
    ["/", "/login", "/signup", "/verify-email", "/forgot-password", "/reset-password"].some(
      (p) => path === p
    )
  ) {
    if (path === "/login") {
      const { data: profileRow } = await supabase
        .from("profiles")
        .select("deletion_requested_at")
        .eq("id", user.id)
        .maybeSingle();
      if (
        (profileRow as { deletion_requested_at?: string | null } | null)
          ?.deletion_requested_at
      ) {
        return response;
      }
    }
    return NextResponse.redirect(new URL("/chats", request.url));
  }

  return response;
}
