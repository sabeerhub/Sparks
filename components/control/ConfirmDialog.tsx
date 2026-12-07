/**
 * components/control/ConfirmDialog.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared confirm dialog (Phase 2). Other phases use
 * these exact props — do not change the prop names.
 *
 * Props: { open: boolean; title: string; message: string;
 *          confirmLabel?: string; onConfirm: () => void;
 *          onCancel: () => void }
 * Renders nothing when closed. Tapping the backdrop or Cancel calls
 * onCancel; the confirm button calls onConfirm.
 */
"use client";

import { Button } from "@/components/ui/Button";

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "Confirm",
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center p-4"
      style={{ background: "rgba(0,0,0,0.4)" }}
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <div
        className="w-full max-w-[420px] rounded-[28px] px-5 py-6"
        style={{ background: "var(--color-white)" }}
        onClick={(event) => event.stopPropagation()}
      >
        <h3 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
          {title}
        </h3>
        <p className="text-body mt-2" style={{ color: "var(--color-gray-1)" }}>
          {message}
        </p>
        <div className="flex gap-3 mt-5">
          <Button variant="secondary" size="md" fullWidth onClick={onCancel}>
            Cancel
          </Button>
          <Button size="md" fullWidth onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}
