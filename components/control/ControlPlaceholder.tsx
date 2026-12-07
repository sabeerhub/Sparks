/**
 * components/control/ControlPlaceholder.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — skeleton body for a section that is not built yet
 * (Phase 1). Honest by construction: it says which phase builds the
 * section and shows no numbers, no chart, no list — a number that is
 * not real yet is not shown at all. Phase 2+ replaces each placeholder
 * with the real page; the layout and navigation stay the same.
 */
export function ControlPlaceholder({
  title,
  phase,
  description,
}: {
  title: string;
  phase: string;
  description: string;
}) {
  return (
    <div className="px-4 py-6 md:px-8 md:py-8 max-w-[720px] mx-auto">
      <h2 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
        {title}
      </h2>
      <div
        className="glass-card rounded-[28px] px-5 py-6 mt-4"
      >
        <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>
          Coming in {phase}
        </p>
        <p className="text-body mt-1" style={{ color: "var(--color-gray-1)" }}>
          {description}
        </p>
      </div>
    </div>
  );
}
