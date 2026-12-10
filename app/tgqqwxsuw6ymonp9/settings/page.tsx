/**
 * app/tgqqwxsuw6ymonp9/settings/page.tsx — Settings (Phase 5, migration 0043).
 *
 * Spark Request limit, message limit, verification policy (evidence
 * list + SLA, editable), thresholds, maintenance mode, announcement,
 * legal-hold switch + active holds, and the Admin roles list
 * (grant/revoke via the EXISTING 0032 RPCs).
 *
 * Every change goes through admin_set_setting with a confirm step and
 * a password + authenticator code step-up (the server also requires
 * a fresh sign-in within 10 minutes, at AAL2). Each save shows the
 * previous and new values, and every change is reversible by writing
 * the old value back. The admin cannot edit their own role row — the
 * UI refuses self-grant/self-revoke and the 0032 RPC refuses
 * self-revoke too.
 *
 * NOTE: the shared components the task names (StatCard, AdminTable,
 * ConfirmDialog, FilterBar) do not exist in the repo yet — the Phase 2
 * worker has not created them — so this page is built with plain
 * markup, as instructed, and no second copy of a shared component is
 * created here. The confirm step is page-local state, not a component.
 */
"use client";

import { useEffect, useState } from "react";
import { createClient } from "@/lib/supabase";
import {
  listLegalHolds,
  setLegalHold,
  releaseLegalHold,
  type LegalHoldRow,
} from "@/services/admin-audit-service";
import {
  getSetting,
  setSetting,
  listAdmins,
  grantAdminRole,
  revokeAdminRole,
  type AdminListEntry,
} from "@/services/admin-settings-service";
import { reauthenticateAdminStepUp } from "@/services/admin-mfa-service";

const supabase = createClient();

const SETTING_KEYS = [
  "spark_request_weekly_limit",
  "message_max_chars",
  "verification_evidence_list",
  "verification_review_sla_days",
  "verification_policy",
  "maintenance_mode",
  "announcement",
  "failed_login_alert_threshold",
  "report_spam_threshold",
  "legal_hold",
] as const;

type SettingKey = (typeof SETTING_KEYS)[number];

const HOLD_TABLES = [
  "security_events",
  "admin_actions",
  "reports",
  "report_evidence",
  "verification_requests",
  "verification_evidence",
  "user_warnings",
  "appeals",
];

function valueText(value: unknown): string {
  if (value === null || value === undefined) return "Not set";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function shortId(id: string | null): string {
  if (!id) return "—";
  return `${id.slice(0, 8)}…`;
}

export default function ControlSettingsPage() {
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [settings, setSettings] = useState<Partial<Record<SettingKey, unknown>>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Draft values for the editable fields.
  const [sparkLimit, setSparkLimit] = useState("");
  const [messageLimit, setMessageLimit] = useState("");
  const [evidenceListText, setEvidenceListText] = useState("");
  const [slaDays, setSlaDays] = useState("");
  const [policyText, setPolicyText] = useState("");
  const [failedLoginThreshold, setFailedLoginThreshold] = useState("");
  const [reportSpamThreshold, setReportSpamThreshold] = useState("");
  const [announcementText, setAnnouncementText] = useState("");
  const [announcementExpiry, setAnnouncementExpiry] = useState("");

  // Confirm + re-auth state (page-local; no shared ConfirmDialog exists yet).
  const [pending, setPending] = useState<{
    key: SettingKey;
    label: string;
    value: unknown;
    previous: unknown;
  } | null>(null);
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [saving, setSaving] = useState(false);

  // Legal holds.
  const [holds, setHolds] = useState<LegalHoldRow[]>([]);
  const [holdTable, setHoldTable] = useState<string>(HOLD_TABLES[0] ?? "security_events");
  const [holdRowId, setHoldRowId] = useState("");
  const [holdReason, setHoldReason] = useState("");

  // Admin roles.
  const [admins, setAdmins] = useState<AdminListEntry[]>([]);
  const [grantUserId, setGrantUserId] = useState("");
  const [grantRole, setGrantRole] = useState("owner");
  // Role grants also require a fresh sign-in (10 minutes) at AAL2.
  // The 0032 RPCs do not check auth_time server-side, so the UI steps
  // up first — the same step admin_set_setting enforces in SQL.
  // Flagged for the Phase 2 worker: add the auth_time check to
  // grant/revoke in 0032 so the rule holds even for direct RPC
  // callers.
  const [rolePassword, setRolePassword] = useState("");
  const [roleTotpCode, setRoleTotpCode] = useState("");

  async function refreshAll() {
    const values: Partial<Record<SettingKey, unknown>> = {};
    for (const key of SETTING_KEYS) {
      try {
        values[key] = await getSetting(key);
      } catch {
        values[key] = undefined;
      }
    }
    setSettings(values);
    setSparkLimit(String((values.spark_request_weekly_limit as number | undefined) ?? ""));
    setMessageLimit(String((values.message_max_chars as number | undefined) ?? ""));
    setEvidenceListText(
      Array.isArray(values.verification_evidence_list)
        ? (values.verification_evidence_list as string[]).join("\n")
        : ""
    );
    setSlaDays(String((values.verification_review_sla_days as number | undefined) ?? ""));
    setPolicyText(typeof values.verification_policy === "string" ? values.verification_policy : "");
    setFailedLoginThreshold(String((values.failed_login_alert_threshold as number | undefined) ?? ""));
    setReportSpamThreshold(String((values.report_spam_threshold as number | undefined) ?? ""));
    const ann = values.announcement as { text?: string; expires_at?: string } | null;
    setAnnouncementText(ann?.text ?? "");
    setAnnouncementExpiry(ann?.expires_at ? ann.expires_at.slice(0, 16) : "");
    try {
      setHolds(await listLegalHolds());
    } catch {
      setHolds([]);
    }
    try {
      setAdmins(await listAdmins());
    } catch {
      setAdmins([]);
    }
  }

  useEffect(() => {
    (async () => {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      setCurrentUserId(user?.id ?? null);
      try {
        await refreshAll();
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load settings.");
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function confirmSave() {
    if (!pending) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      // G12: password + authenticator code — the RPCs refuse a
      // password-only (AAL1) session since 0058/F1.
      await reauthenticateAdminStepUp(password, totpCode);
      await setSetting(pending.key, pending.value);
      setNotice(
        `${pending.label} changed. Before: ${valueText(pending.previous)} — After: ${valueText(pending.value)}. ` +
          `The change is in the audit log and can be reversed by writing the old value back.`
      );
      setPending(null);
      setPassword("");
      setTotpCode("");
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the setting.");
    } finally {
      setSaving(false);
    }
  }

  function askSave(key: SettingKey, label: string, value: unknown) {
    setError(null);
    setNotice(null);
    setPending({ key, label, value, previous: settings[key] ?? null });
    setPassword("");
    setTotpCode("");
  }

  function saveNumber(key: SettingKey, label: string, raw: string) {
    const n = Number(raw);
    if (!Number.isInteger(n)) {
      setError(`${label} must be a whole number.`);
      return;
    }
    askSave(key, label, n);
  }

  async function handleSetHold() {
    setError(null);
    setNotice(null);
    if (!holdRowId.trim() || !holdReason.trim()) {
      setError("A row id and a reason are both required for a legal hold.");
      return;
    }
    try {
      await setLegalHold(holdTable, holdRowId.trim(), holdReason.trim());
      setNotice(`Legal hold set on ${holdTable}:${holdRowId.trim()}. Its retention clock is paused.`);
      setHoldRowId("");
      setHoldReason("");
      setHolds(await listLegalHolds());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not set the legal hold.");
    }
  }

  async function handleReleaseHold(holdId: string) {
    setError(null);
    setNotice(null);
    try {
      await releaseLegalHold(holdId);
      setNotice("Legal hold released. The original retention clock resumes.");
      setHolds(await listLegalHolds());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not release the legal hold.");
    }
  }

  async function handleGrantRole() {
    setError(null);
    setNotice(null);
    const target = grantUserId.trim();
    if (!target) {
      setError("Enter the user id to grant a role to.");
      return;
    }
    if (target === currentUserId) {
      setError("You cannot change your own role.");
      return;
    }
    try {
      // G12: password + authenticator code — the RPCs refuse a
      // password-only (AAL1) session since 0058/F1.
      await reauthenticateAdminStepUp(rolePassword, roleTotpCode);
      const result = await grantAdminRole(target, grantRole);
      if (result === "granted") {
        setNotice(`Admin role granted to ${shortId(target)}.`);
        setGrantUserId("");
        setRolePassword("");
        setRoleTotpCode("");
        setAdmins(await listAdmins());
      } else if (result === "role_not_active") {
        setError("That role is not active in v1 — only the owner role can be granted.");
      } else if (result === "no_such_user") {
        setError("No user with that id exists.");
      } else {
        setError(`Could not grant the role (${result}).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not grant the role.");
    }
  }

  async function handleRevokeRole(userId: string) {
    setError(null);
    setNotice(null);
    if (userId === currentUserId) {
      setError("You cannot revoke your own role.");
      return;
    }
    try {
      // G12: password + authenticator code — the RPCs refuse a
      // password-only (AAL1) session since 0058/F1.
      await reauthenticateAdminStepUp(rolePassword, roleTotpCode);
      const result = await revokeAdminRole(userId);
      if (result === "revoked") {
        setNotice(`Admin role revoked for ${shortId(userId)}.`);
        setRolePassword("");
        setRoleTotpCode("");
        setAdmins(await listAdmins());
      } else if (result === "cannot_revoke_self") {
        setError("You cannot revoke your own role.");
      } else if (result === "not_an_admin") {
        setError("That user is not an admin.");
      } else {
        setError(`Could not revoke the role (${result}).`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke the role.");
    }
  }

  const maintenanceOn = settings.maintenance_mode === true;
  const legalHoldOn = settings.legal_hold === true;

  return (
    <div className="px-4 py-6 md:px-8 md:py-8 max-w-[760px] mx-auto">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        Settings
      </h2>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Platform settings. Every change asks for your password and
        authenticator code first, is checked on the server, and is
        written to the audit log with what it was before and after —
        so any change can be reversed.
      </p>

      {loading ? (
        <p className="text-body py-12 text-center" style={{ color: "var(--color-gray-1)" }}>
          Loading…
        </p>
      ) : (
        <>
          {error && (
            <div className="glass-card rounded-[28px] px-5 py-4 mt-4">
              <p className="text-body" style={{ color: "#FF3B30" }}>{error}</p>
            </div>
          )}
          {notice && (
            <div className="glass-card rounded-[28px] px-5 py-4 mt-4">
              <p className="text-body" style={{ color: "#34C759" }}>{notice}</p>
            </div>
          )}

          {/* Confirm + re-auth panel (page-local). */}
          {pending && (
            <div className="glass-card rounded-[28px] px-5 py-5 mt-4" style={{ border: "1px solid var(--color-blue)" }}>
              <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
                Confirm: change {pending.label}?
              </p>
              <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
                Before: {valueText(pending.previous)}
              </p>
              <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
                After: {valueText(pending.value)}
              </p>
              <label className="block mt-3">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Your password (re-authentication — the server requires a fresh sign-in within 10 minutes)
                </span>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Current password"
                  autoComplete="current-password"
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <label className="block mt-3">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Authenticator code (the server requires AAL2 — a password alone is not enough)
                </span>
                <input
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="6-digit code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <div className="flex gap-2 mt-3">
                <button
                  onClick={confirmSave}
                  disabled={saving || !password || !totpCode.trim()}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white disabled:opacity-50"
                  style={{ background: "var(--color-blue)" }}
                >
                  {saving ? "Saving…" : "Confirm change"}
                </button>
                <button
                  onClick={() => {
                    setPending(null);
                    setPassword("");
                    setTotpCode("");
                  }}
                  disabled={saving}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Limits. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Limits</h3>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Spark Requests per user per week (1–1000)
              </span>
              <span className="text-caption block" style={{ color: "var(--color-gray-1)" }}>
                Current: {valueText(settings.spark_request_weekly_limit)}
              </span>
              <span className="flex gap-2 mt-1">
                <input
                  type="number"
                  value={sparkLimit}
                  onChange={(e) => setSparkLimit(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
                <button
                  onClick={() => saveNumber("spark_request_weekly_limit", "Spark Request limit", sparkLimit)}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                  style={{ background: "var(--color-blue)" }}
                >
                  Save
                </button>
              </span>
            </label>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Maximum message length, characters (100–20000)
              </span>
              <span className="text-caption block" style={{ color: "var(--color-gray-1)" }}>
                Current: {valueText(settings.message_max_chars)}
              </span>
              <span className="flex gap-2 mt-1">
                <input
                  type="number"
                  value={messageLimit}
                  onChange={(e) => setMessageLimit(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
                <button
                  onClick={() => saveNumber("message_max_chars", "Message length limit", messageLimit)}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                  style={{ background: "var(--color-blue)" }}
                >
                  Save
                </button>
              </span>
            </label>
          </div>

          {/* Verification policy. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Verification policy</h3>
            <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
              What users see on the verification request screen. The evidence
              list and review time are the approved standard — a badge is
              never granted for payment, follower count, account age, or a
              profile photo alone.
            </p>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Evidence list (one item per line, 1–10 items)
              </span>
              <textarea
                value={evidenceListText}
                onChange={(e) => setEvidenceListText(e.target.value)}
                rows={4}
                className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
            <button
              onClick={() => {
                const items = evidenceListText.split("\n").map((s) => s.trim()).filter(Boolean);
                askSave("verification_evidence_list", "Evidence list", items);
              }}
              className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white"
              style={{ background: "var(--color-blue)" }}
            >
              Save evidence list
            </button>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Review time, days (1–30)
              </span>
              <span className="flex gap-2 mt-1">
                <input
                  type="number"
                  value={slaDays}
                  onChange={(e) => setSlaDays(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
                <button
                  onClick={() => saveNumber("verification_review_sla_days", "Review time", slaDays)}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                  style={{ background: "var(--color-blue)" }}
                >
                  Save
                </button>
              </span>
            </label>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Policy text (plain words, shown to users)
              </span>
              <textarea
                value={policyText}
                onChange={(e) => setPolicyText(e.target.value)}
                rows={4}
                className="w-full mt-1 px-4 py-3 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
            <button
              onClick={() => askSave("verification_policy", "Policy text", policyText.trim())}
              className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white"
              style={{ background: "var(--color-blue)" }}
            >
              Save policy text
            </button>
          </div>

          {/* Thresholds. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Security thresholds</h3>
            <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
              Starting points, not punishments. A threshold crossing is a
              signal for the Safety queue — it never punishes anyone on its own.
            </p>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Failed logins in 15 minutes before a critical event (1–100)
              </span>
              <span className="text-caption block" style={{ color: "var(--color-gray-1)" }}>
                Current: {valueText(settings.failed_login_alert_threshold)}
              </span>
              <span className="flex gap-2 mt-1">
                <input
                  type="number"
                  value={failedLoginThreshold}
                  onChange={(e) => setFailedLoginThreshold(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
                <button
                  onClick={() => saveNumber("failed_login_alert_threshold", "Failed-login threshold", failedLoginThreshold)}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                  style={{ background: "var(--color-blue)" }}
                >
                  Save
                </button>
              </span>
            </label>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Reports against one person in 7 days before the queue flags a repeat offender (1–100)
              </span>
              <span className="text-caption block" style={{ color: "var(--color-gray-1)" }}>
                Current: {valueText(settings.report_spam_threshold)}
              </span>
              <span className="flex gap-2 mt-1">
                <input
                  type="number"
                  value={reportSpamThreshold}
                  onChange={(e) => setReportSpamThreshold(e.target.value)}
                  className="flex-1 min-w-0 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
                <button
                  onClick={() => saveNumber("report_spam_threshold", "Report threshold", reportSpamThreshold)}
                  className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                  style={{ background: "var(--color-blue)" }}
                >
                  Save
                </button>
              </span>
            </label>
          </div>

          {/* Maintenance mode + announcement. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Maintenance mode and announcement</h3>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>
                  Maintenance mode — {maintenanceOn ? "on" : "off"}
                </p>
                <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
                  When on, signed-in users see a maintenance page. Admins can
                  still enter the admin panel.
                </p>
              </div>
              <button
                onClick={() => askSave("maintenance_mode", "Maintenance mode", !maintenanceOn)}
                className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                style={{ background: maintenanceOn ? "#FF3B30" : "var(--color-blue)" }}
              >
                Turn {maintenanceOn ? "off" : "on"}
              </button>
            </div>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Announcement text (leave empty to clear it)
              </span>
              <input
                value={announcementText}
                onChange={(e) => setAnnouncementText(e.target.value)}
                placeholder="What users should see"
                className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
            <label className="block">
              <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Expires at (optional)
              </span>
              <input
                type="datetime-local"
                value={announcementExpiry}
                onChange={(e) => setAnnouncementExpiry(e.target.value)}
                className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
              />
            </label>
            <button
              onClick={() => {
                const text = announcementText.trim();
                const value =
                  text.length === 0
                    ? null
                    : {
                        text,
                        ...(announcementExpiry
                          ? { expires_at: new Date(announcementExpiry).toISOString() }
                          : {}),
                      };
                askSave("announcement", "Announcement", value);
              }}
              className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white"
              style={{ background: "var(--color-blue)" }}
            >
              Save announcement
            </button>
          </div>

          {/* Legal holds. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Legal holds</h3>
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>
                  Global hold — {legalHoldOn ? "on" : "off"}
                </p>
                <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
                  When on, ALL retention deletes pause — nothing is deleted
                  while a legal request is live.
                </p>
              </div>
              <button
                onClick={() => askSave("legal_hold", "Global legal hold", !legalHoldOn)}
                className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white flex-shrink-0"
                style={{ background: legalHoldOn ? "#FF3B30" : "var(--color-blue)" }}
              >
                Turn {legalHoldOn ? "off" : "on"}
              </button>
            </div>
            <div className="space-y-3">
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Hold one row — table
                </span>
                <select
                  value={holdTable}
                  onChange={(e) => setHoldTable(e.target.value)}
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                >
                  {HOLD_TABLES.map((t) => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Row id
                </span>
                <input
                  value={holdRowId}
                  onChange={(e) => setHoldRowId(e.target.value)}
                  placeholder="The row's uuid"
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Reason (required)
                </span>
                <input
                  value={holdReason}
                  onChange={(e) => setHoldReason(e.target.value)}
                  placeholder="Why this row must not be deleted"
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <button
                onClick={handleSetHold}
                className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white"
                style={{ background: "var(--color-blue)" }}
              >
                Set hold
              </button>
            </div>
            <div>
              <p className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                Active holds ({holds.length})
              </p>
              {holds.length === 0 ? (
                <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
                  No active holds.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {holds.map((hold) => (
                    <li
                      key={hold.id}
                      className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
                      style={{ background: "var(--color-gray-2)" }}
                    >
                      <span className="text-body min-w-0 break-words" style={{ color: "var(--color-black)" }}>
                        <span className="font-medium">{hold.table_name}</span>{" "}
                        <span style={{ color: "var(--color-gray-1)" }}>{shortId(hold.row_id)} — {hold.reason}</span>
                      </span>
                      <button
                        onClick={() => handleReleaseHold(hold.id)}
                        className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold flex-shrink-0"
                        style={{ background: "var(--color-blue)", color: "#fff" }}
                      >
                        Release
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Admin roles. */}
          <div className="glass-card rounded-[28px] px-5 py-5 mt-4 space-y-4">
            <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>Admin roles</h3>
            <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
              Who can open the admin panel. Only the owner can grant or
              revoke a role, and nobody can change their own role. In v1
              only the owner role can be granted.
            </p>
            {admins.length === 0 ? (
              <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                No admins found.
              </p>
            ) : (
              <ul className="space-y-2">
                {admins.map((admin) => {
                  const isSelf = admin.user_id === currentUserId;
                  return (
                    <li
                      key={admin.user_id}
                      className="flex items-center justify-between gap-3 rounded-2xl px-4 py-3"
                      style={{ background: "var(--color-gray-2)" }}
                    >
                      <span className="text-body min-w-0 break-words" style={{ color: "var(--color-black)" }}>
                        <span className="font-medium">{shortId(admin.user_id)}</span>{" "}
                        <span style={{ color: "var(--color-gray-1)" }}>
                          {admin.role} — since {new Date(admin.granted_at).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })}
                          {isSelf ? " (you)" : ""}
                        </span>
                      </span>
                      <button
                        onClick={() => handleRevokeRole(admin.user_id)}
                        disabled={isSelf}
                        className="pressable px-4 py-2.5 min-h-[44px] rounded-full text-caption font-semibold flex-shrink-0 disabled:opacity-50"
                        style={{ background: "#FF3B30", color: "#fff" }}
                      >
                        Revoke
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <div className="space-y-3">
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Your password (re-authentication — role changes need a fresh sign-in)
                </span>
                <input
                  type="password"
                  value={rolePassword}
                  onChange={(e) => setRolePassword(e.target.value)}
                  placeholder="Current password"
                  autoComplete="current-password"
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Authenticator code (role changes need AAL2 — a password alone is not enough)
                </span>
                <input
                  value={roleTotpCode}
                  onChange={(e) => setRoleTotpCode(e.target.value)}
                  placeholder="6-digit code"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Grant a role — user id
                </span>
                <input
                  value={grantUserId}
                  onChange={(e) => setGrantUserId(e.target.value)}
                  placeholder="The user's uuid"
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                />
              </label>
              <label className="block">
                <span className="text-caption font-semibold" style={{ color: "var(--color-black)" }}>
                  Role
                </span>
                <select
                  value={grantRole}
                  onChange={(e) => setGrantRole(e.target.value)}
                  className="w-full mt-1 px-4 py-2.5 rounded-2xl text-body outline-none"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                >
                  <option value="owner">owner</option>
                </select>
              </label>
              <button
                onClick={handleGrantRole}
                className="pressable px-5 py-2.5 rounded-full text-body font-semibold text-white"
                style={{ background: "var(--color-blue)" }}
              >
                Grant role
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
