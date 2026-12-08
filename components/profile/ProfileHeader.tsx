/**
 * components/profile/ProfileHeader.tsx
 * Apple Contacts style header, shared by the own profile and
 * other-user profile pages.
 *
 * A messaging profile is a contact card, not a social feed: avatar,
 * name + verified tick, @username, bio, then the actions. No stats
 * row (no followers/likes exist in Sparks, and "Days Active" is a
 * vanity number that means nothing), no location/joined line — those
 * live in the About list below. No glass, no glow, no gradient:
 * the avatar ring is a plain hairline (solid blue for Premium),
 * the Premium pill is a flat blue tint.
 */
"use client";

import { Avatar } from "@/components/ui/Avatar";
import VerifiedBadge from "@/components/VerifiedBadge";

interface ProfileHeaderProps {
  name: string;
  username: string;
  verified?: boolean;
  /** Migration 0047 — gold Business badge. Display rule: business
   * verified → gold tick; else verified → blue tick; else no tick. */
  businessVerified?: boolean;
  premium?: boolean;
  avatarUrl?: string | null;
  online?: boolean;
  bio?: string | null;
  /** Buttons row (Edit/Share, Spark request, calls, …) rendered by the page. */
  actions: React.ReactNode;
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
  online = false,
  bio,
  actions,
  nameExtra,
}: ProfileHeaderProps) {
  return (
    <div className="flex flex-col items-center text-center px-4 pt-4">
      {/* Avatar — plain ring: solid blue for Premium, hairline otherwise.
          No shadow, no glow. */}
      <div
        className="rounded-full p-[3px] mb-4"
        style={{
          border: premium
            ? "3px solid var(--color-blue)"
            : "1px solid var(--hairline)",
        }}
      >
        <Avatar name={name || "?"} src={avatarUrl} size={112} online={online} />
      </div>

      {/* Display name + verified badge. */}
      <div className="flex items-center justify-center gap-1.5">
        <h1
          className="font-bold"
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
      {premium && (
        <span
          className="mt-2 px-3 py-1 rounded-full text-caption font-bold"
          style={{ background: "var(--color-blue-light)", color: "var(--color-blue)" }}
        >
          Premium
        </span>
      )}

      <p className="mt-1" style={{ color: "var(--color-gray-1)", fontSize: 15, lineHeight: "20px" }}>
        @{username}
      </p>

      {/* Bio — centred under the name, like a contact card. */}
      {bio && (
        <p
          className="mt-3 max-w-[420px] leading-relaxed"
          style={{ color: "var(--color-black)", fontSize: 15, lineHeight: "21px" }}
        >
          {bio}
        </p>
      )}

      {/* Action buttons — rendered by the page, full-width row. */}
      <div className="w-full mt-5">{actions}</div>
    </div>
  );
}
