/**
 * components/control/StatCard.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared stat card (Phase 2). Other phases use these
 * exact props — do not change the prop names.
 *
 * Props: { label: string; value: string; sub?: string }
 * A number the server counted is passed in as a string; a number that
 * cannot be measured is passed as "Unavailable", never as zero.
 */
export function StatCard({
  label,
  value,
  sub,
}: {
  label: string;
  value: string;
  sub?: string;
}) {
  return (
    <div className="glass-card rounded-[28px] px-5 py-4 min-w-0">
      <p className="text-caption font-semibold break-words" style={{ color: "var(--color-gray-1)" }}>
        {label}
      </p>
      <p className="text-title font-bold mt-1 break-words" style={{ color: "var(--color-black)" }}>
        {value}
      </p>
      {sub ? (
        <p className="text-caption mt-1 break-words" style={{ color: "var(--color-gray-1)" }}>
          {sub}
        </p>
      ) : null}
    </div>
  );
}
