/**
 * components/settings/settings-ui.tsx
 * v1.3.1 — shared Settings design language. Every settings page is built
 * from these pieces so no page is left looking like a form dumped on a
 * white page: a glass header with a real 44px back button, section
 * labels, glass cards with iOS-style rows, and a proper glass switch.
 * Light + dark (v1.7.0, opt-in), Apple blue #007AFF, ink #1D1D1F, system font, no colour
 * gradients, no bolt icons anywhere.
 */
"use client";

import type { ReactNode } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Check } from "lucide-react";
import { Switch as GlisseSwitch } from "glisse";

/** Frosted glass header: 44px glass back button + title-size heading. */
export function SettingsHeader({
  title,
  right,
}: {
  title: string;
  right?: ReactNode;
}) {
  const router = useRouter();
  return (
    <div className="frosted-header flex items-center justify-between px-4 pt-2 pb-3 flex-shrink-0">
      <div className="flex items-center min-w-0">
        <button
          onClick={() => router.back()}
          aria-label="Back"
          className="glass pressable w-11 h-11 -ml-1 rounded-full flex items-center justify-center flex-shrink-0"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <h1 className="text-title font-bold ml-2 truncate">{title}</h1>
      </div>
      {right}
    </div>
  );
}

/** Small uppercase section label above a card group. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-caption font-semibold uppercase tracking-wide mb-2 px-2" style={{ color: "var(--color-gray-1)" }}>
      {children}
    </p>
  );
}

/** One glass card grouping related rows. */
export function SettingsCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={`glass-card rounded-[24px] overflow-hidden ${className}`}>{children}</div>;
}

/** Hairline divider between rows inside a card. */
export function RowDivider() {
  return <div className="mx-4" style={{ height: 1, background: "var(--color-gray-2)" }} />;
}

/** Tinted glass icon tile used by every settings row. */
export function RowIcon({
  icon: Icon,
  tint = "rgba(0,122,255,0.12)",
  color = "var(--color-blue)",
}: {
  icon: import("lucide-react").LucideIcon;
  tint?: string;
  color?: string;
}) {
  return (
    <div
      className="glass w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0"
      style={{ background: tint }}
    >
      <Icon size={20} color={color} strokeWidth={1.8} />
    </div>
  );
}

/** A tappable row: icon tile + label + description/value + chevron. */
export function SettingsRow({
  icon,
  tint,
  iconColor,
  label,
  desc,
  value,
  onClick,
  danger,
}: {
  icon: import("lucide-react").LucideIcon;
  tint?: string;
  iconColor?: string;
  label: string;
  desc?: string;
  value?: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className="pressable w-full flex items-center gap-3 px-4 py-4 text-left"
    >
      <RowIcon icon={icon} tint={tint} color={iconColor} />
      <span className="flex-1 min-w-0">
        <span
          className="block text-body font-medium truncate"
          style={{ color: danger ? "var(--color-red)" : "var(--color-black)" }}
        >
          {label}
        </span>
        {desc && (
          <span className="block text-caption truncate mt-0.5" style={{ color: "var(--color-gray-1)" }}>
            {desc}
          </span>
        )}
      </span>
      {value && (
        <span className="text-body flex-shrink-0" style={{ color: "var(--color-gray-1)" }}>
          {value}
        </span>
      )}
      <ChevronRight size={16} color="var(--color-gray-1)" strokeWidth={1.8} className="flex-shrink-0" />
    </button>
  );
}

/** Apple-style glass switch — Glisse Liquid Glass Switch.
 * Same interface as before (checked / onChange / label), so every
 * ToggleRow keeps its exact behaviour and saves to the same place.
 * Glisse's on-state is --lg-on #34C759 light / #30D158 dark, which is
 * exactly Sparks' green token, and its dark vars key off
 * html[data-theme="dark"], the same attribute Sparks' theme uses.
 * The switch itself is 60x25px at Glisse's default scale (the old
 * custom one was 52x32px) — its geometry is tied to the lens math,
 * so it is used as-is; its ::before extends the hit area to 44px
 * tall, keeping the 44pt touch target. Dragging the thumb lifts it
 * into a lens; a vertical scroll past it does not flip it. */
export function GlassSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <GlisseSwitch
      aria-label={label}
      checked={checked}
      onCheckedChange={onChange}
    />
  );
}

/** A row with a label, description and a glass switch. */
export function ToggleRow({
  icon,
  label,
  desc,
  checked,
  onChange,
  last,
}: {
  icon: import("lucide-react").LucideIcon;
  label: string;
  desc?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  last?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-4">
      <RowIcon icon={icon} />
      <div className="flex-1 min-w-0">
        <div className="text-body font-medium">{label}</div>
        {desc && (
          <div className="text-caption mt-0.5" style={{ color: "var(--color-gray-1)" }}>
            {desc}
          </div>
        )}
      </div>
      <GlassSwitch checked={checked} onChange={onChange} label={label} />
    </div>
  );
}

/** A selectable option row with a blue check when selected. */
export function OptionRow({
  icon,
  label,
  preview,
  selected,
  onClick,
}: {
  icon: import("lucide-react").LucideIcon;
  label: string;
  preview?: ReactNode;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button onClick={onClick} className="pressable w-full flex items-center gap-3 px-4 py-4 text-left">
      <RowIcon icon={icon} />
      <span className="flex-1 text-body font-medium">{label}</span>
      {preview}
      {selected && <Check size={20} color="var(--color-blue)" strokeWidth={2.4} className="flex-shrink-0" />}
    </button>
  );
}
