/**
 * components/brand/EditPencil.tsx
 * Sparks' own premium edit pencil — drawn as a custom SVG, the same
 * way the verified starburst and the diamond are Sparks' own marks,
 * not library icons. A clean diagonal pencil (tip bottom-left,
 * eraser top-right), one colour, no gradients, no fill — just a
 * well-proportioned stroke outline with a ferrule line, like the
 * edit pencil in the owner's TikTok sample.
 *
 * SIZE IS STANDARD — 22px, exactly the top-bar icon size (back
 * chevron 22, 3-dots 22, pencil 22 — no exceptions). The viewBox is
 * 0 0 22 22 and the default size prop is 22, so the drawn
 * proportions are 1:1 with the rendered size: stroke 1.8, body
 * ~3.4 units wide — not too thick, not too thin. Used ONLY for the
 * profile top-left edit button; every other pencil in the app stays
 * the lucide icon.
 */

interface EditPencilProps {
  size?: number;
  color?: string;
}

export function EditPencil({ size = 22, color = "currentColor" }: EditPencilProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 22 22"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Pencil body — tip at bottom-left, flat eraser end top-right. */}
      <path d="M2.8 20.2 L4.9 15.6 L14.8 5.1 L17.1 7.2 L7.2 17.8 Z" />
      {/* Ferrule line across the body, near the eraser. */}
      <path d="M12.6 7.4 L14.9 9.6" />
    </svg>
  );
}
