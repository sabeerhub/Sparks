/**
 * components/control/ControlNav.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Sparks Control — shared navigation (Phase 1). Desktop gets a left
 * sidebar; mobile gets a header with a horizontally scrolling nav row
 * (the same shape as the Settings layout). Every link is a real page —
 * the seven sections are skeletons in Phase 1 and fill in one phase at
 * a time (Overview + Users in Phase 2, Verification in Phase 3, Safety
 * + Reports in Phase 4, Audit Log + Settings in Phase 5).
 *
 * Count badges (Phase 2): the nav takes an optional `counts` prop
 * from the admin_home_counts response — pending verifications,
 * pending reports, critical events. A badge shows ONLY when its field
 * is present and greater than zero. Phase 5 adds those fields to
 * admin_home_counts in 0043 and wires the prop from the layout;
 * until then the prop is absent and every badge stays hidden — the
 * nav never crashes on missing fields and never shows a count that
 * is not real. "Back to Chats" is always present: the admin is one
 * tap from the app.
 */
"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Users,
  BadgeCheck,
  ShieldAlert,
  Flag,
  ScrollText,
  Settings,
  MessageCircle,
  ShieldCheck,
} from "lucide-react";

/** Queue counts from admin_home_counts — all optional until Phase 5 adds them in 0043. */
export interface ControlNavCounts {
  pendingVerifications?: number;
  pendingReports?: number;
  criticalEvents?: number;
}

const SECTIONS: {
  href: string;
  label: string;
  icon: typeof LayoutDashboard;
  badgeKey?: keyof ControlNavCounts;
}[] = [
  { href: "/tgqqwxsuw6ymonp9", label: "Overview", icon: LayoutDashboard },
  { href: "/tgqqwxsuw6ymonp9/users", label: "Users", icon: Users },
  { href: "/tgqqwxsuw6ymonp9/verification", label: "Verification", icon: BadgeCheck, badgeKey: "pendingVerifications" },
  { href: "/tgqqwxsuw6ymonp9/safety", label: "Safety", icon: ShieldAlert, badgeKey: "criticalEvents" },
  { href: "/tgqqwxsuw6ymonp9/reports", label: "Reports", icon: Flag, badgeKey: "pendingReports" },
  { href: "/tgqqwxsuw6ymonp9/audit", label: "Audit Log", icon: ScrollText },
  { href: "/tgqqwxsuw6ymonp9/settings", label: "Settings", icon: Settings },
];

/** A count badge — rendered only when the count is a number above zero. */
function CountBadge({ count }: { count: number | undefined }) {
  if (typeof count !== "number" || count <= 0) return null;
  return (
    <span
      className="ml-auto px-2 py-0.5 rounded-full text-caption font-bold flex-shrink-0"
      style={{ background: "var(--color-blue)", color: "var(--color-white)" }}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

export function ControlNav({ counts }: { counts?: ControlNavCounts }) {
  const pathname = usePathname();

  const linkStyle = (active: boolean) =>
    active
      ? { background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }
      : { color: "var(--color-black)" };

  return (
    <>
      {/* Desktop sidebar. */}
      <aside
        className="hidden md:flex md:flex-col md:w-[280px] flex-shrink-0 border-r px-4 py-6 overflow-y-auto"
        style={{ borderColor: "var(--color-gray-2)" }}
      >
        <div className="flex items-center gap-3 px-2 pb-5">
          <div
            className="glass w-10 h-10 rounded-2xl flex items-center justify-center flex-shrink-0"
            style={{ background: "rgba(0,122,255,0.1)" }}
          >
            <ShieldCheck size={20} color="var(--color-blue)" strokeWidth={1.8} />
          </div>
          <div>
            <h1 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
              Sparks Control
            </h1>
            <p className="text-caption" style={{ color: "var(--color-gray-1)" }}>
              Owner only
            </p>
          </div>
        </div>

        <nav className="space-y-1 flex-1">
          {SECTIONS.map(({ href, label, icon: Icon, badgeKey }) => {
            const active = href === "/tgqqwxsuw6ymonp9" ? pathname === "/tgqqwxsuw6ymonp9" : pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className="pressable flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-2xl text-body font-medium"
                style={linkStyle(active)}
              >
                <Icon
                  size={20}
                  color={active ? "var(--color-blue)" : "var(--color-gray-1)"}
                  strokeWidth={1.8}
                />
                {label}
                <CountBadge count={badgeKey ? counts?.[badgeKey] : undefined} />
              </Link>
            );
          })}
        </nav>

        <Link
          href="/chats"
          className="pressable flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-2xl text-body font-medium mt-4"
          style={{ color: "var(--color-black)" }}
        >
          <MessageCircle size={20} color="var(--color-gray-1)" strokeWidth={1.8} />
          Back to Chats
        </Link>
      </aside>

      {/* Mobile header + scrolling nav. */}
      <div className="md:hidden border-b" style={{ borderColor: "var(--color-gray-2)" }}>
        <div className="flex items-center gap-2 px-4 pt-4 pb-2">
          <ShieldCheck size={20} color="var(--color-blue)" strokeWidth={1.8} />
          <h1 className="text-title font-bold" style={{ color: "var(--color-black)" }}>
            Sparks Control
          </h1>
          <Link
            href="/chats"
            className="ml-auto text-caption font-semibold px-3 min-h-[44px] flex items-center"
            style={{ color: "var(--color-blue)" }}
          >
            Back to Chats
          </Link>
        </div>
        <nav className="flex gap-1 px-3 pb-3 overflow-x-auto">
          {SECTIONS.map(({ href, label, badgeKey }) => {
            const active = href === "/tgqqwxsuw6ymonp9" ? pathname === "/tgqqwxsuw6ymonp9" : pathname === href;
            const badgeCount = badgeKey ? counts?.[badgeKey] : undefined;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className="pressable px-4 min-h-[44px] py-2.5 rounded-full text-caption font-semibold whitespace-nowrap flex-shrink-0 flex items-center gap-1.5"
                style={
                  active
                    ? { background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }
                    : { color: "var(--color-black)" }
                }
              >
                {label}
                {typeof badgeCount === "number" && badgeCount > 0 ? (
                  <span
                    className="px-1.5 py-0.5 rounded-full text-caption font-bold"
                    style={{ background: "var(--color-blue)", color: "var(--color-white)" }}
                  >
                    {badgeCount > 99 ? "99+" : badgeCount}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}
