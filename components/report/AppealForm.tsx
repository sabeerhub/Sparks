/**
 * components/report/AppealForm.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — the appeal form (Phase 4, plan §6.3). Rendered from
 * the notice a user receives: a suspension, a ban, a verification
 * decline, or a report decision against them. One appeal per decision
 * — the RPC refuses a second appeal on the same decision, and the
 * form shows that refusal plainly. The original action stands while
 * the appeal is open.
 *
 * INTEGRATION POINT: this component is ready, but the notices that
 * render it belong to Phase 2 (suspension/ban notice) and Phase 3
 * (verification decline notice), which have not landed yet. When they
 * do, render <AppealForm kind="report" relatedId={reportId} /> from
 * the report-decision notice and <AppealForm kind="verification"
 * relatedId={requestId} /> from the verification-decline notice.
 * The related id is the report id / verification request id from the
 * notice — the user never types an id.
 */
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { appealReportDecision, appealVerification } from "@/services/report-service";

interface AppealFormProps {
  /** "report" appeals a report decision; "verification" appeals a verification decline. */
  kind: "report" | "verification";
  /** The report id (kind "report") or verification request id (kind "verification"). */
  relatedId: string;
  /** Plain-words label for what is being appealed, e.g. "the suspension" or "the verification decline". */
  relatedLabel: string;
  onDone?: () => void;
}

export function AppealForm({ kind, relatedId, relatedLabel, onDone }: AppealFormProps) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const handleSubmit = async () => {
    if (!reason.trim()) {
      setError("Please say why you are appealing.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (kind === "report") {
        await appealReportDecision(relatedId, reason);
      } else {
        await appealVerification(relatedId, reason);
      }
      setSent(true);
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <div
        className="rounded-[28px] px-5 py-6"
        style={{ background: "var(--color-gray-2)" }}
      >
        <p className="text-body font-semibold" style={{ color: "var(--color-black)" }}>
          Your appeal was sent
        </p>
        <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
          A person will review it and let you know the outcome. The decision stands while the appeal is open.
        </p>
      </div>
    );
  }

  return (
    <div>
      <h3 className="text-body font-bold" style={{ color: "var(--color-black)" }}>
        Appeal {relatedLabel}
      </h3>
      <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
        Say why the decision was wrong, in your own words. You can appeal each decision once.
      </p>
      <label
        htmlFor="appeal-reason"
        className="block text-caption font-semibold mt-4 mb-1.5"
        style={{ color: "var(--color-gray-1)" }}
      >
        Why are you appealing?
      </label>
      <textarea
        id="appeal-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        rows={3}
        maxLength={2000}
        placeholder="Say what happened, and what should have happened instead."
        className="w-full rounded-2xl px-4 py-3 text-body outline-none resize-none"
        style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
      />
      {error && (
        <p className="text-body mt-3" style={{ color: "var(--color-red)" }} role="alert">
          {error}
        </p>
      )}
      <Button
        variant="primary"
        size="md"
        fullWidth
        className="mt-4"
        onClick={handleSubmit}
        loading={busy}
      >
        Send appeal
      </Button>
    </div>
  );
}
