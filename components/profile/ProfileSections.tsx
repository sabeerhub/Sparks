/**
 * components/profile/ProfileSections.tsx
 * Apple Settings / Contacts grouped-list pieces, shared by the own
 * profile and other-user profile pages.
 *
 * The page sits on flat grey (var(--color-gray-2)); each section is
 * a surface container with a hairline border — no glass, no gradient,
 * no shadow. The border is what defines the container in dark mode,
 * where the surface and the page are the same fill. One accent
 * colour only: Sparks blue for real actions. Secondary text always
 * uses var(--color-gray-1) so it stays readable in dark mode (never
 * a hard-coded grey).
 */
import { type ReactNode, Children } from "react";
import { ChevronRight } from "lucide-react";

/** Small grey caps label above a section, iOS Settings style. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <div className="px-1 pt-6 pb-2">
      <span
        className="text-caption font-semibold uppercase tracking-wide"
        style={{ color: "var(--color-gray-1)" }}
      >
        {children}
      </span>
    </div>
  );
}

/** Inset hairline between grouped-list rows — the iOS separator. */
export function Hairline() {
  return <div className="mx-4" style={{ height: 1, background: "var(--hairline)" }} />;
}

/** A surface container with a hairline border. Hairlines are inserted
 * between children automatically. */
export function GroupedList({ children }: { children: ReactNode }) {
  const items = Children.toArray(children);
  return (
    <div
      className="rounded-2xl overflow-hidden"
      style={{ background: "var(--color-surface)", border: "1px solid var(--hairline)" }}
    >
      {items.map((child, i) => (
        <div key={i}>
          {i > 0 && <Hairline />}
          {child}
        </div>
      ))}
    </div>
  );
}

/** Label/value row. Tappable when onClick is given (chevron shows). */
export function ListRow({
  label,
  value,
  onClick,
}: {
  label: string;
  value: string;
  onClick?: () => void;
}) {
  const inner = (
    <>
      <span className="text-body flex-shrink-0" style={{ color: "var(--color-gray-1)" }}>
        {label}
      </span>
      <span className="flex items-center gap-1 min-w-0">
        <span
          className="text-body font-medium text-right truncate"
          style={{ color: "var(--color-black)" }}
        >
          {value}
        </span>
        {onClick && <ChevronRight size={16} color="var(--color-gray-1)" strokeWidth={2} />}
      </span>
    </>
  );
  const cls = "w-full flex items-center justify-between gap-3 px-4 py-3.5 text-left";
  return onClick ? (
    <button onClick={onClick} className={`pressable ${cls}`}>
      {inner}
    </button>
  ) : (
    <div className={cls}>{inner}</div>
  );
}

/** Navigation row: one blue icon, label + description, chevron.
 * No icon tile — the blue icon alone is the accent. */
export function NavRow({
  icon: Icon,
  label,
  desc,
  onClick,
}: {
  icon: import("lucide-react").LucideIcon;
  label: string;
  desc: string;
  onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
    >
      <Icon size={20} color="var(--color-blue)" strokeWidth={1.8} />
      <span className="flex-1 min-w-0 text-left">
        <span
          className="block text-body font-medium"
          style={{ color: "var(--color-black)" }}
        >
          {label}
        </span>
        <span
          className="block text-caption truncate mt-0.5"
          style={{ color: "var(--color-gray-1)" }}
        >
          {desc}
        </span>
      </span>
      <ChevronRight size={17} color="var(--color-gray-1)" strokeWidth={1.8} />
    </button>
  );
}

/** TikTok-style tab bar: an icon row with a hairline above it and a
 * 2px ink underline under the active tab. Full-bleed (-mx-4) because
 * it always sits inside a px-4 container. Only real tabs are ever
 * passed in — a tab that leads nowhere is worse than no tab. Icons
 * 24px, inactive grey, active ink. */
export function ProfileTabBar({
  tabs,
}: {
  tabs: {
    id: string;
    icon: import("lucide-react").LucideIcon;
    label: string;
    active?: boolean;
    onClick: () => void;
  }[];
}) {
  return (
    <div
      className="flex items-stretch -mx-4 mt-5"
      style={{ borderTop: "1px solid var(--hairline)" }}
      role="tablist"
      aria-label="Profile sections"
    >
      {tabs.map((tab) => {
        const Icon = tab.icon;
        const active = !!tab.active;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={active}
            aria-label={tab.label}
            onClick={tab.onClick}
            className="pressable flex-1 flex items-center justify-center py-3"
            style={{ borderBottom: active ? "2px solid var(--color-black)" : "2px solid transparent" }}
          >
            <Icon size={24} color={active ? "var(--color-black)" : "var(--color-gray-1)"} strokeWidth={1.8} />
          </button>
        );
      })}
    </div>
  );
}
