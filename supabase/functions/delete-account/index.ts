// supabase/functions/delete-account/index.ts
// ─────────────────────────────────────────────────────────────────────────
// Permanent account deletion, server-side (T13 rework — migrations
// 0026/0027, 90-day grace period).
//
// Owner decision, 2026-12-04: deletion is a 90-DAY GRACE PERIOD. When
// a user asks to delete, the account CLOSES immediately but is only
// PERMANENTLY ERASED after 90 days (the user can cancel by signing in
// again inside the 90 days). A bad actor must not be able to wipe the
// proof of bad actions by deleting their account.
//
// This function is the PERMANENT step only. It is called ONLY by the
// cron job (app/api/cron/delete-expired-accounts) for accounts whose
// 90 days are up. It is NOT callable by a user: it accepts ONLY a
// service-role JWT (the cron route holds the service-role key), and
// the user id to delete comes from the request body — trusted here
// because only the server (service-role key holder) can call this
// function at all. A signed-in user calling it with their own JWT is
// refused. There is no user-invoked permanent delete, so the grace
// period cannot be bypassed from the app.
//
// Steps, in order (fail-closed throughout — any failure stops the
// deletion and the account stays closed-pending):
//   1. Verify the caller is the server (service-role JWT).
//   2. Delete the user's files through the Storage API (the only
//      supported way — migration 0014 tried deleting storage.objects
//      rows from SQL and failed live on 2026-12-04 with HTTP 403).
//      Files found from the user's sent messages (`media_path`) plus
//      their avatar folder. If file deletion fails, the account is
//      NOT deleted.
//   3. Call the `permanently_delete_account` RPC (0027), which
//      enforces the grace period (refuses unless deletion was
//      requested at least 90 days ago) and the evidence guard
//      (refuses while open safety reports target the user), then
//      deletes the database rows + the auth user.
//
// Deploy: like username-login, this CANNOT be deployed from the repo.
// The owner runs
//   supabase functions deploy delete-account
// (from the repo root, with the project linked), AFTER running
// migrations 0026–0027 and BEFORE deploying the app code that closes
// accounts. No secrets to set: SUPABASE_URL, SUPABASE_ANON_KEY and
// SUPABASE_SERVICE_ROLE_KEY are injected into Edge Functions by
// Supabase automatically. The key VALUES appear nowhere here, only
// the env var names. Do NOT deploy with --no-verify-jwt: the
// gateway's JWT check is what keeps this function server-only.
//
// Notes:
// - Which files belong to the user: chat-media paths are
//   `{chatId}/{file}` and are stored on the user's sent messages as
//   `media_path` (verified by send_message to belong to the chat), so
//   the function reads them from the messages table with the
//   service-role client. `list()` never returns a file's owner, so
//   storage cannot be enumerated by owner — the messages table is the
//   source of truth. Avatars live at `{userId}/avatar.jpg`, so the
//   function lists the user's own folder in the avatars bucket and
//   removes what is there.
// - Residual, same class as T9 orphans: an upload that never became a
//   message has no message row pointing at it, so this function cannot
//   find it; it is left for the 24-hour orphan cleanup job (0016).
// - Partial failure: if the files are deleted but the RPC then fails,
//   the account stays and the files are already gone. The RPC is a
//   single local transaction that either deletes everything or
//   nothing, so this needs a database error, not a routine failure;
//   it is recorded here rather than hidden. There is no rollback for
//   deleted files.
// - Every failure returns the same generic shape { ok:false,
//   error_code, message } with no internal details, matching the
//   refusal envelope (0025). `error_code` distinguishes the expected
//   skips ('not_due', 'open_reports') from real failures
//   ('delete_failed') so the cron job can report them separately.
// ─────────────────────────────────────────────────────────────────────────

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function fail(error_code: string, message: string): Response {
  return json({ ok: false, error_code, message }, 200);
}

/** A storage path is exactly `{folder}/{file}` — no traversal, no empties. */
function isSafePath(path: string): boolean {
  const parts = path.split("/");
  if (parts.length !== 2) return false;
  const [folder, file] = parts;
  if (!folder || !file) return false;
  return folder !== "." && folder !== ".." && file !== "." && file !== "..";
}

/**
 * The `role` claim of a JWT. The gateway already verified the token's
 * signature (verify_jwt is on for this function), so decoding the
 * payload is safe — this only reads the claim, it never trusts an
 * unverified token. A user id in the body is trusted ONLY when this
 * returns 'service_role', i.e. the caller is the server (cron job).
 */
function jwtRole(authHeader: string): string | null {
  const parts = authHeader.split(" ");
  if (parts.length !== 2) return null;
  const scheme = parts[0];
  if (!scheme || scheme.toLowerCase() !== "bearer") return null;
  const token = parts[1];
  if (!token) return null;
  const segments = token.split(".");
  if (segments.length !== 3) return null;
  const payloadSegment = segments[1];
  if (!payloadSegment) return null;
  try {
    const payload = JSON.parse(
      atob(payloadSegment.replace(/-/g, "+").replace(/_/g, "/")),
    ) as { role?: unknown };
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return json(
      { ok: false, error_code: "method_not_allowed", message: "Could not delete the account. Please try again." },
      405,
    );
  }

  try {
    // Cron-only: only the server (service-role JWT) may call this.
    // A signed-in user calling it directly is refused — permanent
    // deletion runs only after the 90-day grace period, from the cron
    // job. The user id below comes from the body, trusted ONLY on
    // this branch: the body is never a way for a user to name someone
    // else, because a user can never reach this branch.
    const authHeader = req.headers.get("Authorization") ?? "";
    if (jwtRole(authHeader) !== "service_role") {
      return json(
        { ok: false, error_code: "unauthorized", message: "Not authenticated." },
        401,
      );
    }

    const body: unknown = await req.json().catch(() => null);
    const userId =
      typeof (body as { user_id?: unknown } | null)?.user_id === "string"
        ? ((body as { user_id: string }).user_id)
        : "";
    if (!UUID_RE.test(userId)) {
      return fail("delete_failed", "Could not delete the account. Please try again.");
    }
    const uid = userId;

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceRoleKey) {
      // Misconfigured function — still the generic error, never internals.
      return fail("delete_failed", "Could not delete the account. Please try again.");
    }

    const adminClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // ─── 1. The user's sent media (chat-media, `{chatId}/{file}`) ─────
    // media_path is written by send_message after it verifies the path
    // belongs to the chat, so values read here are trustworthy; the
    // shape check below is defence in depth, not the trust boundary.
    const mediaPaths: string[] = [];
    const PAGE = 1000;
    let from = 0;
    for (;;) {
      const { data, error } = await adminClient
        .from("messages")
        .select("media_path")
        .eq("sender_id", uid)
        .not("media_path", "is", null)
        .range(from, from + PAGE - 1);
      if (error) {
        return fail("delete_failed", "Could not delete the account. Please try again.");
      }
      if (!data || data.length === 0) break;
      for (const row of data as { media_path?: unknown }[]) {
        if (typeof row.media_path === "string" && isSafePath(row.media_path)) {
          mediaPaths.push(row.media_path);
        }
      }
      if (data.length < PAGE) break;
      from += PAGE;
    }

    // Remove only files that still exist: list each chat folder once
    // and keep the paths present there, so a stale media_path (already
    // deleted, or pointing at a file that was never stored) cannot
    // make remove() fail the whole deletion.
    const byChat = new Map<string, string[]>();
    for (const path of new Set(mediaPaths)) {
      const [chatId] = path.split("/");
      // Unreachable in practice — isSafePath already proved the path
      // has exactly two non-empty segments — but the guard keeps the
      // typechecker (and any future caller) honest.
      if (!chatId) continue;
      const list = byChat.get(chatId);
      if (list) list.push(path);
      else byChat.set(chatId, [path]);
    }
    const existingPaths: string[] = [];
    for (const [chatId, paths] of byChat) {
      const { data, error } = await adminClient.storage
        .from("chat-media")
        .list(chatId);
      if (error) {
        return fail("delete_failed", "Could not delete the account. Please try again.");
      }
      const present = new Set((data ?? []).map((f) => f.name));
      for (const path of paths) {
        if (present.has(path.split("/")[1])) existingPaths.push(path);
      }
    }
    for (let i = 0; i < existingPaths.length; i += 100) {
      const chunk = existingPaths.slice(i, i + 100);
      const { error } = await adminClient.storage
        .from("chat-media")
        .remove(chunk);
      if (error) {
        return fail("delete_failed", "Could not delete the account. Please try again.");
      }
    }

    // ─── 2. The user's avatar (avatars bucket, `{userId}/avatar.jpg`) ──
    // The folder is listed rather than assuming the filename, so a
    // future extension change cannot leave the file behind.
    const { data: avatarFiles, error: avatarListError } = await adminClient.storage
      .from("avatars")
      .list(uid);
    if (avatarListError) {
      return fail("delete_failed", "Could not delete the account. Please try again.");
    }
    const avatarPaths = (avatarFiles ?? [])
      .filter((f) => f.id !== null)
      .map((f) => `${uid}/${f.name}`);
    if (avatarPaths.length > 0) {
      const { error } = await adminClient.storage
        .from("avatars")
        .remove(avatarPaths);
      if (error) {
        return fail("delete_failed", "Could not delete the account. Please try again.");
      }
    }

    // ─── 3. Database rows + auth user, via the RPC (migration 0027) ───
    // Called with the service-role JWT, so the RPC takes its
    // service-role branch (target = the user_id above). The RPC
    // enforces the grace period and the evidence guard itself, so a
    // refusal here means "not due yet" or "open safety reports" —
    // both are expected skips, mapped to their own codes so the cron
    // job can report them separately from real failures. From here
    // on the files are already gone (see the header note on the
    // partial-failure case), so a failure here is reported, not hidden.
    const { error: rpcError } = await adminClient.rpc(
      "permanently_delete_account",
      { p_user_id: uid },
    );
    if (rpcError) {
      const msg = rpcError.message ?? "";
      if (msg.includes("open safety reports")) {
        return fail("open_reports", "Account has open safety reports and cannot be deleted yet.");
      }
      if (msg.includes("not due yet")) {
        return fail("not_due", "Account deletion is not due yet.");
      }
      return fail("delete_failed", "Could not delete the account. Please try again.");
    }

    return json({ ok: true }, 200);
  } catch {
    return fail("delete_failed", "Could not delete the account. Please try again.");
  }
});
