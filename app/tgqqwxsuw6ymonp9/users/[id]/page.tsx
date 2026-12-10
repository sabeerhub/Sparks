/**
 * app/tgqqwxsuw6ymonp9/users/[id]/page.tsx — User detail (Phase 2).
 * ─────────────────────────────────────────────────────────────────────────
 * Public profile + account status + counts + warnings + security events
 * (last 20) + upheld-report history. Actions: Warn, Suspend, Ban,
 * Unban, Revoke sessions — each with a reason, each writing an audit
 * row server-side. The sensitive four (Suspend, Ban, Unban, Revoke)
 * ask for the current password AND the authenticator code first: the
 * page steps up (password re-auth + TOTP verify), then calls the RPC,
 * which also checks server-side that the sign-in is less than 10
 * minutes old and the session is AAL2. Password-only re-auth is not
 * enough since 0058/F1 — it drops the session to AAL1 and the RPC
 * refuses it (G12, migration 0065).
 *
 * Blue Verified (0044, owner decision 2026-12-07): Grant / Revoke
 * Blue Verified directly — the company-only path, no request needed.
 * Personal accounts get the tick only this way. Mark as Business /
 * Mark as Personal changes the account type (business accounts may
 * request verification with CAC/RC documents; personal accounts
 * cannot request). All four are sensitive: password + authenticator
 * code step-up first, reason required, audit row server-side.
 *
 * Report history comes from Phase 4's admin_get_user_reports (0041).
 * Until that RPC exists the section shows "Report history
 * unavailable" instead of failing the page.
 *
 * Never shown here: date of birth, email, tokens, message content.
 */
"use client";

import { useCallback, useEffect, useState } from "react";
import { AdminTable } from "@/components/control/AdminTable";
import { ConfirmDialog } from "@/components/control/ConfirmDialog";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { getInitials } from "@/utils/helpers";
import {
  banAdminUser,
  getAdminUser,
  getAdminUserReports,
  grantVerifiedDirect,
  revokeAdminUserSessions,
  revokeVerifiedDirect,
  setAccountCategory,
  suspendAdminUser,
  unbanAdminUser,
  warnAdminUser,
  type AdminUserDetail,
} from "@/services/admin-users-service";
import { reauthenticateAdminStepUp } from "@/services/admin-mfa-service";
import type { AdminUserReports } from "@/types";

type ActionKey =
  | "warn"
  | "suspend"
  | "ban"
  | "unban"
  | "revoke"
  | "grant_verified"
  | "revoke_verified"
  | "mark_business"
  | "mark_personal";

const ACTIONS: Record<
  ActionKey,
  {
    title: string;
    confirmLabel: string;
    sensitive: boolean;
    describe: string;
    run: (userId: string, reason: string) => Promise<string>;
  }
> = {
  warn: {
    title: "Warn user",
    confirmLabel: "Warn user",
    sensitive: false,
    describe: "send a warning to this user",
    run: async (userId, reason) => {
      const result = await warnAdminUser(userId, reason);
      return `Warning recorded (id ${result.warning_id.slice(0, 8)}). The user was notified.`;
    },
  },
  suspend: {
    title: "Suspend user",
    confirmLabel: "Suspend user",
    sensitive: true,
    describe: "suspend this user (they can still log in and read, but cannot send, call or request)",
    run: async (userId, reason) => {
      await suspendAdminUser(userId, reason);
      return "User suspended.";
    },
  },
  ban: {
    title: "Ban user",
    confirmLabel: "Ban user",
    sensitive: true,
    describe: "ban this user and revoke all of their sessions",
    run: async (userId, reason) => {
      const result = await banAdminUser(userId, reason);
      return `User banned. ${result.sessions_revoked} session(s) revoked. No data was deleted.`;
    },
  },
  unban: {
    title: "Lift ban / suspension",
    confirmLabel: "Lift ban",
    sensitive: true,
    describe: "set this user's account back to active",
    run: async (userId, reason) => {
      await unbanAdminUser(userId, reason);
      return "Account set back to active.";
    },
  },
  revoke: {
    title: "Revoke sessions",
    confirmLabel: "Revoke sessions",
    sensitive: true,
    describe: "revoke all of this user's sessions (their devices will be signed out)",
    run: async (userId, reason) => {
      const result = await revokeAdminUserSessions(userId, reason);
      return `${result.sessions_revoked} session(s) revoked.`;
    },
  },
  grant_verified: {
    title: "Grant Verified",
    confirmLabel: "Grant Verified",
    sensitive: true,
    describe: "grant this user the verified badge directly (only the company can grant it — no request needed). Personal accounts get the blue tick; business accounts get the gold tick",
    run: async (userId, reason) => {
      await grantVerifiedDirect(userId, reason);
      return "Verified granted — blue for personal, gold for business. The tick now shows on their profile.";
    },
  },
  revoke_verified: {
    title: "Revoke Verified",
    confirmLabel: "Revoke Verified",
    sensitive: true,
    describe: "remove the verified badge (blue or gold) from this user",
    run: async (userId, reason) => {
      await revokeVerifiedDirect(userId, reason);
      return "Verified removed.";
    },
  },
  mark_business: {
    title: "Mark as Business",
    confirmLabel: "Mark as Business",
    sensitive: true,
    describe: "mark this account as a business account (it can then request verification with CAC/RC documents)",
    run: async (userId, reason) => {
      await setAccountCategory(userId, "business");
      return "Account marked as Business. It can now request verification.";
    },
  },
  mark_personal: {
    title: "Mark as Personal",
    confirmLabel: "Mark as Personal",
    sensitive: true,
    describe: "mark this account as a personal account (it can no longer request verification)",
    run: async (userId, reason) => {
      await setAccountCategory(userId, "personal");
      return "Account marked as Personal.";
    },
  },
};

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function ControlUserDetailPage({ params }: { params: { id: string } }) {
  const userId = params.id;
  const [user, setUser] = useState<AdminUserDetail | null>(null);
  // null = report history unavailable (Phase 4's RPC does not exist
  // yet); an empty history object means "no upheld reports".
  const [reports, setReports] = useState<AdminUserReports | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [pendingAction, setPendingAction] = useState<ActionKey | null>(null);
  const [acting, setActing] = useState(false);
  const [result, setResult] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [detail, history] = await Promise.all([
        getAdminUser(userId),
        getAdminUserReports(userId),
      ]);
      setUser(detail);
      setReports(history);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load this user. Please try again.");
    } finally {
      setLoading(false);
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  const confirmAction = async () => {
    if (!pendingAction || !user) return;
    const action = ACTIONS[pendingAction];
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      setResult({ kind: "error", text: "Give a reason first — every action is recorded with its reason." });
      setPendingAction(null);
      return;
    }
    setActing(true);
    setResult(null);
    try {
      if (action.sensitive) {
        // Step-up first (G12): password re-auth for the fresh
        // 10-minute check, then an authenticator code to get back to
        // AAL2 — the RPCs refuse a password-only (AAL1) session.
        await reauthenticateAdminStepUp(password, totpCode);
      }
      const message = await action.run(user.id, trimmedReason);
      setResult({ kind: "ok", text: message });
      setPassword("");
      setTotpCode("");
      setPendingAction(null);
      await load();
    } catch (err) {
      setResult({
        kind: "error",
        text: err instanceof Error ? err.message : "Couldn't complete this action. Please try again.",
      });
      setPendingAction(null);
    } finally {
      setActing(false);
    }
  };

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 w-full">
      {loading ? (
        <div className="mt-6" aria-label="Loading user">
          <div className="flex items-center gap-4 animate-pulse" aria-hidden="true">
            <div className="w-16 h-16 rounded-full flex-shrink-0" style={{ background: "var(--color-gray-3)" }} />
            <div className="flex-1 space-y-2">
              <div className="h-5 rounded-full w-1/2" style={{ background: "var(--color-gray-3)" }} />
              <div className="h-3 rounded-full w-1/3" style={{ background: "var(--color-gray-3)" }} />
            </div>
          </div>
          <div className="glass-card rounded-[28px] px-5 py-6 mt-6 h-[140px] animate-pulse" aria-hidden="true" />
          <div className="glass-card rounded-[28px] px-5 py-6 mt-4 h-[140px] animate-pulse" aria-hidden="true" />
        </div>
      ) : error ? (
        <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
          <p className="text-body font-medium" style={{ color: "var(--color-red)" }}>
            {error}
          </p>
          <div className="mt-4">
            <Button variant="secondary" size="md" onClick={load}>
              Try again
            </Button>
          </div>
        </div>
      ) : user ? (
        <>
          <div className="flex items-center gap-4">
            <div
              className="w-16 h-16 rounded-full flex items-center justify-center flex-shrink-0 text-title font-bold"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            >
              {getInitials(user.full_name)}
            </div>
            <div className="min-w-0">
              <h2 className="text-title font-bold break-words" style={{ color: "var(--color-black)" }}>
                {user.full_name}
              </h2>
              <p className="text-body break-words" style={{ color: "var(--color-gray-1)" }}>
                @{user.username}
                {user.is_business_verified
                  ? " · Gold Business Verified"
                  : user.is_verified
                    ? " · Blue Verified"
                    : ""}
                {user.is_premium ? " · Premium" : ""}
                {user.account_category === "business" ? " · Business" : " · Personal"}
              </p>
            </div>
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-6">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Profile
            </h3>
            <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
              {user.bio ?? "No bio."}
            </p>
            <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
              {user.location ? `Location: ${user.location}` : "No location given."} Joined{" "}
              {formatDate(user.created_at)}.
            </p>
            <p className="text-body mt-3" style={{ color: "var(--color-black)" }}>
              Chats: {user.chats_count} · Messages sent: {user.messages_sent} · Calls:{" "}
              {user.calls_count} · Spark points:{" "}
              {user.spark_points === null
                ? "Unavailable"
                : user.spark_points.toLocaleString()}
            </p>
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Account status: {user.account_status}
            </h3>
            <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
              {user.status_reason
                ? `Reason: ${user.status_reason}`
                : "No status reason recorded."}
            </p>
            <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
              {user.status_changed_at
                ? `Last changed ${formatDateTime(user.status_changed_at)}.`
                : "Status never changed."}
            </p>
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Warnings ({user.warnings.length})
            </h3>
            <div className="mt-3">
              <AdminTable
                columns={["Reason", "Warned by", "Date", "Acknowledged"]}
                rows={user.warnings.map((warning) => [
                  warning.reason,
                  warning.warned_by_username ?? "—",
                  formatDate(warning.created_at),
                  warning.acknowledged_at ? formatDate(warning.acknowledged_at) : "Not yet",
                ])}
                emptyText="No warnings for this user."
              />
            </div>
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Upheld reports {reports ? `(${reports.upheld_reports_count})` : ""}
            </h3>
            {reports === null ? (
              <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
                Report history unavailable — the moderation system records it in a
                later phase.
              </p>
            ) : (
              <div className="mt-3">
                <AdminTable
                  columns={["Category", "Status", "Resolution", "Date"]}
                  rows={reports.reports.map((report) => [
                    report.category,
                    report.status,
                    report.resolution ?? "—",
                    formatDate(report.created_at),
                  ])}
                  emptyText="No upheld reports for this user."
                />
              </div>
            )}
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Security events (last 20)
            </h3>
            <div className="mt-3">
              <AdminTable
                columns={["Event", "Date"]}
                rows={user.security_events.map((event) => [
                  event.event_type,
                  formatDateTime(event.created_at),
                ])}
                emptyText="No security events for this user."
              />
            </div>
          </div>

          <div className="glass-card rounded-[28px] px-5 py-6 mt-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
              Actions
            </h3>
            <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
              Every action needs a reason and is written to the audit log. Suspend,
              Ban, Lift ban, Revoke sessions, Grant / Revoke Verified and
              Mark as Business / Personal also need your current password
              AND the code from your authenticator app — a fresh sign-in
              within the last 10 minutes, at AAL2. The password alone is
              not enough: signing in with it drops the session to AAL1
              and the action is refused (G12).
            </p>
            <div className="mt-4 space-y-3">
              <Input
                label="Reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                placeholder="Why is this action needed?"
              />
              <Input
                label="Current password (for Suspend, Ban, Lift ban, Revoke sessions)"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Your current password"
                type="password"
                autoComplete="current-password"
              />
              <Input
                label="Authenticator code (for the same actions)"
                value={totpCode}
                onChange={(event) => setTotpCode(event.target.value)}
                placeholder="6-digit code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
              />
            </div>
            {result ? (
              <p
                className="text-body mt-4 font-medium"
                style={{
                  color: result.kind === "ok" ? "#34C759" : "var(--color-red)",
                }}
              >
                {result.text}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2 mt-4">
              <Button size="md" variant="secondary" onClick={() => setPendingAction("warn")}>
                Warn
              </Button>
              <Button size="md" variant="secondary" onClick={() => setPendingAction("suspend")}>
                Suspend
              </Button>
              <Button size="md" variant="secondary" onClick={() => setPendingAction("ban")}>
                Ban
              </Button>
              <Button size="md" variant="secondary" onClick={() => setPendingAction("unban")}>
                Lift ban
              </Button>
              <Button size="md" variant="secondary" onClick={() => setPendingAction("revoke")}>
                Revoke sessions
              </Button>
              {!user.is_verified && !user.is_business_verified ? (
                <Button size="md" variant="secondary" onClick={() => setPendingAction("grant_verified")}>
                  Grant Verified
                </Button>
              ) : (
                <Button size="md" variant="secondary" onClick={() => setPendingAction("revoke_verified")}>
                  Revoke Verified
                </Button>
              )}
              {user.account_category !== "business" ? (
                <Button size="md" variant="secondary" onClick={() => setPendingAction("mark_business")}>
                  Mark as Business
                </Button>
              ) : (
                <Button size="md" variant="secondary" onClick={() => setPendingAction("mark_personal")}>
                  Mark as Personal
                </Button>
              )}
            </div>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={pendingAction !== null}
        title={pendingAction ? ACTIONS[pendingAction].title : ""}
        message={
          pendingAction && user
            ? `This will ${ACTIONS[pendingAction].describe} — ${user.full_name} (@${user.username}). Reason: ${reason.trim() || "(no reason given yet)"}`
            : ""
        }
        confirmLabel={pendingAction ? ACTIONS[pendingAction].confirmLabel : "Confirm"}
        onConfirm={confirmAction}
        onCancel={() => {
          if (!acting) setPendingAction(null);
        }}
      />
      {acting ? (
        <p className="text-body mt-4" style={{ color: "var(--color-gray-1)" }}>
          Working…
        </p>
      ) : null}
    </div>
  );
}
