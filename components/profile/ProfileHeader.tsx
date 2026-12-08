/**
 * components/profile/ProfileHeader.tsx
 * TikTok-style header, shared by the own profile and other-user
 * profile pages — rebuilt from the owner's own TikTok profile
 * (@svbeer_, sent 2026-12-08 as the reference).
 *
 * Layout, left to right like the reference: display name (bold) with
 * the verified tick sitting immediately next to it, @username under
 * the name — and the big avatar on the RIGHT, with a blue + badge on
 * the owner's own avatar (tap it to change the photo). Below: the
 * stats row (Connections / Days / Sparks), the bio in the Sparks
 * script face (Great Vibes — the brand's own calligraphy, same as
 * the wordmark), and a tappable link row when the bio contains a
 * URL. No stats that don't exist in Sparks (no followers, no likes),
 * no "Days Active" label — the stat is plain "Days" (days on Sparks,
 * back at the owner's order), no media grid on the profile at all.
 *
 * TYPE SCALE — calm and standard, one size per job (the whole app
 * had a font-sizing problem; this header uses the standard scale and
 * nothing else): name 26/800, tick 20 (slightly smaller than the
 * name, inline, vertically centred — the global standard), username
 * 15, stat number 17/700, stat label 13, bio script 20, link 15.
 * No 12px micro-text, no oversized headings.
 */
"use client";

import { Plus } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import VerifiedBadge from "@/components/VerifiedBadge";

/** TikTok-style count: 189 · 1,638 · 10.7K · 1.2M. */
export function formatStatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 10_000) return Math.floor(n).toLocaleString("en-US");
  if (n < 1_000_000) {
    const v = n / 1000;
    return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}K`;
  }
  const v = n / 1_000_000;
  return `${v >= 100 ? Math.round(v) : v.toFixed(1).replace(/\.0$/, "")}M`;
}

/** Days on Sparks: day 1 is the signup day. Minimum 1. */
export function daysOnSparks(createdAt: string | undefined): number {
  if (!createdAt) return 1;
  const created = new Date(createdAt).getTime();
  if (!Number.isFinite(created)) return 1;
  const elapsed = Date.now() - created;
  if (elapsed <= 0) return 1;
  return Math.floor(elapsed / 86_400_000) + 1;
}

/** Split a bio into display text + a first URL (if any). The link
 * gets its own tappable row below the bio, TikTok-style, instead of
 * sitting inside the script text. Returns the URL as typed. */
export function splitBioLink(bio: string | null | undefined): { text: string; url: string | null } {
  if (!bio) return { text: "", url: null };
  const match = bio.match(/https?:\/\/[^\s]+|www\.[^\s]+/i);
  if (!match) return { text: bio.trim(), url: null };
  const url = match[0];
  const text = bio.replace(url, "").replace(/\s{2,}/g, " ").trim();
  return { text, url };
}

export interface ProfileStats {
  connections: number;
  days: number;
  /** Null = hidden (setting OFF, or viewer is not a friend) — the
   * row simply shows the other two stats, no placeholder. */
  sparks: number | null;
}

interface ProfileHeaderProps {
  name: string;
  username: string;
  verified?: boolean;
  /** Migration 0047 — gold Business badge. Display rule: business
   * verified → gold tick; else verified → blue tick; else no tick. */
  businessVerified?: boolean;
  premium?: boolean;
  avatarUrl?: string | null;
  bio?: string | null;
  stats: ProfileStats;
  /** Own profile only: the blue + on the avatar (change photo). */
  onAvatarPlus?: () => void;
  /** Buttons row below the bio/link (Spark request, Message, calls
   * on another user's profile). The own profile has none — edit and
   * share are top-bar icons. */
  actions?: React.ReactNode;
  /** Extra control next to the name (e.g. the nickname pencil). */
  nameExtra?: React.ReactNode;
}

export function ProfileHeader({
  name,
  username,
  verified = false,
  businessVerified = false,
  premium = false,
  avatarUrl,
  bio,
  stats,
  onAvatarPlus,
  actions,
  nameExtra,
}: ProfileHeaderProps) {
  const { text: bioText, url: bioUrl } = splitBioLink(bio);
  const href = bioUrl ? (bioUrl.startsWith("http") ? bioUrl : `https://${bioUrl}`) : null;

  return (
    <div className="px-4 pt-2">
      {/* Name + avatar row: name left, big avatar right. */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 pt-1">
          {/* Display name + verified badge — the global standard:
              name bold, badge immediately next to it, vertically
              centred, slightly smaller than the name (20 on a 26
              name). Never oversized, never floating away. */}
          <div className="flex items-center gap-1.5">
            <h1
              className="font-extrabold truncate"
              style={{ color: "var(--color-black)", fontSize: 26, lineHeight: "32px", letterSpacing: "-0.01em" }}
            >
              {name || "—"}
            </h1>
            {businessVerified ? (
              <VerifiedBadge size={20} variant="gold" />
            ) : verified ? (
              <VerifiedBadge size={20} />
            ) : null}
            {nameExtra}
          </div>
          <p className="mt-0.5 truncate" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
            @{username}
          </p>
        </div>

        {/* Avatar — 96px, plain ring (solid blue for Premium,
            hairline otherwise). No online dot here: the + badge owns
            the bottom-right corner on the owner's own avatar. */}
        <div className="relative flex-shrink-0">
          <div
            className="rounded-full p-[3px]"
            style={{
              border: premium
                ? "3px solid var(--color-blue)"
                : "1px solid var(--hairline)",
            }}
          >
            <Avatar name={name || "?"} src={avatarUrl} size={96} />
          </div>
          {onAvatarPlus && (
            <button
              onClick={onAvatarPlus}
              aria-label="Change photo"
              className="pressable absolute -bottom-1 -right-1 w-7 h-7 rounded-full flex items-center justify-center"
              style={{ background: "var(--color-blue)", border: "2px solid var(--color-background)" }}
            >
              <Plus size={16} color="white" strokeWidth={2.5} />
            </button>
          )}
        </div>
      </div>

      {/* Stats row — Connections / Days / Sparks. Sparks is null when
          the viewer may not see it: the row just shows the other two. */}
      <div className="flex items-center gap-6 mt-4">
        <div>
          <span className="font-bold" style={{ color: "var(--color-black)", fontSize: 17, lineHeight: "22px" }}>
            {formatStatCount(stats.connections)}
          </span>{" "}
          <span style={{ color: "var(--color-gray-1)", fontSize: 13, lineHeight: "18px" }}>
            Connections
          </span>
        </div>
        <div>
          <span className="font-bold" style={{ color: "var(--color-black)", fontSize: 17, lineHeight: "22px" }}>
            {formatStatCount(stats.days)}
          </span>{" "}
          <span style={{ color: "var(--color-gray-1)", fontSize: 13, lineHeight: "18px" }}>
            Days
          </span>
        </div>
        {stats.sparks !== null && (
          <div>
            <span className="font-bold" style={{ color: "var(--color-black)", fontSize: 17, lineHeight: "22px" }}>
              {formatStatCount(stats.sparks)}
            </span>{" "}
            <span style={{ color: "var(--color-gray-1)", fontSize: 13, lineHeight: "18px" }}>
              Sparks
            </span>
          </div>
        )}
      </div>

      {/* Bio — the Sparks script face (Great Vibes, the brand's own
          calligraphy, same as the wordmark), like the reference bio. */}
      {bioText && (
        <p
          className="mt-4"
          style={{ color: "var(--color-black)", fontFamily: "var(--font-script)", fontSize: 20, lineHeight: "28px" }}
        >
          {bioText}
        </p>
      )}

      {/* Link — its own tappable row under the bio, TikTok-style. */}
      {href && bioUrl && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="pressable block mt-2 truncate"
          style={{ color: "var(--color-blue)", fontSize: 15, lineHeight: "20px" }}
        >
          {bioUrl}
        </a>
      )}

      {/* Action buttons — rendered by the page (other profiles only). */}
      {actions && <div className="w-full mt-5">{actions}</div>}
    </div>
  );
}
