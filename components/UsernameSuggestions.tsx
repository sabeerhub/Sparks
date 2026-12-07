/**
 * components/UsernameSuggestions.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * The list of 4 free usernames shown when the name someone typed is
 * taken (signup + Settings → Account change). Tapping one fills the
 * username field — the field's own availability check then re-runs,
 * so the picked name is confirmed free before the person continues.
 * Plain words, no emoji, tappable rows at least 44px tall.
 */

"use client";

export function UsernameSuggestions({
  suggestions,
  onPick,
}: {
  suggestions: string[];
  onPick: (name: string) => void;
}) {
  if (suggestions.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
        Try one of these:
      </p>
      <div className="mt-1">
        {suggestions.map((name) => (
          <button
            key={name}
            type="button"
            onClick={() => onPick(name)}
            className="pressable flex w-full items-center min-h-[44px] px-3 py-2 text-left rounded-full"
          >
            <span className="text-body font-medium" style={{ color: "var(--color-blue)" }}>
              @{name}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
