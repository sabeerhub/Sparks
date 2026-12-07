/**
 * VerifiedBadge — the Sparks verified tick.
 *
 * A scalloped rosette (seal) with a white check inside — the shape the
 * owner chose from Flaticon (verified_7641727), redrawn as code so no
 * third-party file is shipped. Replaces the plain lucide BadgeCheck
 * circle used before.
 *
 * One verification, two colours (migration 0047, owner decision
 * 2026-12-07): personal accounts get the BLUE tick, business accounts
 * get the GOLD tick — like X, where businesses get gold and
 * individuals get blue. Gold is deep gold #D97706, not bright yellow
 * #FFD700, so the white check stays readable. The display rule
 * everywhere: is_business_verified → gold; else is_verified → blue;
 * else no badge.
 */
export default function VerifiedBadge({
  size = 20,
  variant = "blue",
  className,
}: {
  size?: number;
  variant?: "blue" | "gold";
  className?: string;
}) {
  const fill = variant === "gold" ? "#D97706" : "#007AFF";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-label="Verified"
      role="img"
    >
      <path
        d="M 10.81 2.06 Q 12.00 1.00 13.19 2.06 Q 14.38 3.11 15.94 2.79 Q 17.50 2.47 18.00 3.98 Q 18.51 5.49 20.02 6.00 Q 21.53 6.50 21.21 8.06 Q 20.89 9.62 21.94 10.81 Q 23.00 12.00 21.94 13.19 Q 20.89 14.38 21.21 15.94 Q 21.53 17.50 20.02 18.00 Q 18.51 18.51 18.00 20.02 Q 17.50 21.53 15.94 21.21 Q 14.38 20.89 13.19 21.94 Q 12.00 23.00 10.81 21.94 Q 9.62 20.89 8.06 21.21 Q 6.50 21.53 6.00 20.02 Q 5.49 18.51 3.98 18.00 Q 2.47 17.50 2.79 15.94 Q 3.11 14.38 2.06 13.19 Q 1.00 12.00 2.06 10.81 Q 3.11 9.62 2.79 8.06 Q 2.47 6.50 3.98 6.00 Q 5.49 5.49 6.00 3.98 Q 6.50 2.47 8.06 2.79 Q 9.62 3.11 10.81 2.06 Z"
        fill={fill}
      />
      <path
        d="M7 12.5 L10.5 16 L17 8.5"
        stroke="white"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
