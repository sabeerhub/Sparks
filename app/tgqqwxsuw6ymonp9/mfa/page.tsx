/**
 * app/tgqqwxsuw6ymonp9/mfa/page.tsx — MFA challenge (Phase 1).
 * ─────────────────────────────────────────────────────────────────────────
 * The admin reaches this page when their session is AAL1 (password only)
 * but they hold a verified TOTP factor: the middleware sends them here
 * instead of into the panel. Entering the 6-digit code from the
 * authenticator app elevates the session to AAL2, and the admin goes on
 * to the panel.
 *
 * Lost the authenticator? "Use a recovery code instead" spends one
 * recovery code (single-use, rate-limited server-side) and removes the
 * admin's TOTP factors, so a new authenticator can be enrolled in
 * Settings → Security. The recovery code itself never elevates the
 * session — that is why removal, not entry, is the recovery path.
 *
 * This page is a child of the admin-panel layout, so the admin-role check
 * still applies — a non-admin never reaches it. The middleware exempts
 * this one path from the AAL redirect, or the admin could never get
 * here to elevate.
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck } from "lucide-react";
import { ScreenContainer } from "@/components/layout/ScreenContainer";
import { StatusBar } from "@/components/layout/StatusBar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  listTotpFactors,
  verifyTotpSignIn,
  useRecoveryCode,
  type TotpFactor,
} from "@/services/admin-mfa-service";

export default function ControlMfaPage() {
  const router = useRouter();
  const [factor, setFactor] = useState<TotpFactor | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [recovered, setRecovered] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const factors = await listTotpFactors();
        const verified = factors.find((f) => f.status === "verified") ?? null;
        if (!verified) {
          // No verified factor: there is nothing to challenge — enrol first.
          router.replace("/settings/security");
          return;
        }
        setFactor(verified);
      } catch {
        setLoadError("Could not load your authenticator. Try again.");
      } finally {
        setLoading(false);
      }
    })();
  }, [router]);

  const submitTotp = async () => {
    if (!factor || code.trim().length < 6) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }
    setError(null);
    setVerifying(true);
    try {
      await verifyTotpSignIn(factor.id, code);
      router.push("/tgqqwxsuw6ymonp9");
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That code did not work.");
    } finally {
      setVerifying(false);
    }
  };

  const submitRecovery = async () => {
    if (code.trim().length < 8) {
      setError("Enter a full recovery code, for example XXXX-XXXX-XXXX-XXXX.");
      return;
    }
    setError(null);
    setVerifying(true);
    try {
      await useRecoveryCode(code);
      setRecovered(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That recovery code did not work.");
    } finally {
      setVerifying(false);
    }
  };

  return (
    <ScreenContainer>
      <div className="app-surface flex flex-col h-full">
        <StatusBar />
        <div className="flex-1 overflow-y-auto px-4 pt-4 pb-8 flex flex-col items-center">
          <div
            className="glass w-[76px] h-[76px] rounded-full flex items-center justify-center mt-8 mb-4"
            style={{ background: "rgba(0,122,255,0.1)" }}
          >
            <ShieldCheck size={36} color="var(--color-blue)" strokeWidth={1.7} />
          </div>
          <h2 className="text-title font-bold text-center">Two-factor check</h2>
          <p
            className="text-body mt-1 text-center max-w-[320px]"
            style={{ color: "var(--color-gray-1)" }}
          >
            {mode === "totp"
              ? "Enter the 6-digit code from your authenticator app to open Sparks Control."
              : "Enter one of your recovery codes. It will remove your old authenticator so you can set up a new one."}
          </p>

          {loading ? (
            <p className="text-body mt-8" style={{ color: "var(--color-gray-1)" }}>
              Loading…
            </p>
          ) : loadError ? (
            <div className="w-full max-w-[340px] mt-8">
              <p className="text-body" style={{ color: "var(--color-red)" }}>
                {loadError}
              </p>
              <Button
                variant="secondary"
                size="md"
                fullWidth
                className="mt-4"
                onClick={() => router.push("/chats")}
              >
                Back to Chats
              </Button>
            </div>
          ) : recovered ? (
            <div className="w-full max-w-[340px] mt-8 space-y-4">
              <p className="text-body" style={{ color: "var(--color-black)" }}>
                Your old authenticator was removed. Set up a new one to turn
                two-factor authentication back on.
              </p>
              <Button
                size="md"
                fullWidth
                onClick={() => router.push("/settings/security")}
              >
                Set up a new authenticator
              </Button>
            </div>
          ) : (
            <div className="w-full max-w-[340px] mt-8 space-y-4">
              <Input
                label={mode === "totp" ? "6-digit code" : "Recovery code"}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (mode === "totp") void submitTotp();
                    else void submitRecovery();
                  }
                }}
                placeholder={mode === "totp" ? "123456" : "XXXX-XXXX-XXXX-XXXX"}
                inputMode={mode === "totp" ? "numeric" : "text"}
                autoComplete="one-time-code"
                error={error ?? undefined}
              />
              <Button
                size="md"
                fullWidth
                loading={verifying}
                onClick={() => {
                  if (mode === "totp") void submitTotp();
                  else void submitRecovery();
                }}
              >
                {mode === "totp" ? "Verify and continue" : "Use recovery code"}
              </Button>
              <button
                type="button"
                className="pressable w-full text-center text-body font-semibold py-3 min-h-[44px]"
                style={{ color: "var(--color-blue)" }}
                onClick={() => {
                  setMode(mode === "totp" ? "recovery" : "totp");
                  setCode("");
                  setError(null);
                }}
              >
                {mode === "totp"
                  ? "Use a recovery code instead"
                  : "Back to authenticator code"}
              </button>
            </div>
          )}
        </div>
      </div>
    </ScreenContainer>
  );
}
