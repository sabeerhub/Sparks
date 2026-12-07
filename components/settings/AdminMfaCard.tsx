/**
 * components/settings/AdminMfaCard.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — TOTP MFA enrolment and management for the admin
 * (Phase 1, plan §4.2, INV-1). Lives in Settings → Security, reusing
 * the Security Center pattern. Renders NOTHING for non-admins — MFA
 * here is admin access protection, and the recovery-code machinery is
 * admin-only.
 *
 * Flow:
 *   1. No verified factor → "Set up" → Supabase enrols a TOTP factor
 *      and returns a QR code + secret → the owner scans it (or types
 *      the secret) and enters a 6-digit code → verify → the factor is
 *      verified and this session is AAL2.
 *   2. Recovery codes are generated at once (10 codes), shown ONCE,
 *      and only their SHA-256 hashes are stored (storeRecoveryCodes).
 *      The plaintext codes never reach the database. The owner must
 *      keep them offline — there is no way to see them again.
 *   3. With a verified factor → status, the enrolled factor, how many
 *      unused recovery codes remain, "Generate new codes" (replaces
 *      the unused set), "Remove" (unenrols the factor), and a link to
 *      open Sparks Control.
 *   4. An interrupted enrolment leaves an unverified factor behind —
 *      the card shows it as unfinished, with "Remove and start over".
 *
 * Password plus step-up re-authentication is NOT a substitute for MFA
 * and is never offered here — there is no step-up fallback.
 *
 * H4 (2026-12-07): "Generate new codes" and "Remove" are sensitive —
 * with only a stolen password, an attacker at AAL1 could mint fresh
 * recovery codes, spend one, and strip the authenticator. So both
 * actions first ask for a FRESH 6-digit code from the authenticator
 * app. Verifying it elevates this session to AAL2, which is also
 * what the server requires before storing new codes (migration 0037).
 * The code entry IS the confirmation — no extra confirm dialog.
 */
"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck, KeyRound, Copy, Check } from "lucide-react";
import { SectionLabel, SettingsCard } from "@/components/settings/settings-ui";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { isCurrentUserAdmin } from "@/services/admin-service";
import {
  listTotpFactors,
  enrollTotp,
  verifyTotpEnrolment,
  verifyTotpSignIn,
  unenrollTotpFactor,
  generateRecoveryCodes,
  storeRecoveryCodes,
  countUnusedRecoveryCodes,
  type TotpFactor,
  type TotpEnrolment,
} from "@/services/admin-mfa-service";

type CardState =
  | { kind: "loading" }
  | { kind: "not-admin" }
  | { kind: "idle" }
  | { kind: "unfinished"; factor: TotpFactor }
  | { kind: "enrolling"; enrolment: TotpEnrolment }
  | { kind: "codes"; codes: string[] }
  | {
      kind: "on";
      factor: TotpFactor;
      unusedCodes: number;
    }
  | {
      kind: "confirm";
      action: "regenerate" | "remove";
      factor: TotpFactor;
    };

export function AdminMfaCard() {
  const [state, setState] = useState<CardState>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [codesSaved, setCodesSaved] = useState(false);

  const refresh = async () => {
    setState({ kind: "loading" });
    try {
      const admin = await isCurrentUserAdmin();
      if (!admin) {
        setState({ kind: "not-admin" });
        return;
      }
      const factors = await listTotpFactors();
      const verified = factors.find((f) => f.status === "verified");
      if (verified) {
        const unusedCodes = await countUnusedRecoveryCodes().catch(() => 0);
        setState({ kind: "on", factor: verified, unusedCodes });
        return;
      }
      const unfinished = factors.find((f) => f.status === "unverified");
      if (unfinished) {
        setState({ kind: "unfinished", factor: unfinished });
        return;
      }
      setState({ kind: "idle" });
    } catch {
      // A failed check hides the card rather than showing a broken one.
      setState({ kind: "not-admin" });
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (state.kind === "loading" || state.kind === "not-admin") {
    return null;
  }

  const startEnrolment = async () => {
    setError(null);
    setBusy(true);
    try {
      const enrolment = await enrollTotp();
      setState({ kind: "enrolling", enrolment });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not start setup.");
    } finally {
      setBusy(false);
    }
  };

  const verifyEnrolment = async () => {
    if (state.kind !== "enrolling") return;
    if (code.trim().length < 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await verifyTotpEnrolment(state.enrolment.factorId, code);
      setCode("");
      setCodesSaved(false);
      setState({ kind: "codes", codes: generateRecoveryCodes() });
    } catch (e) {
      setError(e instanceof Error ? e.message : "That code did not work.");
    } finally {
      setBusy(false);
    }
  };

  const saveRecoveryCodes = async () => {
    if (state.kind !== "codes") return;
    setError(null);
    setBusy(true);
    try {
      await storeRecoveryCodes(state.codes);
      setCodesSaved(true);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the recovery codes.");
    } finally {
      setBusy(false);
    }
  };

  // H4 (2026-12-07): generating codes and removing the factor both
  // need a FRESH code from the authenticator app first. Verifying it
  // elevates this session to AAL2 — which the server requires before
  // storing new codes (migration 0037) — and proves the person
  // acting holds the authenticator right now, not just the password.
  const askForCode = (action: "regenerate" | "remove") => {
    if (state.kind !== "on") return;
    setError(null);
    setCode("");
    setState({ kind: "confirm", action, factor: state.factor });
  };

  const verifySensitiveAction = async () => {
    if (state.kind !== "confirm") return;
    if (code.trim().length < 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await verifyTotpSignIn(state.factor.id, code);
      setCode("");
      if (state.action === "regenerate") {
        setCodesSaved(false);
        setState({ kind: "codes", codes: generateRecoveryCodes() });
      } else {
        // The fresh code was the confirmation — no extra dialog.
        await unenrollTotpFactor(state.factor.id);
        await refresh();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "That code did not work.");
    } finally {
      setBusy(false);
    }
  };

  const cancelConfirm = async () => {
    setError(null);
    setCode("");
    await refresh();
  };

  const removeFactor = async (factorId: string) => {
    if (!confirm("Remove this authenticator? Two-factor authentication turns off until you set up a new one.")) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await unenrollTotpFactor(factorId);
      setCode("");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove the authenticator.");
    } finally {
      setBusy(false);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the text stays visible to copy by hand.
    }
  };

  return (
    <div>
      <SectionLabel>Admin authentication</SectionLabel>
      <SettingsCard>
        <div className="px-4 py-4 space-y-4">
          <div className="flex items-center gap-3">
            <div
              className="glass w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0"
              style={{
                background:
                  state.kind === "on" ? "rgba(52,199,89,0.12)" : "rgba(255,149,0,0.12)",
              }}
            >
              <ShieldCheck
                size={19}
                color={state.kind === "on" ? "var(--color-green)" : "var(--color-orange)"}
                strokeWidth={1.8}
              />
            </div>
            <div className="flex-1">
              <div className="text-body font-medium">Two-factor authentication</div>
              <div className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>
                {state.kind === "on"
                  ? "On — Sparks Control asks for a code from your authenticator app."
                  : "Required to open Sparks Control. Set up an authenticator app once, and keep the recovery codes somewhere safe."}
              </div>
            </div>
            {state.kind === "on" && (
              <Check size={20} color="var(--color-green)" strokeWidth={1.8} className="flex-shrink-0" />
            )}
          </div>

          {error && (
            <p className="text-body" style={{ color: "var(--color-red)" }}>
              {error}
            </p>
          )}

          {state.kind === "idle" && (
            <Button size="md" fullWidth loading={busy} onClick={() => void startEnrolment()}>
              Set up authenticator
            </Button>
          )}

          {state.kind === "unfinished" && (
            <div className="space-y-3">
              <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                A setup was started but never finished. Remove it and start over.
              </p>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                loading={busy}
                onClick={() => void removeFactor(state.factor.id)}
              >
                Remove and start over
              </Button>
            </div>
          )}

          {state.kind === "enrolling" && (
            <div className="space-y-4">
              <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                Scan this code with your authenticator app (Google Authenticator,
                Authy, or any app that reads QR codes), then enter the 6-digit
                code it shows.
              </p>
              {/* The QR SVG is generated by Supabase Auth itself — never by a
                  third-party QR service, which would leak the secret. */}
              <div
                className="flex justify-center rounded-2xl p-3"
                style={{ background: "var(--color-white)" }}
                dangerouslySetInnerHTML={{ __html: state.enrolment.qrCode }}
              />
              <div className="space-y-1">
                <div className="text-caption font-semibold" style={{ color: "var(--color-gray-1)" }}>
                  Or type the secret by hand
                </div>
                <button
                  type="button"
                  onClick={() => void copyText(state.enrolment.secret)}
                  className="pressable flex items-center gap-2 w-full px-3 py-2.5 rounded-xl text-body font-medium break-all text-left"
                  style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
                >
                  <span className="flex-1 break-all">{state.enrolment.secret}</span>
                  {copied ? (
                    <Check size={16} color="var(--color-green)" strokeWidth={1.8} />
                  ) : (
                    <Copy size={16} color="var(--color-gray-1)" strokeWidth={1.8} />
                  )}
                </button>
              </div>
              <Input
                label="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <Button size="md" fullWidth loading={busy} onClick={() => void verifyEnrolment()}>
                Verify and turn on
              </Button>
            </div>
          )}

          {state.kind === "codes" && (
            <div className="space-y-4">
              <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>
                Save these recovery codes now
              </p>
              <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                If you lose your authenticator app, one of these codes gets you
                back in. Each code works once. They are shown only this once —
                write them down or save them somewhere safe, not in a screenshot
                on this phone.
              </p>
              <div
                className="rounded-2xl px-3 py-2.5 space-y-1"
                style={{ background: "var(--color-gray-2)" }}
              >
                {state.codes.map((c) => (
                  <div
                    key={c}
                    className="text-body font-medium text-center"
                    style={{ color: "var(--color-black)", fontFamily: "monospace" }}
                  >
                    {c}
                  </div>
                ))}
              </div>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => void copyText(state.codes.join("\n"))}
              >
                {copied ? "Copied" : "Copy all codes"}
              </Button>
              <Button size="md" fullWidth loading={busy} onClick={() => void saveRecoveryCodes()}>
                I saved them — finish setup
              </Button>
              {codesSaved && (
                <p className="text-body text-center" style={{ color: "var(--color-green)" }}>
                  Recovery codes saved.
                </p>
              )}
            </div>
          )}

          {state.kind === "confirm" && (
            <div className="space-y-4">
              <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                {state.action === "regenerate"
                  ? "Enter a fresh code from your authenticator app to generate new recovery codes."
                  : "Enter a fresh code from your authenticator app to remove this authenticator."}
              </p>
              <Input
                label="6-digit code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="123456"
                inputMode="numeric"
                autoComplete="one-time-code"
              />
              <Button size="md" fullWidth loading={busy} onClick={() => void verifySensitiveAction()}>
                Verify
              </Button>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => void cancelConfirm()}
              >
                Cancel
              </Button>
            </div>
          )}

          {state.kind === "on" && (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <KeyRound size={19} color="var(--color-blue)" strokeWidth={1.8} />
                <div className="flex-1">
                  <div className="text-body font-medium">
                    {state.factor.friendlyName ?? "Authenticator app"}
                  </div>
                  <div className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>
                    {state.unusedCodes === 0
                      ? "No unused recovery codes left — generate a new set."
                      : `${state.unusedCodes} unused recovery code${state.unusedCodes === 1 ? "" : "s"} left.`}
                  </div>
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() => askForCode("regenerate")}
                >
                  Generate new codes
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy}
                  onClick={() => askForCode("remove")}
                >
                  Remove
                </Button>
              </div>
              <Link
                href="/tgqqwxsuw6ymonp9"
                className="pressable flex items-center justify-center gap-2 w-full py-3 rounded-full text-body font-semibold text-white"
                style={{ background: "var(--color-blue)" }}
              >
                Open Sparks Control
              </Link>
            </div>
          )}
        </div>
      </SettingsCard>
    </div>
  );
}
