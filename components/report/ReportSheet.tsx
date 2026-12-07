/**
 * components/report/ReportSheet.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — the user-facing report form (Phase 4, plan §2.5,
 * §6.1 step 1). Opened from a user profile ("Report user") or from a
 * message's long-press menu ("Report"). The user picks a category,
 * writes what happened, and — only when reporting a message — chooses
 * whether to attach that message's text as evidence. The attached
 * copy is the ONLY message text the admin ever sees: never the
 * surrounding chat, never the other person's messages.
 *
 * A duplicate (same reporter + target + category within 7 days) shows
 * "This report is already open" instead of filing a second case.
 */
"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { REPORT_CATEGORIES, submitReport } from "@/services/report-service";
import type { ReportCategory } from "@/types";

interface ReportSheetProps {
  open: boolean;
  targetUserId: string;
  targetName: string;
  /** The message being reported, when reporting from a chat. */
  messageId?: string | null;
  /** That message's text (shown so the user knows what they attach). */
  messageText?: string | null;
  onClose: () => void;
  onSubmitted?: (reportId: string) => void;
}

export function ReportSheet({
  open,
  targetUserId,
  targetName,
  messageId = null,
  messageText = null,
  onClose,
  onSubmitted,
}: ReportSheetProps) {
  const [category, setCategory] = useState<ReportCategory | null>(null);
  const [reason, setReason] = useState("");
  const [attachMessage, setAttachMessage] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ duplicate: boolean } | null>(null);

  if (!open) return null;

  const reset = () => {
    setCategory(null);
    setReason("");
    setAttachMessage(true);
    setBusy(false);
    setError(null);
    setDone(null);
  };

  const close = () => {
    reset();
    onClose();
  };

  const handleSubmit = async () => {
    if (!category) {
      setError("Choose what this is about.");
      return;
    }
    if (!reason.trim()) {
      setError("Please say what happened.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await submitReport({
        targetUserId,
        targetMessageId: messageId,
        category,
        reason,
        attachMessage: messageId ? attachMessage : false,
      });
      setDone({ duplicate: result.duplicate });
      onSubmitted?.(result.reportId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center"
      style={{ background: "rgba(0,0,0,0.3)" }}
      onClick={close}
      role="dialog"
      aria-label={`Report ${targetName}`}
    >
      <div
        className="glass-strong w-full md:max-w-md rounded-t-[28px] md:rounded-[28px] px-5 py-6 shadow-2xl max-h-[85dvh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {done ? (
          <>
            <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
              {done.duplicate ? "This report is already open" : "Report sent"}
            </h2>
            <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
              {done.duplicate
                ? "You already reported this. A person will review it — there is no need to report it again."
                : "Thanks — a person will review this. You will hear back when there is an outcome."}
            </p>
            <Button variant="primary" size="md" fullWidth className="mt-6" onClick={close}>
              Done
            </Button>
          </>
        ) : (
          <>
            <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
              Report {targetName}
            </h2>
            <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
              A person reviews every report. Nothing happens automatically because of a report count.
            </p>

            <div className="mt-5 space-y-2" role="radiogroup" aria-label="Category">
              {REPORT_CATEGORIES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  role="radio"
                  aria-checked={category === c.value}
                  onClick={() => setCategory(c.value)}
                  className="pressable w-full flex items-center gap-3 px-4 py-3 rounded-2xl text-left"
                  style={{
                    background: category === c.value ? "rgba(0,122,255,0.12)" : "var(--color-gray-2)",
                    border: category === c.value ? "1px solid var(--color-blue)" : "1px solid transparent",
                  }}
                >
                  <span
                    className="w-4 h-4 rounded-full flex-shrink-0"
                    style={{
                      border: "2px solid var(--color-blue)",
                      background: category === c.value ? "var(--color-blue)" : "transparent",
                    }}
                  />
                  <span className="text-body font-medium" style={{ color: "var(--color-black)" }}>
                    {c.label}
                  </span>
                </button>
              ))}
            </div>

            <label
              htmlFor="report-reason"
              className="block text-caption font-semibold mt-5 mb-1.5"
              style={{ color: "var(--color-gray-1)" }}
            >
              What happened?{category === "other" ? " (required — the category alone says nothing)" : ""}
            </label>
            <textarea
              id="report-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={2000}
              placeholder="Say what happened, in your own words."
              className="w-full rounded-2xl px-4 py-3 text-body outline-none resize-none"
              style={{ background: "var(--color-gray-2)", color: "var(--color-black)" }}
            />

            {messageId && (
              <label className="flex items-start gap-3 mt-4 cursor-pointer">
                <input
                  type="checkbox"
                  checked={attachMessage}
                  onChange={(e) => setAttachMessage(e.target.checked)}
                  className="mt-1 w-4 h-4 flex-shrink-0"
                  style={{ accentColor: "var(--color-blue)" }}
                />
                <span>
                  <span className="block text-body font-medium" style={{ color: "var(--color-black)" }}>
                    Attach this message as evidence
                  </span>
                  <span className="block text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>
                    Only this message&apos;s text is sent. The rest of the chat stays private.
                  </span>
                  {messageText && (
                    <span
                      className="block text-caption mt-2 px-3 py-2 rounded-xl truncate"
                      style={{ background: "var(--color-gray-2)", color: "var(--color-gray-1)" }}
                    >
                      “{messageText}”
                    </span>
                  )}
                </span>
              </label>
            )}

            {error && (
              <p className="text-body mt-4" style={{ color: "var(--color-red)" }} role="alert">
                {error}
              </p>
            )}

            <div className="flex gap-2 mt-6">
              <Button variant="secondary" size="md" className="flex-1" onClick={close} disabled={busy}>
                Cancel
              </Button>
              <Button variant="primary" size="md" className="flex-1" onClick={handleSubmit} loading={busy}>
                Send report
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
