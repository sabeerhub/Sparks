/**
 * components/profile/AboutSheet.tsx
 * The About facts (Username, Joined, Location) shown from the 3-dots
 * menu — the profile page itself carries no About section (owner's
 * order, v3: the page is just the header). Same bottom-sheet pattern
 * as ShareProfileSheet on phones, centred card on desktop. Backdrop
 * tap or the X closes it. Rows reuse the shared GroupedList/ListRow.
 */
"use client";

import { X } from "lucide-react";
import { GroupedList, ListRow } from "./ProfileSections";

export interface AboutRow {
  label: string;
  value: string;
}

interface AboutSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  rows: AboutRow[];
}

export function AboutSheet({ open, onClose, title, rows }: AboutSheetProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center"
      onClick={onClose}
      role="dialog"
      aria-label={title}
    >
      <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
      <div
        className="relative w-full max-w-lg md:max-w-md rounded-t-3xl md:rounded-3xl px-4 pt-3 pb-8"
        style={{ background: "var(--color-surface)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="w-10 h-1 rounded-full mx-auto mb-5 md:hidden" style={{ background: "var(--color-gray-3)" }} />

        <h2 className="text-body font-semibold text-center mb-5">{title}</h2>

        <GroupedList>
          {rows.map((row) => (
            <ListRow key={row.label} label={row.label} value={row.value} />
          ))}
        </GroupedList>

        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute top-3 right-4 w-8 h-8 rounded-full flex items-center justify-center"
          style={{ background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
        >
          <X size={16} color="var(--color-gray-1)" strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
