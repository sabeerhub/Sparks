/**
 * components/control/FilterBar.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared filter row (Phase 2). Other phases use
 * these exact props — do not change the prop names.
 *
 * Props: { children: ReactNode }
 * A wrapping flex row for search fields, selects and buttons. It lays
 * the filters out; it does not own any filter state.
 */
import type { ReactNode } from "react";

export function FilterBar({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap gap-2 items-center">{children}</div>;
}
