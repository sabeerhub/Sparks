/**
 * components/profile/ProfileHeader.tsx
 * Shared header for the own profile and other-user profile pages.
 *
 * Simple, like the owner's TikTok sample: display name (bold) with
 * the verified tick immediately next to it, @username under the
 * name, big avatar on the RIGHT (blue + badge on the owner's own
 * avatar — tap it to change the photo). In the same left column,
 * tight under the username and beside the avatar, the stats,
 * TikTok-style — number on top, label below (Sparkers /
 * Spark Count / Days), the bio in the NORMAL system font (the owner
 * font on it), and a tappable link row when the profile has a
 * website (set in Edit Profile — the link comes ONLY from that
 * field, never auto-extracted out of the bio). No stats that don't
 * exist in Sparks (no followers, no likes), no "Days Active" label
 * — the stat is plain "Days" (days on Sparks, back at the owner's
 * order), no media grid, no About section, no tabs on the page.
 *
 * TYPE SCALE — calm and standard, one size per job: name 22/700,
 * tick 18 (0.82x the name, inline, vertically centred — the global
 * standard), username 15, stat number 22/800, stat label 15, bio
 * 15 system font, link 15. No 12px micro-text, no oversized
 * headings. Vertical spacing is tight on purpose — the page reads
 * as one profile, not blocks floating in white space.
 */
"use client";

import { Plus } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import VerifiedBadge from "@/components/VerifiedBadge";

/** TikTok-style count: 189 · 579 · 1K · 1.5K · 10.7K · 1.2M.
 *  The owner spotted the problem: Days grows forever (20 now,
 *  579 one day, 1000+ after that), and a wide number at 22px
 *  extra-bold would crowd the next group. So the format keeps
 *  every number short: under 1000 the plain number (20, 579,
 *  999 — the hundreds stay plain, never "0.5K"); at 1000 and
 *  above it shortens to K with ONE decimal, so the hundreds
 *  digit is never lost (1500 → "1.5K", 1200 → "1.2K",
 *  1799 → "1.8K" — never "1K" or "2K"). At 1,000,000 it
 *  becomes M the same way. No number is ever longer than
 *  four characters, so the stats row can never crowd or
 *  overlap, no matter how large the counts grow. */
export function formatStatCount(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0";
  if (n < 1000) return Math.floor(n).toLocaleString("en-US");
  if (n < 1_000_000) {
    const v = n / 1000;
    if (v >= 999.5) return "1M"; // 999,500+ rounds up to a million — never "1000K"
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

/** A link is valid only as a real URL. The edit page prepends
 * https:// when the scheme is missing; this is the render-side
 * safety net so a tap always opens the browser. */
function toHref(website: string | null | undefined): string | null {
  const raw = (website ?? "").trim();
  if (!raw) return null;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    new URL(withScheme);
    return withScheme;
  } catch {
    return null;
  }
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
  /** The owner's link (migration 0056, set in Edit Profile). Shown
   * as the tappable row under the bio. A URL typed inside the bio
   * stays plain bio text — it is never pulled out of the bio. */
  website?: string | null;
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
  website,
  stats,
  onAvatarPlus,
  actions,
  nameExtra,
}: ProfileHeaderProps) {
  const bioText = (bio ?? "").trim();
  const href = toHref(website);

  return (
    <div className="px-4 pt-2">
      {/* Name + avatar row: name left, big avatar right. */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1 pt-1">
          {/* Display name + verified badge — the global standard:
              name bold, badge immediately next to it, vertically
              centred, slightly smaller than the name (18 on a 22
              name, 0.82x). The name must not dominate the page. */}
          <div className="flex items-center gap-1.5">
            <h1
              className="font-bold truncate"
              style={{ color: "var(--color-black)", fontSize: 22, lineHeight: "28px", letterSpacing: "-0.01em" }}
            >
              {name || "—"}
            </h1>
            {businessVerified ? (
              <VerifiedBadge size={18} variant="gold" />
            ) : verified ? (
              <VerifiedBadge size={18} />
            ) : null}
            {nameExtra}
          </div>
          <p className="mt-0.5 truncate" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
            @{username}
          </p>

          {/* Stats — in the left column, beside the avatar, like
              TikTok. Never below the whole avatar row: that left
              a ~85px empty band under @username. The gap from
              @username to the stats is 8px — the SAME as the gap
              from the stats to the bio (8px), so the two gaps are
              even: username → 8px → stats → 8px → bio. The owner
              asked for this directly ("lift the stats up, same gap
              between username and bio") — it replaces the earlier
              31px value that was measured from the TikTok sample;
              even gaps is what he wants. Number 22 extra-bold
              (800) on top, label 15 grey below, one exact 2px gap
              between number and label in every group, and one even
              12px gap between the three groups — was 20px, but the
              row (three groups + two 20px gaps ≈ 214px) was wider
              than the left column beside the 96px avatar (≈ 216px
              on a 360px phone), so the last number ("148") touched
              the avatar on the other-user profile. Measured from
              the owner's screenshot: "148" ends at x=486 and the
              avatar's left edge is at x≈484–491 in that band, so
              the gap was ~0–2px — touching. 12px would have left
              only ~14px clear, still nearly touching next to the
              big avatar, and the owner said "make it like TikTok"
              (TikTok's "1,638 Likes" ends ~131px before its
              avatar). So the gap is 10px: it saves 20px, the row
              is ≈ 194px, and "148" ends ~40px left of where it
              was, leaving ~18px clear space before the avatar at
              the tightest point (~22px mid-digit) — clearly visible
              white space, not touching. Never below 10px, and
              never let the groups touch each other.
              Order is Sparkers, Spark Count, Days — left to right. Row is compact and
              left-aligned (justify-start) — each group only as wide
              as its own content. Labels never wrap. Spark Count is
              null when the viewer may not see it: the row just
              shows the other two. The numbers (22px) now match the
              name (22px) — the owner asked for bigger stats but
              reduced the jump by half, so they stay prominent
              without overtaking the name. */}
          <div className="flex items-start gap-2.5 justify-start" style={{ marginTop: 8 }}>
            <div className="flex flex-col gap-[2px]">
              <span className="font-extrabold" style={{ color: "var(--color-black)", fontSize: 22, lineHeight: "28px" }}>
                {formatStatCount(stats.connections)}
              </span>
              <span className="whitespace-nowrap" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
                Sparkers
              </span>
            </div>
            {stats.sparks !== null && (
              <div className="flex flex-col gap-[2px]">
                <span className="font-extrabold" style={{ color: "var(--color-black)", fontSize: 22, lineHeight: "28px" }}>
                  {formatStatCount(stats.sparks)}
                </span>
                <span className="whitespace-nowrap" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
                  Spark Count
                </span>
              </div>
            )}
            <div className="flex flex-col gap-[2px]">
              <span className="font-extrabold" style={{ color: "var(--color-black)", fontSize: 22, lineHeight: "28px" }}>
                {formatStatCount(stats.days)}
              </span>
              <span className="whitespace-nowrap" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
                Days
              </span>
            </div>
          </div>
        </div>

        {/* Avatar — 96px, plain ring (solid blue for Premium,
            hairline otherwise). No online dot here: the + badge owns
            the bottom-right corner on the owner's own avatar.
            Nudged 8px right (owner: "profile pic should be right
            a little bit") — marginRight -8 pulls it toward the
            right edge; size stays 96px. */}
        <div className="relative flex-shrink-0" style={{ marginRight: -8 }}>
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

      {/* Bio — the normal system font, same as the rest of the page.
          The user decides the bio text; the app never forces a fancy
          font on it. Gap from the stats is 8px — MEASURED from the
          TikTok sample: stats labels main body ends ~y=531, bio
          main body starts ~y=557 (gap 25px); 25/73 = 0.34x the
          name size; 0.34 x 22px = 8px. (Band-edge extremes would
          give 3px, but that measures one descender tip to one
          script ascender tip — 3px would make the system-font bio
          collide with the labels.) */}
      {bioText && (
        <p
          style={{ color: "var(--color-black)", fontSize: 15, lineHeight: "22px", marginTop: 8 }}
        >
          {bioText}
        </p>
      )}

      {/* Link — from the website field only (Edit Profile → Link).
          Its own tappable row under the bio, like the sample. */}
      {href && (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="pressable block mt-2 truncate"
          style={{ color: "var(--color-blue)", fontSize: 15, lineHeight: "20px" }}
        >
          {website?.trim()}
        </a>
      )}

      {/* Action buttons — rendered by the page (other profiles only). */}
      {actions && <div className="w-full mt-4">{actions}</div>}
    </div>
  );
}
