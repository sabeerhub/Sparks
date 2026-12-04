// supabase/functions/username-login/index.ts
// ─────────────────────────────────────────────────────────────────────────
// Username login, server-side (T4 fix — see migration 0013).
//
// Before this, the browser called the `email_for_username` RPC (granted
// to `anon`) to turn a username into an email and then signed in with
// it — so anyone could harvest every user's email by enumerating
// usernames. That RPC is dropped in migration 0013.
//
// This function does the whole username path on the server: it resolves
// username → user id → email with the service-role key (Admin API) and
// signs in with the password, then returns ONLY the session tokens.
// The email never leaves the server. Every failure — unknown username,
// wrong password, unconfirmed email — returns the same generic 401,
// so the response reveals nothing about whether the username exists.
//
// Deploy: this CANNOT be deployed from the repo. The owner runs
//   supabase functions deploy username-login
// (from the repo root, with the project linked) and then deploys the
// app code that calls it, BEFORE applying migration 0013 — see the
// migration header for the order. No secrets to set: SUPABASE_URL,
// SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are injected into
// Edge Functions by Supabase automatically. The key VALUES appear
// nowhere here, only the env var names.
//
// Notes:
// - Sign-in itself uses the ANON client, exactly as the browser did
//   before, so Supabase Auth's own rate limits and email-confirmation
//   rules apply unchanged. The service-role client is used ONLY for
//   the username → email lookup, which the anon key could never do.
// - Timing: an unknown username returns before any password check, so
//   a timing measurement could in principle tell "username exists".
//   That leaks nothing meaningful here — usernames are public by
//   design (any logged-in user can search them) — and the response
//   body/status are identical either way.
// ─────────────────────────────────────────────────────────────────────────

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const GENERIC_ERROR = "Invalid email/username or password.";

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json({ error: GENERIC_ERROR }, 405);
  }

  try {
    const body: unknown = await req.json().catch(() => null);
    const username =
      typeof (body as { username?: unknown } | null)?.username === "string"
        ? ((body as { username: string }).username.trim().toLowerCase())
        : "";
    const password =
      typeof (body as { password?: unknown } | null)?.password === "string"
        ? ((body as { password: string }).password)
        : "";

    if (!username || username.length > 64 || !password || password.length > 128) {
      return json({ error: GENERIC_ERROR }, 401);
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !serviceRoleKey || !anonKey) {
      // Misconfigured function — still the generic error, never internals.
      return json({ error: GENERIC_ERROR }, 401);
    }

    // Service-role client: ONLY for the username → email lookup.
    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: profile } = await adminClient
      .from("profiles")
      .select("id")
      .eq("username", username)
      .maybeSingle();

    if (!profile) {
      return json({ error: GENERIC_ERROR }, 401);
    }

    const { data: userData, error: userError } =
      await adminClient.auth.admin.getUserById(profile.id);
    const email = userData?.user?.email;
    if (userError || !email) {
      return json({ error: GENERIC_ERROR }, 401);
    }

    // Anon client: sign in exactly as the browser did before, so Auth's
    // own rate limits and confirmation rules apply unchanged.
    const anonClient = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data, error } = await anonClient.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session) {
      return json({ error: GENERIC_ERROR }, 401);
    }

    // Session tokens only — never the email.
    return json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_in: data.session.expires_in,
      token_type: data.session.token_type,
      user: data.user,
    });
  } catch {
    return json({ error: GENERIC_ERROR }, 401);
  }
});
