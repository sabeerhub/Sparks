/**
 * services/admin-users-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — typed client wrappers for the Phase 2 admin RPCs
 * (migration 0039). Every RPC returns a jsonb envelope
 * { ok: true, ... } / { ok: false, error_code, message } (the 0025
 * pattern); the wrappers unwrap it and throw the envelope's message
 * on refusal, so pages only handle plain errors.
 *
 * Read RPCs: admin_home_counts, admin_signups_by_day,
 * admin_storage_stats, admin_health_check, admin_list_users,
 * admin_get_user, admin_search_user_by_email,
 * admin_total_spark_points (migration 0050).
 *
 * Spark points (migration 0050) are read here, not from the RPCs:
 * the list/detail RPCs predate points, so this service reads
 * spark_point_balances directly (the table's RLS allows owner or
 * admin) and merges the totals in. A failed read leaves
 * spark_points null and the UI shows "Unavailable" — the page
 * never fails because points are missing.
 * Action RPCs: admin_warn_user, admin_suspend_user, admin_ban_user,
 * admin_unban_user, admin_revoke_user_sessions. The sensitive four
 * (suspend, ban, unban, revoke) require a fresh sign-in within 10
 * minutes, enforced server-side — the detail page calls
 * reauthenticateAdmin() (password, same pattern as
 * services/account-service.ts) before calling them.
 *
 * admin_get_user_reports is Phase 4's RPC (0041, not built yet): the
 * wrapper calls it and returns an empty history on ANY error, so the
 * user detail page shows report history as unavailable instead of
 * failing the whole page until Phase 4 lands.
 *
 * No wrapper here ever returns or logs a date of birth, an email, a
 * token, or message content — the RPCs never send them.
 */
import { createClient } from "@/lib/supabase";
import type { AdminUserReports } from "@/types";

const supabase = createClient();

/** Timezone the Overview screen states next to its dates. */
export const ADMIN_TIMEZONE = "Africa/Lagos";

/** The jsonb envelope every Phase 2 admin RPC returns. */
export interface AdminEnvelope {
  ok: boolean;
  error_code?: string;
  message?: string;
  [key: string]: unknown;
}

export interface AdminHomeCounts {
  total_users: number;
  new_today: number;
  new_week: number;
  new_month: number;
  messages_total: number;
  messages_today: number;
  calls_total: number;
  calls_today: number;
  /** Accepted / (accepted + declined + missed), or null when no call was ever answered, declined or missed. */
  calls_answered_rate: number | null;
  dau: number;
  wau: number;
  mau: number;
  suspended_count: number;
  banned_count: number;
  storage_bytes: number;
  // Phase 5 adds these in 0043 — optional until then, so the nav
  // badges stay hidden (never crash) while the fields are absent.
  pending_verifications?: number;
  pending_reports?: number;
  critical_events?: number;
}

export interface AdminSignupDay {
  day: string;
  signups: number;
  active_users: number;
}

export interface AdminStorageStats {
  total_bytes: number;
  file_count: number;
  chat_media_bytes: number;
  chat_media_files: number;
  avatars_bytes: number;
  avatars_files: number;
  largest_chats: { chat_id: string; bytes: number; files: number }[];
}

export interface AdminHealthCheck {
  db_ok: boolean;
  select_1_ms: number;
  profiles_count_ms: number;
  checked_at: string;
}

export interface AdminUserRow {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  created_at: string;
  account_status: "active" | "suspended" | "banned";
  badges: string[];
  is_premium: boolean;
  last_activity: string | null;
  /** Migration 0050 — the user's Sparks total. Null when the balance
      could not be read (the UI shows "Unavailable"); 0 is a real total. */
  spark_points: number | null;
}

export interface AdminUserWarning {
  id: string;
  reason: string;
  warned_by: string | null;
  warned_by_username: string | null;
  created_at: string;
  acknowledged_at: string | null;
}

export interface AdminUserSecurityEvent {
  id: string;
  event_type: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface AdminUserDetail {
  id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  bio: string | null;
  location: string | null;
  created_at: string;
  account_status: "active" | "suspended" | "banned";
  status_reason: string | null;
  status_changed_at: string | null;
  // Migration 0044 — personal or business. Only the owner may
  // change it (admin_set_account_category). Business accounts may
  // request verification; personal accounts get the tick directly.
  account_category: "personal" | "business";
  is_verified: boolean;
  // Migration 0047 — gold Business badge mirror. A user holds at
  // most one verified badge: is_business_verified → gold, else
  // is_verified → blue, else none.
  is_business_verified: boolean;
  is_premium: boolean;
  /** Migration 0050 — the user's Sparks total. Null when the balance
      could not be read (the UI shows "Unavailable"); 0 is a real total. */
  spark_points: number | null;
  chats_count: number;
  messages_sent: number;
  calls_count: number;
  warnings: AdminUserWarning[];
  security_events: AdminUserSecurityEvent[];
}

/** Throw the envelope's message on refusal; return the envelope on success. */
function unwrapEnvelope(data: unknown, fallback: string): AdminEnvelope {
  const envelope = data as AdminEnvelope | null;
  if (!envelope || typeof envelope !== "object" || typeof envelope.ok !== "boolean") {
    throw new Error(fallback);
  }
  if (envelope.ok === false) {
    throw new Error(
      typeof envelope.message === "string" && envelope.message
        ? envelope.message
        : fallback,
    );
  }
  return envelope;
}

/** One place for the RPC call + transport error + envelope unwrap. */
async function callAdminRpc(
  name: string,
  args: Record<string, unknown>,
  fallback: string,
): Promise<AdminEnvelope> {
  // (supabase as any): arg-bearing RPCs use the repo's established cast.
  const { data, error } = await (supabase as any).rpc(name, args);
  if (error) throw error;
  return unwrapEnvelope(data, fallback);
}

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Migration 0050 — read Sparks totals straight from the balances
 * table (RLS allows owner or admin). Defensive by design: any error
 * returns an empty map and the caller leaves spark_points null, so a
 * points read can never break the users list or detail page.
 */
async function getSparkTotals(
  userIds: string[],
): Promise<Map<string, number>> {
  const totals = new Map<string, number>();
  if (userIds.length === 0) return totals;
  try {
    const { data, error } = await (supabase as any)
      .from("spark_point_balances")
      .select("user_id, total")
      .in("user_id", userIds);
    if (error || !Array.isArray(data)) return totals;
    for (const row of data as Record<string, unknown>[]) {
      const id = typeof row.user_id === "string" ? row.user_id : "";
      if (id) totals.set(id, asNumber(row.total));
    }
  } catch {
    // Leave the map empty — callers treat missing as "Unavailable".
  }
  return totals;
}

/** Migration 0050 — total Sparks in circulation (Overview card). Null when unreadable. */
export async function getAdminTotalSparkPoints(): Promise<number | null> {
  try {
    const { data, error } = await (supabase as any).rpc(
      "admin_total_spark_points",
    );
    if (error || typeof data !== "number") return null;
    return data;
  } catch {
    return null;
  }
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ─── Overview ───────────────────────────────────────────────────────────────

export async function getAdminHomeCounts(
  tz: string = ADMIN_TIMEZONE,
): Promise<AdminHomeCounts> {
  const env = await callAdminRpc(
    "admin_home_counts",
    { p_tz: tz },
    "Couldn't load overview counts. Please try again.",
  );
  return {
    total_users: asNumber(env.total_users),
    new_today: asNumber(env.new_today),
    new_week: asNumber(env.new_week),
    new_month: asNumber(env.new_month),
    messages_total: asNumber(env.messages_total),
    messages_today: asNumber(env.messages_today),
    calls_total: asNumber(env.calls_total),
    calls_today: asNumber(env.calls_today),
    calls_answered_rate:
      typeof env.calls_answered_rate === "number" ? env.calls_answered_rate : null,
    dau: asNumber(env.dau),
    wau: asNumber(env.wau),
    mau: asNumber(env.mau),
    suspended_count: asNumber(env.suspended_count),
    banned_count: asNumber(env.banned_count),
    storage_bytes: asNumber(env.storage_bytes),
    // Phase 5 (0043) adds these — read defensively until then.
    pending_verifications:
      typeof env.pending_verifications === "number" ? env.pending_verifications : undefined,
    pending_reports:
      typeof env.pending_reports === "number" ? env.pending_reports : undefined,
    critical_events:
      typeof env.critical_events_today === "number" ? env.critical_events_today : undefined,
  };
}

export async function getAdminSignupsByDay(
  days: number = 30,
  tz: string = ADMIN_TIMEZONE,
): Promise<AdminSignupDay[]> {
  const env = await callAdminRpc(
    "admin_signups_by_day",
    { p_days: days, p_tz: tz },
    "Couldn't load signup history. Please try again.",
  );
  const rows = Array.isArray(env.days) ? env.days : [];
  return rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      day: asString(r.day),
      signups: asNumber(r.signups),
      active_users: asNumber(r.active_users),
    };
  });
}

export async function getAdminStorageStats(): Promise<AdminStorageStats> {
  const env = await callAdminRpc(
    "admin_storage_stats",
    {},
    "Couldn't load storage stats. Please try again.",
  );
  const largest = Array.isArray(env.largest_chats) ? env.largest_chats : [];
  return {
    total_bytes: asNumber(env.total_bytes),
    file_count: asNumber(env.file_count),
    chat_media_bytes: asNumber(env.chat_media_bytes),
    chat_media_files: asNumber(env.chat_media_files),
    avatars_bytes: asNumber(env.avatars_bytes),
    avatars_files: asNumber(env.avatars_files),
    largest_chats: largest.map((row) => {
      const r = row as Record<string, unknown>;
      return {
        chat_id: asString(r.chat_id),
        bytes: asNumber(r.bytes),
        files: asNumber(r.files),
      };
    }),
  };
}

export async function getAdminHealthCheck(): Promise<AdminHealthCheck> {
  const env = await callAdminRpc(
    "admin_health_check",
    {},
    "Couldn't check system health. Please try again.",
  );
  return {
    db_ok: env.db_ok === true,
    select_1_ms: asNumber(env.select_1_ms),
    profiles_count_ms: asNumber(env.profiles_count_ms),
    checked_at: asString(env.checked_at),
  };
}

// ─── Users ──────────────────────────────────────────────────────────────────

export interface ListAdminUsersParams {
  query?: string;
  status?: "all" | "active" | "suspended" | "banned";
  cursor?: string | null;
  limit?: number;
}

export async function listAdminUsers(
  params: ListAdminUsersParams = {},
): Promise<{ users: AdminUserRow[]; nextCursor: string | null }> {
  const env = await callAdminRpc(
    "admin_list_users",
    {
      p_query: params.query ?? null,
      p_status: params.status && params.status !== "all" ? params.status : null,
      p_cursor: params.cursor ?? null,
      p_limit: params.limit ?? 50,
    },
    "Couldn't load users. Please try again.",
  );
  const rows = Array.isArray(env.users) ? env.users : [];
  // Migration 0050 — merge real Sparks totals (null when unreadable).
  const ids = rows.map((row) => asString((row as Record<string, unknown>).id));
  const totals = await getSparkTotals(ids);
  return {
    users: rows.map((row) => {
      const r = row as Record<string, unknown>;
      const status = r.account_status;
      const id = asString(r.id);
      return {
        id,
        username: asString(r.username),
        full_name: asString(r.full_name),
        avatar_url: typeof r.avatar_url === "string" ? r.avatar_url : null,
        created_at: asString(r.created_at),
        account_status:
          status === "suspended" || status === "banned" ? status : "active",
        badges: Array.isArray(r.badges)
          ? (r.badges as unknown[]).map((b) => String(b))
          : [],
        is_premium: r.is_premium === true,
        last_activity:
          typeof r.last_activity === "string" ? r.last_activity : null,
        spark_points: totals.has(id) ? (totals.get(id) as number) : null,
      } as AdminUserRow;
    }),
    nextCursor: typeof env.next_cursor === "string" ? env.next_cursor : null,
  };
}

export async function getAdminUser(userId: string): Promise<AdminUserDetail> {
  const env = await callAdminRpc(
    "admin_get_user",
    { p_user_id: userId },
    "Couldn't load this user. Please try again.",
  );
  const detail = mapAdminUserDetail((env.user ?? {}) as Record<string, unknown>);
  // Migration 0050 — merge the real Sparks total (null when unreadable).
  const totals = await getSparkTotals([detail.id]);
  detail.spark_points = totals.has(detail.id)
    ? (totals.get(detail.id) as number)
    : null;
  return detail;
}

/** Map the detail object both admin_get_user and admin_search_user_by_email return. */
function mapAdminUserDetail(u: Record<string, unknown>): AdminUserDetail {
  const warnings = Array.isArray(u.warnings) ? u.warnings : [];
  const events = Array.isArray(u.security_events) ? u.security_events : [];
  // Pre-existing bug fixed in 0044: this used to read a bare `status`
  // (the DOM global window.status, always ""), so account_status was
  // always mapped to "active" on the detail page. It now reads the
  // row's own account_status, like listAdminUsers does.
  const status = u.account_status;
  return {
    id: asString(u.id),
    username: asString(u.username),
    full_name: asString(u.full_name),
    avatar_url: typeof u.avatar_url === "string" ? u.avatar_url : null,
    bio: typeof u.bio === "string" ? u.bio : null,
    location: typeof u.location === "string" ? u.location : null,
    created_at: asString(u.created_at),
    account_status:
      status === "suspended" || status === "banned" ? status : "active",
    status_reason: typeof u.status_reason === "string" ? u.status_reason : null,
    status_changed_at:
      typeof u.status_changed_at === "string" ? u.status_changed_at : null,
    account_category: u.account_category === "business" ? "business" : "personal",
    is_verified: u.is_verified === true,
    is_business_verified: u.is_business_verified === true,
    is_premium: u.is_premium === true,
    spark_points: null,
    chats_count: asNumber(u.chats_count),
    messages_sent: asNumber(u.messages_sent),
    calls_count: asNumber(u.calls_count),
    warnings: warnings.map((row) => {
      const w = row as Record<string, unknown>;
      return {
        id: asString(w.id),
        reason: asString(w.reason),
        warned_by: typeof w.warned_by === "string" ? w.warned_by : null,
        warned_by_username:
          typeof w.warned_by_username === "string" ? w.warned_by_username : null,
        created_at: asString(w.created_at),
        acknowledged_at:
          typeof w.acknowledged_at === "string" ? w.acknowledged_at : null,
      } as AdminUserWarning;
    }),
    security_events: events.map((row) => {
      const e = row as Record<string, unknown>;
      return {
        id: asString(e.id),
        event_type: asString(e.event_type),
        details:
          e.details && typeof e.details === "object"
            ? (e.details as Record<string, unknown>)
            : null,
        created_at: asString(e.created_at),
      } as AdminUserSecurityEvent;
    }),
  };
}

/**
 * Find one user by exact email match. Returns null when no user has
 * that email. Every call is written to the audit log server-side.
 */
export async function searchAdminUserByEmail(
  email: string,
): Promise<AdminUserDetail | null> {
  const env = await callAdminRpc(
    "admin_search_user_by_email",
    { p_email: email.trim() },
    "Couldn't search by email. Please try again.",
  );
  if (env.user === null || env.user === undefined) return null;
  const detail = mapAdminUserDetail(env.user as Record<string, unknown>);
  // Migration 0050 — merge the real Sparks total (null when unreadable).
  const totals = await getSparkTotals([detail.id]);
  detail.spark_points = totals.has(detail.id)
    ? (totals.get(detail.id) as number)
    : null;
  return detail;
}

/**
 * A user's upheld-report history (Phase 4, admin_get_user_reports,
 * 0041). The RPC does not exist yet, so ANY failure — function
 * missing, refused, or unexpected shape — returns null, and the
 * detail page shows report history as unavailable instead of failing.
 * A successful call with no reports returns an empty history (not
 * null), so the page can tell "none" apart from "unavailable".
 * Phase 4's RPC may return either the AdminUserReports object or an
 * envelope wrapping it; both are read.
 */
export async function getAdminUserReports(
  userId: string,
): Promise<AdminUserReports | null> {
  try {
    // (supabase as any): arg-bearing RPCs use the repo's established cast.
    const { data, error } = await (supabase as any).rpc("admin_get_user_reports", {
      p_user_id: userId,
    });
    if (error || !data) return null;
    // Envelope form: { ok: true, user_id, upheld_reports_count, reports }.
    const env = data as Record<string, unknown> | AdminUserReports;
    if (
      env !== null &&
      typeof env === "object" &&
      "ok" in env &&
      (env as Record<string, unknown>).ok !== true
    ) {
      return null;
    }
    const payload =
      env !== null &&
      typeof env === "object" &&
      "ok" in env &&
      (env as Record<string, unknown>).ok === true
        ? (env as unknown as AdminUserReports)
        : (env as AdminUserReports);
    if (!payload || !Array.isArray(payload.reports)) return null;
    return {
      user_id: typeof payload.user_id === "string" ? payload.user_id : userId,
      upheld_reports_count:
        typeof payload.upheld_reports_count === "number"
          ? payload.upheld_reports_count
          : payload.reports.length,
      reports: payload.reports,
    };
  } catch {
    return null;
  }
}

// ─── Actions ────────────────────────────────────────────────────────────────

/**
 * F3 (0058): set or clear the GoTrue ban for a user, via the server
 * route POST /api/admin/set-auth-ban. The route is admin-only at
 * AAL2 and uses the service-role key server-side. The Sparks status
 * (admin_ban_user / admin_unban_user RPC) runs FIRST — this only
 * touches the Auth ban. If the route fails, throw LOUDLY: a ban
 * whose Auth half failed leaves the user able to refresh their
 * token for up to an hour, and the admin must know that.
 *
 * Suspend and session-revoke-only deliberately do NOT call this:
 * there is no Auth-level global sign-out by user id in the installed
 * @supabase/supabase-js 2.45 — auth.admin.signOut takes the target's
 * JWT, which the admin does not have. For those actions the database
 * write-blocks (0058) + the middleware's revoked_at check +
 * user_sessions.revoked_at do the work; a suspended user's reads
 * still live until their access token expires (≤ 1 hour).
 */
async function setAuthBan(userId: string, banned: boolean): Promise<void> {
  const response = await fetch("/api/admin/set-auth-ban", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ user_id: userId, banned }),
  });
  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    error?: string;
  } | null;
  if (!response.ok || !body?.ok) {
    throw new Error(
      body?.error ??
        "The login server could not be reached, so the sign-out may not have happened. Try again.",
    );
  }
}

export async function warnAdminUser(
  userId: string,
  reason: string,
): Promise<{ warning_id: string }> {
  const env = await callAdminRpc(
    "admin_warn_user",
    { p_user_id: userId, p_reason: reason },
    "Couldn't warn this user. Please try again.",
  );
  return { warning_id: asString(env.warning_id) };
}

export async function suspendAdminUser(
  userId: string,
  reason: string,
): Promise<{ account_status: string }> {
  const env = await callAdminRpc(
    "admin_suspend_user",
    { p_user_id: userId, p_reason: reason },
    "Couldn't suspend this user. Please try again.",
  );
  return { account_status: asString(env.account_status) };
}

export async function banAdminUser(
  userId: string,
  reason: string,
): Promise<{ account_status: string; sessions_revoked: number }> {
  const env = await callAdminRpc(
    "admin_ban_user",
    { p_user_id: userId, p_reason: reason },
    "Couldn't ban this user. Please try again.",
  );
  // F3 (0058): the RPC only writes Sparks' own flags — the Auth ban
  // (which blocks sign-in and refresh) is the route's job. If it
  // fails, say so loudly instead of pretending the ban is complete:
  // the user can keep refreshing their token for up to an hour.
  try {
    await setAuthBan(userId, true);
  } catch {
    throw new Error(
      "Banned in Sparks, but the login server could not sign this user out — they may stay signed in for up to an hour. Try the ban again.",
    );
  }
  return {
    account_status: asString(env.account_status),
    sessions_revoked: asNumber(env.sessions_revoked),
  };
}

export async function unbanAdminUser(
  userId: string,
  reason: string,
): Promise<{ account_status: string }> {
  const env = await callAdminRpc(
    "admin_unban_user",
    { p_user_id: userId, p_reason: reason },
    "Couldn't lift the ban. Please try again.",
  );
  // F3 (0058): lift the Auth ban too — otherwise the user is active
  // in Sparks but still cannot sign in. Fail loudly if the route
  // fails, so the admin knows to try again instead of assuming the
  // user is back in.
  try {
    await setAuthBan(userId, false);
  } catch {
    throw new Error(
      "The ban was lifted in Sparks, but the login server still has this user banned — they still cannot sign in. Try again.",
    );
  }
  return { account_status: asString(env.account_status) };
}

export async function revokeAdminUserSessions(
  userId: string,
  reason: string,
): Promise<{ sessions_revoked: number }> {
  const env = await callAdminRpc(
    "admin_revoke_user_sessions",
    { p_user_id: userId, p_reason: reason },
    "Couldn't revoke this user's sessions. Please try again.",
  );
  return { sessions_revoked: asNumber(env.sessions_revoked) };
}

// ─── Blue Verified — company-only grant / revoke / account type ─────────────

/**
 * The 0044 RPCs return plain text codes (the Phase 3 pattern), not
 * jsonb envelopes — a different shape from the Phase 2 RPCs above,
 * so they get their own small mapper instead of callAdminRpc.
 */
function directVerifiedErrorMessage(code: string): string {
  switch (code) {
    case "not_admin":
      return "Only the owner can do that.";
    case "rate_limited":
      return "Too many admin actions — wait a little and try again.";
    case "reauth_required":
      return "Sign in again with your password first, then try again.";
    case "reason_required":
      return "A reason is required — every grant and revoke is recorded with its reason.";
    case "no_such_user":
      return "That user could not be found.";
    case "already_verified":
      return "That user already holds Blue Verified.";
    case "not_verified":
      return "That user does not hold Blue Verified.";
    case "invalid_category":
      return "That account type does not exist — choose personal or business.";
    case "already_personal":
      return "That account is already personal.";
    case "already_business":
      return "That account is already a business.";
    default:
      return "Something went wrong. Please try again.";
  }
}

function throwDirectVerifiedCode(code: string | null | undefined): never {
  const mapped = directVerifiedErrorMessage((code ?? "").trim());
  throw new Error(mapped === "Something went wrong. Please try again." && code ? code : mapped);
}

/**
 * Grant Blue Verified directly — the company-only path for personal
 * accounts (0044). No request needed. The detail page re-authenticates
 * with the password first (sensitive action), so this only calls the
 * RPC and maps its text code.
 */
export async function grantVerifiedDirect(
  userId: string,
  reason: string,
): Promise<void> {
  const { data, error } = await (supabase as any).rpc("admin_grant_verified_direct", {
    p_user_id: userId,
    p_reason: reason.trim(),
  });
  if (error) throwDirectVerifiedCode(error.message);
  if (data === "reauth_required") {
    throw new Error("Your sign-in is older than 10 minutes. Sign in again and try once more.");
  }
  if (data !== "granted") {
    throwDirectVerifiedCode(typeof data === "string" ? data : null);
  }
}

/** Revoke Blue Verified directly (0044). Same pattern as the grant. */
export async function revokeVerifiedDirect(
  userId: string,
  reason: string,
): Promise<void> {
  const { data, error } = await (supabase as any).rpc("admin_revoke_verified_direct", {
    p_user_id: userId,
    p_reason: reason.trim(),
  });
  if (error) throwDirectVerifiedCode(error.message);
  if (data === "reauth_required") {
    throw new Error("Your sign-in is older than 10 minutes. Sign in again and try once more.");
  }
  if (data !== "revoked") {
    throwDirectVerifiedCode(typeof data === "string" ? data : null);
  }
}

/**
 * Mark an account personal or business (0044). Only the owner can
 * change the category — the guard trigger refuses client-role
 * writes, so this RPC is the only path. A business that signed up
 * as personal is marked here after the owner checks it.
 */
export async function setAccountCategory(
  userId: string,
  category: "personal" | "business",
): Promise<void> {
  const { data, error } = await (supabase as any).rpc("admin_set_account_category", {
    p_user_id: userId,
    p_category: category,
  });
  if (error) throwDirectVerifiedCode(error.message);
  if (data === "reauth_required") {
    throw new Error("Your sign-in is older than 10 minutes. Sign in again and try once more.");
  }
  if (data !== "changed") {
    throwDirectVerifiedCode(typeof data === "string" ? data : null);
  }
}

/**
 * Password re-auth before a sensitive admin action — the T8 pattern
 * from services/account-service.ts: sign in again with the admin's
 * own email (read from their session, never from input) + the
 * current password they type. A fresh sign-in is what makes the
 * server-side 10-minute check pass. A wrong password throws a
 * generic error that does not leak whether the email exists.
 *
 * Side effect, stated plainly: signing in with password only drops
 * the session from AAL2 to AAL1 (GoTrue mints the new session at
 * password level). The action itself still completes, and the next
 * page navigation sends the admin to the MFA challenge to elevate
 * again — one extra code entry, by design of the MFA gate.
 */
export async function reauthenticateAdmin(currentPassword: string): Promise<void> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !user.email) throw new Error("Not authenticated");

  const providers = (user.app_metadata?.providers as string[] | undefined) ?? [];
  if (providers.length > 0 && !providers.includes("email")) {
    throw new Error(
      "Your account signs in with Google and has no password yet. Use “Forgot password” on the login screen to set one first, then try again.",
    );
  }

  if (!currentPassword) throw new Error("Enter your current password.");
  const { error } = await supabase.auth.signInWithPassword({
    email: user.email,
    password: currentPassword,
  });
  if (error) throw new Error("Current password is incorrect.");
}

// ─── CSV export helpers ─────────────────────────────────────────────────────

/**
 * CSV formula neutralizer: a cell starting with =, +, - or @ (after
 * leading spaces) can run as a formula when the file is opened in a
 * spreadsheet. Prefix it with a single quote so it stays plain text.
 */
export function neutralizeCsvCell(value: string): string {
  if (/^\s*[=+@-]/.test(value)) return `'${value}`;
  return value;
}

function csvRow(cells: (string | number)[]): string {
  return cells
    .map((cell) => {
      const text = neutralizeCsvCell(String(cell));
      // Quote when the cell holds a comma, a quote, or a newline.
      if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
      return text;
    })
    .join(",");
}

/** Build the Overview CSV from the same server numbers the screen shows. */
export function buildAdminOverviewCsv(
  counts: AdminHomeCounts,
  days: AdminSignupDay[],
): string {
  const lines: string[] = [];
  lines.push(csvRow(["Metric", "Value"]));
  lines.push(csvRow(["Total users", counts.total_users]));
  lines.push(csvRow(["New users today (Africa/Lagos)", counts.new_today]));
  lines.push(csvRow(["New users last 7 days (Africa/Lagos)", counts.new_week]));
  lines.push(csvRow(["New users last 30 days (Africa/Lagos)", counts.new_month]));
  lines.push(csvRow(["Messages total", counts.messages_total]));
  lines.push(csvRow(["Messages today (Africa/Lagos)", counts.messages_today]));
  lines.push(csvRow(["Calls total", counts.calls_total]));
  lines.push(csvRow(["Calls today (Africa/Lagos)", counts.calls_today]));
  lines.push(
    csvRow([
      "Call answered rate",
      counts.calls_answered_rate === null
        ? "Unavailable"
        : `${Math.round(counts.calls_answered_rate * 100)}%`,
    ]),
  );
  lines.push(csvRow(["Daily active users", counts.dau]));
  lines.push(csvRow(["Weekly active users", counts.wau]));
  lines.push(csvRow(["Monthly active users", counts.mau]));
  lines.push(csvRow(["Suspended accounts", counts.suspended_count]));
  lines.push(csvRow(["Banned accounts", counts.banned_count]));
  lines.push(csvRow(["Storage bytes (chat-media + avatars)", counts.storage_bytes]));
  lines.push(csvRow(["Online now", "Unavailable"]));
  lines.push(csvRow(["Spark points", "Unavailable"]));
  lines.push("");
  lines.push(csvRow(["Day (Africa/Lagos)", "Signups", "Active users"]));
  for (const d of days) {
    lines.push(csvRow([d.day, d.signups, d.active_users]));
  }
  return lines.join("\n");
}

/** Trigger a browser download of a text file (CSV export). */
export function downloadTextFile(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
