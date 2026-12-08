/**
 * components/brand/ShareIcon.tsx
 * Sparks' own share mark — drawn here, not a library icon (the same
 * way the verified starburst and the diamond are Sparks' own marks).
 *
 * It reads as "share" at a glance because it keeps the universal
 * share topology: three nodes joined by two lines. The Sparks
 * signature is the top-right node — a small diamond (the brand mark)
 * instead of a third circle: the thing you share goes out into the
 * world as a Spark. Two solid circles, one diamond, two clean lines.
 * One colour (currentColor), no gradients, no glow, round caps and
 * joins, exact geometry so the lines meet the node edges precisely.
 *
 * Used ONLY for the Profile header share button (top-right, next to
 * the 3-dots icon). Share icons elsewhere in the app are untouched.
 * If the diamond node ever reads as a mistake, swapping it for a
 * third circle is a one-line change in the <path> below.
 */
interface ShareIconProps {
  size?: number;
  color?: string;
}

export function ShareIcon({ size = 24, color = "currentColor" }: ShareIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* The two links — drawn first, the nodes cover their ends. */}
      <line x1="8.2" y1="10.7" x2="15.9" y2="6.2" stroke={color} strokeWidth="2" strokeLinecap="round" />
      <line x1="8.2" y1="13.3" x2="15.9" y2="17.8" stroke={color} strokeWidth="2" strokeLinecap="round" />
      {/* Left node — solid circle. */}
      <circle cx="6" cy="12" r="2.6" fill={color} />
      {/* Bottom-right node — solid circle. */}
      <circle cx="18" cy="19" r="2.6" fill={color} />
      {/* Top-right node — the Sparks diamond (centred on 18, 5). */}
      <path d="M18 2.6 L20.4 5 L18 7.4 L15.6 5 Z" fill={color} />
    </svg>
  );
}
