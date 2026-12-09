"use client";

/**
 * app/(auth)/login/page.tsx
 * v1.12.0 — same fields, same logic, same error handling as v1.11.0,
 * reordered to Instagram's layout so login feels like the same family
 * as the new step-by-step signup: inputs → Log In button → a small
 * centred "Forgot password?" link → OR divider → a quiet Remember me
 * row → the "Don't have an account? Create Account" footer card.
 * Nothing about signing in changed — only the order and the spacing.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AuthShell } from "@/components/auth/AuthShell";
import { Input } from "@/components/ui/Input";
import { Button } from "@/components/ui/Button";
import { useAuth } from "@/hooks/useAuth";
import {
  cancelAccountDeletion,
  type ClosedAccountSignIn,
} from "@/services/account-service";

type ClosedAccount = Extract<ClosedAccountSignIn, { status: "closed" }>;

/** Plain date for "permanently deleted on …" — e.g. "5 March 2027". */
function formatDeleteDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

export default function LoginPage() {
  const router = useRouter();
  const { signIn, logout } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A closed account that just signed in (90-day grace period, T13).
  // The sign-in stops here — nothing is restored until the user
  // explicitly picks "Come back". Set from the sign-in result.
  const [closedAccount, setClosedAccount] = useState<ClosedAccount | null>(null);
  const [restoring, setRestoring] = useState(false);
  // Shown on the normal form after "Keep it deleted": the account
  // stays closed, and the date it will be erased for good.
  const [keptDeletedOn, setKeptDeletedOn] = useState<string | null>(null);

  const verified =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("verified") === "1";

  // Banned account (Phase 2, migration 0039): the middleware signs a
  // banned session out and sends it here with ?banned=1, so the ban
  // message is shown plainly instead of a bare login screen.
  const banned =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("banned") === "1";

  // A link the user clicked (email verification or password reset)
  // that did not work — the callback sends them here with
  // ?error=auth_failed or ?error=invalid_callback. Until now nothing
  // read that param, so the person landed on a bare login screen
  // with no idea what went wrong. Show it plainly, with the next step.
  const callbackError =
    typeof window !== "undefined" &&
    (new URLSearchParams(window.location.search).get("error") === "auth_failed" ||
      new URLSearchParams(window.location.search).get("error") === "invalid_callback");

  const handleSignIn = async () => {
    const trimmed = identifier.trim();
    if (!trimmed) { setError("Enter your email or username."); return; }
    if (!password) { setError("Enter your password."); return; }
    setError(null);
    setKeptDeletedOn(null);
    setLoading(true);
    try {
      const result = await signIn(trimmed, password);
      // Closed account inside the 90 days: stop here and ASK first.
      // Nothing is restored by signing in alone (owner decision
      // 2026-12-06 — the old silent restore is gone).
      if (result.closedAccount) {
        setClosedAccount(result.closedAccount);
        return;
      }
      router.push("/chats");
    } catch (err) {
      let message = "Invalid email/username or password.";
      if (err && typeof err === "object" && "message" in err) {
        const m = (err as { message: unknown }).message;
        if (typeof m === "string" && m) message = m;
      }
      setError(message);
    } finally {
      setLoading(false);
    }
  };

  // "Come back" — the ONLY place a restore is triggered. The server
  // enforces the once-a-year rule (0028), so a refusal here is the
  // real answer, not a stale screen: if the restore is already used
  // this year, the screen switches to the used-up message instead.
  const handleComeBack = async () => {
    if (!closedAccount) return;
    setError(null);
    setRestoring(true);
    try {
      const result = await cancelAccountDeletion();
      if (result === "restored") {
        router.push("/chats");
        return;
      }
      if (result === "restore_used_this_year") {
        setClosedAccount({ ...closedAccount, restoreAvailable: false });
        return;
      }
      if (result === "nothing_to_cancel") {
        // Already active (restored elsewhere) — just go in.
        router.push("/chats");
        return;
      }
      // "expired": the 90 days ran out while deciding. End the
      // session and say so plainly.
      await logout();
      setClosedAccount(null);
      setError("Your account was closed and is being permanently deleted.");
    } catch {
      setError("Couldn't restore your account. Please try again.");
    } finally {
      setRestoring(false);
    }
  };

  // "Keep it deleted" — sign out and leave the deletion request
  // exactly as it is, so the account stays closed for the cron job
  // to erase after its 90 days. Nothing is cancelled here.
  const handleKeepDeleted = async () => {
    if (!closedAccount) return;
    setRestoring(true);
    try {
      await logout();
    } finally {
      setKeptDeletedOn(closedAccount.deleteOn);
      setClosedAccount(null);
      setRestoring(false);
    }
  };

  // ── Closed account: ask before restoring ─────────────────────────
  // Signing in alone restores nothing. The user picks: come back
  // (restore, once a year) or keep it deleted (sign out, deletion
  // stays in place). If the one restore for the year is already
  // used, there is no "Come back" — only the plain fact and the
  // choice to keep it deleted.
  if (closedAccount) {
    const deleteOn = formatDeleteDate(closedAccount.deleteOn);
    return (
      <AuthShell
        title="Your account is closed"
        subtitle={`It will be permanently deleted on ${deleteOn}.`}
        footer={
          <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
            Don&apos;t have an account?{" "}
            <Link href="/signup" className="pressable font-semibold min-h-11 inline-flex items-center" style={{ color: "var(--color-blue)" }}>
              Create Account
            </Link>
          </p>
        }
      >
        {closedAccount.restoreAvailable ? (
          <p className="text-body leading-relaxed mb-5" style={{ color: "var(--color-gray-1)" }}>
            Do you want to come back, or keep it deleted? Coming back
            restores your account, and uses your one restore for this year.
          </p>
        ) : (
          <p className="text-body leading-relaxed mb-5" style={{ color: "var(--color-gray-1)" }}>
            You already used your one restore this year, so this account
            cannot be brought back. It will be permanently deleted on{" "}
            {deleteOn}.
          </p>
        )}

        {error && (
          <div className="rounded-xl px-4 py-3 mb-4 text-body" style={{ background: "rgba(255,59,48,0.08)", color: "var(--color-black)" }}>
            <p className="font-medium">{error}</p>
          </div>
        )}

        {closedAccount.restoreAvailable && (
          <Button fullWidth shape="rounded" loading={restoring} onClick={handleComeBack} className="mt-1">Come back</Button>
        )}
        <Button
          fullWidth
          shape="rounded"
          variant="secondary"
          loading={restoring}
          onClick={handleKeepDeleted}
          className={closedAccount.restoreAvailable ? "mt-3" : "mt-1"}
        >
          Keep it deleted
        </Button>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Welcome back"
      subtitle="Log in to continue"
      footer={
        <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
          Don&apos;t have an account?{" "}
          <Link href="/signup" className="pressable font-semibold" style={{ color: "var(--color-blue)" }}>
            Create Account
          </Link>
        </p>
      }
    >
      {verified && (
        <div className="rounded-xl px-4 py-3 mb-5 text-body font-medium" style={{ color: "var(--color-black)", background: "rgba(52,199,89,0.12)" }}>
          ✓ Email verified — you can now log in.
        </div>
      )}

      {banned && (
        <div className="rounded-xl px-4 py-3 mb-5 text-body font-medium" style={{ background: "rgba(255,59,48,0.08)", color: "var(--color-black)" }}>
          This account has been banned.{" "}
          <Link href="/support" className="font-semibold underline" style={{ color: "var(--color-blue)" }}>
            Contact support to appeal
          </Link>
          .
        </div>
      )}

      {callbackError && (
        <div className="rounded-xl px-4 py-3 mb-5 text-body" style={{ background: "rgba(255,59,48,0.08)", color: "var(--color-black)" }}>
          <p className="font-medium">That link didn&apos;t work or has expired.</p>
          <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
            Please request a new one —{" "}
            <Link href="/forgot-password" className="font-semibold" style={{ color: "var(--color-blue)" }}>
              reset your password
            </Link>{" "}
            or sign up again to get a fresh verification email.
          </p>
        </div>
      )}

      {keptDeletedOn && (
        <div className="rounded-xl px-4 py-3 mb-5 text-body leading-relaxed" style={{ color: "var(--color-gray-1)", background: "var(--color-gray-2)" }}>
          Your account stays closed. It will be permanently deleted on {formatDeleteDate(keptDeletedOn)}.
        </div>
      )}

      <div className="space-y-3">
        <Input
          variant="auth"
          placeholder="Email or username"
          aria-label="Email or username"
          autoComplete="username"
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSignIn()}
          autoCapitalize="none"
          autoCorrect="off"
        />
        <div className="relative">
          <Input
            variant="auth"
            type={showPassword ? "text" : "password"}
            placeholder="Password"
            aria-label="Password"
            autoComplete="current-password"
            className="pr-16"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSignIn()}
          />
          <button
            type="button"
            onClick={() => setShowPassword((s) => !s)}
            aria-label={showPassword ? "Hide password" : "Show password"}
            className="pressable absolute right-1 top-1/2 -translate-y-1/2 flex min-h-11 items-center px-3 text-caption font-medium"
            style={{ color: "var(--color-blue)" }}
          >
            {showPassword ? "Hide" : "Show"}
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl px-4 py-3 mt-4 text-body" style={{ background: "rgba(255,59,48,0.08)", color: "var(--color-black)" }}>
          <p className="font-medium">{error}</p>
          <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
            Double-check your details, or{" "}
            <Link href="/forgot-password" className="font-semibold" style={{ color: "var(--color-blue)" }}>
              reset your password
            </Link>
            .
          </p>
        </div>
      )}

      <Button fullWidth shape="rounded" loading={loading} onClick={handleSignIn} className="mt-5">Log In</Button>

      {/* Instagram puts "Forgot password?" as a small centred link right
          under the button — it was buried in a row with Remember me before. */}
      <div className="text-center mt-4">
        <Link href="/forgot-password" className="pressable text-caption font-medium min-h-11 inline-flex items-center" style={{ color: "var(--color-blue)" }}>
          Forgot password?
        </Link>
      </div>

      {/* "Remember me" was removed: the checkbox never did anything —
          the sign-in call never received it, so ticking it changed
          nothing. A control that looks alive but does nothing is a
          fake — cut it rather than keep pretending. */}
    </AuthShell>
  );
}
