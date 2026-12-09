"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { Button } from "@/components/ui/Button";
import { useAuth } from "@/hooks/useAuth";

// After a successful resend, wait this long before another one can
// be sent — without it the button could be tapped over and over and
// flood the inbox (and the mail service). The server has its own
// limits too; this is the visible half.
const RESEND_COOLDOWN_SECONDS = 60;

function VerifyEmailContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const email = searchParams.get("email") ?? "";
  const { resendVerificationEmail } = useAuth();

  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState<string | null>(null);

  // Count the resend cooldown down, one second at a time.
  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [cooldown]);

  const handleResend = async () => {
    // No email on the page (opened directly, not from signup):
    // there is nothing to resend to. Say so instead of silently
    // doing nothing — the old code returned here with the button
    // still looking alive, a dead button.
    if (!email) {
      setError("We don't know which email to resend to. Go back to signup and try again.");
      return;
    }
    if (cooldown > 0) return;
    setResending(true);
    setError(null);
    try {
      await resendVerificationEmail(email);
      setResent(true);
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      let message = "Could not resend. Try again in a moment.";
      if (err && typeof err === "object" && "message" in err) {
        const m = (err as { message: unknown }).message;
        if (typeof m === "string" && m) message = m;
      }
      setError(message);
    } finally {
      setResending(false);
    }
  };

  return (
    <>
      <div className="flex flex-col items-center text-center">
        <div className="w-20 h-20 rounded-3xl flex items-center justify-center mb-5" style={{ background: "var(--color-blue-light)" }}>
          <MailIcon />
        </div>
        {email ? (
          <>
            <p className="text-caption leading-relaxed" style={{ color: "var(--color-gray-1)" }}>
              We sent a verification link to
            </p>
            <p className="text-caption font-semibold mt-1 mb-2">{email}</p>
          </>
        ) : (
          <p className="text-caption leading-relaxed" style={{ color: "var(--color-gray-1)" }}>
            We couldn&apos;t tell which email to verify — this page is
            normally opened straight from signup.
          </p>
        )}
        <p className="text-caption leading-relaxed" style={{ color: "var(--color-gray-1)" }}>
          Click the link in the email to verify your account, then come back to log in.
          No email yet? Check spam, then resend.
        </p>
      </div>
      {resent && (
        <div className="rounded-xl px-4 py-3 mt-5 text-caption font-medium w-full" style={{ color: "var(--color-green)", background: "rgba(52,199,89,0.12)" }}>
          ✓ Verification email resent.
        </div>
      )}
      {error && (
        <p className="text-caption mt-4 font-medium text-center" style={{ color: "var(--color-red)" }}>{error}</p>
      )}
      <Button variant="secondary" fullWidth shape="rounded" loading={resending} disabled={cooldown > 0} onClick={handleResend} className="mt-6">
        {cooldown > 0 ? `Resend again in ${cooldown}s` : "Resend verification email"}
      </Button>
      <button onClick={() => router.push("/login")} className="pressable mt-4 min-h-11 w-full text-caption font-medium" style={{ color: "var(--color-blue)" }}>
        Back to Log In
      </button>
    </>
  );
}

export default function VerifyEmailPage() {
  return (
    <AuthShell title="Check your inbox" subtitle="One last step before you can log in">
      <Suspense fallback={
        <div className="flex items-center justify-center py-8">
          <div className="w-6 h-6 border-2 border-t-transparent rounded-full animate-spin" style={{ borderColor: "var(--color-blue)" }} />
        </div>
      }>
        <VerifyEmailContent />
      </Suspense>
    </AuthShell>
  );
}

function MailIcon() {
  return (
    <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--color-blue)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
      <polyline points="22,6 12,13 2,6" />
    </svg>
  );
}
