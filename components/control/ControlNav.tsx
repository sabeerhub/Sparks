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
 * "Back to Chats" is always present: the admin is one tap from the app.
 * No badge counts, no fake numbers — a count that is not real yet is
 * not shown at all.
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

const SECTIONS = [
  { href: "/tgqqwxsuw6ymonp9", label: "Overview", icon: LayoutDashboard },
  { href: "/tgqqwxsuw6ymonp9/users", label: "Users", icon: Users },
  { href: "/tgqqwxsuw6ymonp9/verification", label: "Verification", icon: BadgeCheck },
  { href: "/tgqqwxsuw6ymonp9/safety", label: "Safety", icon: ShieldAlert },
  { href: "/tgqqwxsuw6ymonp9/reports", label: "Reports", icon: Flag },
  { href: "/tgqqwxsuw6ymonp9/audit", label: "Audit Log", icon: ScrollText },
  { href: "/tgqqwxsuw6ymonp9/settings", label: "Settings", icon: Settings },
];

export function ControlNav() {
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
          {SECTIONS.map(({ href, label, icon: Icon }) => {
            const active = href === "/tgqqwxsuw6ymonp9" ? pathname === "/tgqqwxsuw6ymonp9" : pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className="pressable flex items-center gap-3 px-3 py-2.5 rounded-2xl text-body font-medium"
                style={linkStyle(active)}
              >
                <Icon
                  size={19}
                  color={active ? "var(--color-blue)" : "var(--color-gray-1)"}
                  strokeWidth={1.8}
                />
                {label}
              </Link>
            );
          })}
        </nav>

        <Link
          href="/chats"
          className="pressable flex items-center gap-3 px-3 py-2.5 rounded-2xl text-body font-medium mt-4"
          style={{ color: "var(--color-black)" }}
        >
          <MessageCircle size={19} color="var(--color-gray-1)" strokeWidth={1.8} />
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
            className="ml-auto text-caption font-semibold"
            style={{ color: "var(--color-blue)" }}
          >
            Back to Chats
          </Link>
        </div>
        <nav className="flex gap-1 px-3 pb-3 overflow-x-auto">
          {SECTIONS.map(({ href, label }) => {
            const active = href === "/tgqqwxsuw6ymonp9" ? pathname === "/tgqqwxsuw6ymonp9" : pathname === href;
            return (
              <Link
                key={href}
                href={href}
                aria-current={active ? "page" : undefined}
                className="pressable px-3 py-2 rounded-full text-caption font-semibold whitespace-nowrap flex-shrink-0"
                style={
                  active
                    ? { background: "rgba(0,122,255,0.12)", color: "var(--color-blue)" }
                    : { color: "var(--color-black)" }
                }
              >
                {label}
              </Link>
            );
          })}
        </nav>
      </div>
    </>
  );
}
