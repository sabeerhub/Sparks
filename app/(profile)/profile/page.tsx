/**
 * app/(profile)/profile/page.tsx
 * Your own profile — TikTok layout, from the owner's own TikTok
 * profile (@svbeer_, sent 2026-12-08 as the reference).
 *
 * Top bar: back + pencil on the left (edit is just the pencil icon,
 * like TikTok — no "Edit profile" text button), Sparks' own custom
 * share mark + 3-dots on the right. The 3-dots opens an
 * Instagram-style menu with all the settings (Edit, Share, Saved
 * Messages, Security, Request verification for business accounts,
 * Settings, Log Out).
 *
 * Below: name left + big avatar right (blue + on the avatar opens
 * the photo change), stats row (Connections / Days / Sparks — all
 * real Sparks numbers), script bio, tappable link row, then the tab
 * bar (Media / Sparks / Saved — each a real destination), then the
 * About list. NO recent-images grid on the profile at all (the
 * owner's order): photos live behind the Media tab on their own
 * page. No stats that don't exist (no followers, no likes), no
 * "Days Active" label — the stat is plain "Days" (days on Sparks).
 *
 * Type scale — calm and standard, one size per job: name 26/800,
 * tick 20, username 15, stat number 17/700, stat label 13, bio
 * script 20, link 15, rows 16-17. No gradients, no glass, no glow.
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, Pencil, MoreHorizontal, Share2, Bookmark, ShieldCheck, Settings, LogOut, BadgeCheck, LayoutGrid, Diamond, Lock } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { ShareProfileSheet } from "@/components/profile/ShareProfileSheet";
import { ProfileHeader, daysOnSparks } from "@/components/profile/ProfileHeader";
import { SectionLabel, GroupedList, ListRow, ProfileTabBar } from "@/components/profile/ProfileSections";
import { ShareIcon } from "@/components/brand/ShareIcon";
import { useAuth } from "@/hooks/useAuth";
import { createClient } from "@/lib/supabase";
import { getSparkConnectionsCount, openSavedMessages } from "@/services/chat-service";
import { getMySparkTotal } from "@/services/points-service";
import type { Profile } from "@/types";

const supabase = createClient();

function formatJoinDate(createdAt: string | undefined): string {
  if (!createdAt) return "—";
  return new Date(createdAt).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export default function ProfilePage() {
  const router = useRouter();
  const { logout } = useAuth();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [sparkConnections, setSparkConnections] = useState(0);
  // Migration 0050 — the owner's own Sparks total (0 until they earn).
  // Always visible to the owner: the setting only gates other people.
  const [sparkTotal, setSparkTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { router.push("/login"); return; }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data } = await (supabase.from("profiles") as any)
        .select("*")
        .eq("id", user.id)
        .maybeSingle();
      setProfile(data as Profile | null);
      getSparkConnectionsCount(user.id).then(setSparkConnections);
      getMySparkTotal().then(setSparkTotal);
      setLoading(false);
    })();
  }, [router]);

  const handleMessageSelf = async () => {
    const chatId = await openSavedMessages();
    router.push(`/chats/${chatId}`);
  };

  const handleLogout = async () => {
    await logout();
    router.push("/");
  };

  // The 3-dots menu — Instagram-style: all the settings in one
  // place. Phone gets the bottom sheet, desktop the popover anchored
  // to the button. Blue icons for neutral rows, red only for Log Out.
  const menuBody = (
    <>
      <div
        className="rounded-2xl overflow-hidden"
        style={{ background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
      >
        <button
          type="button"
          onClick={() => { setMenuOpen(false); router.push("/profile/edit"); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Pencil size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Edit profile</span>
        </button>
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); setShareOpen(true); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Share2 size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Share profile</span>
        </button>
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); handleMessageSelf(); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Bookmark size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Saved Messages</span>
        </button>
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); router.push("/settings/security"); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <ShieldCheck size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Security Center</span>
        </button>
        {/* Business-only (0044, owner decision 2026-12-07): only
            business accounts may request verification — personal
            accounts get the tick from the company directly. */}
        {profile?.account_category === "business" && (
          <>
            <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
            <button
              type="button"
              onClick={() => { setMenuOpen(false); router.push("/profile/verification"); }}
              className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
            >
              <BadgeCheck size={19} color="var(--color-blue)" strokeWidth={1.8} />
              <span className="text-body" style={{ color: "var(--color-black)" }}>Request verification</span>
            </button>
          </>
        )}
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); router.push("/settings"); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Settings size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Settings</span>
        </button>
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); handleLogout(); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <LogOut size={19} color="var(--color-red)" strokeWidth={1.8} />
          <span className="text-body font-medium" style={{ color: "var(--color-red)" }}>Log Out</span>
        </button>
      </div>

      <button
        type="button"
        onClick={() => setMenuOpen(false)}
        className="pressable w-full mt-2 py-3.5 rounded-2xl text-body font-semibold"
        style={{ background: "var(--color-gray-2)", color: "var(--color-blue)" }}
      >
        Cancel
      </button>
    </>
  );

  return (
    <div className="h-full w-full flex flex-col overflow-hidden relative" style={{ background: "var(--color-background)" }}>
      <StatusBar />

      {/* Top bar — TikTok-style, icons only: back + pencil on the
          left, Sparks' own share mark + 3-dots on the right. */}
      <div className="flex items-center justify-between px-4 pt-3 relative z-10 flex-shrink-0">
        <div className="flex items-center">
          <button
            onClick={() => router.back()}
            className="pressable w-11 h-11 rounded-full flex items-center justify-center"
            aria-label="Back"
          >
            <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
          </button>
          <button
            onClick={() => router.push("/profile/edit")}
            className="pressable w-11 h-11 rounded-full flex items-center justify-center"
            aria-label="Edit profile"
          >
            <Pencil size={21} color="var(--color-black)" strokeWidth={1.8} />
          </button>
        </div>
        <div className="flex items-center">
          <button
            onClick={() => setShareOpen(true)}
            className="pressable w-11 h-11 rounded-full flex items-center justify-center"
            aria-label="Share profile"
          >
            <ShareIcon size={22} color="var(--color-black)" />
          </button>
          <div className="relative">
            <button
              onClick={() => setMenuOpen(true)}
              className="pressable w-11 h-11 rounded-full flex items-center justify-center"
              aria-label="More options"
              aria-haspopup="menu"
            >
              <MoreHorizontal size={22} color="var(--color-black)" strokeWidth={2} />
            </button>
            {/* Desktop: the menu is a popover anchored to this button.
                Phone gets the bottom sheet below. */}
            {menuOpen && (
              <>
                <div className="hidden md:block fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
                <div
                  className="hidden md:block absolute right-0 top-full mt-2 z-50 w-[320px] rounded-[20px] px-2 pt-3 pb-3"
                  role="menu"
                  aria-label="Profile options"
                  style={{ background: "var(--color-surface)", border: "1px solid var(--hairline)", boxShadow: "0 12px 32px rgba(0,0,0,0.14)" }}
                >
                  {menuBody}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto relative z-10">
        {loading || !profile ? (
          <div className="flex flex-col pt-6 px-4">
            <div className="flex items-start justify-between">
              <div>
                <div className="h-7 w-36 rounded-full mb-2 animate-pulse" style={{ background: "var(--color-gray-3)" }} />
                <div className="h-4 w-24 rounded-full animate-pulse" style={{ background: "var(--color-gray-3)" }} />
              </div>
              <div className="w-24 h-24 rounded-full animate-pulse" style={{ background: "var(--color-gray-3)" }} />
            </div>
          </div>
        ) : (
          <div className="w-full max-w-[640px] md:max-w-[720px] mx-auto px-4 pb-24">
            <ProfileHeader
              name={profile.full_name ?? "—"}
              username={profile.username}
              verified={profile.is_verified}
              businessVerified={profile.is_business_verified}
              premium={profile.is_premium}
              avatarUrl={profile.avatar_url}
              bio={profile.bio}
              stats={{
                connections: sparkConnections,
                days: daysOnSparks(profile.created_at),
                // Your own total is always yours to see.
                sparks: sparkTotal,
              }}
              onAvatarPlus={() => router.push("/profile/edit")}
            />

            {/* Tab bar — three real destinations, TikTok-style.
                Media: your shared photos on their own page (no
                images on the profile itself). Sparks: your points
                history ("Why I earned"). Saved: your saved messages,
                private to you. */}
            <ProfileTabBar
              tabs={[
                { id: "media", icon: LayoutGrid, label: "Shared media", onClick: () => router.push("/profile/media") },
                { id: "sparks", icon: Diamond, label: "Sparks history", onClick: () => router.push("/profile/sparks") },
                { id: "saved", icon: Lock, label: "Saved Messages", onClick: handleMessageSelf },
              ]}
            />

            {/* About — username, joined, location. */}
            <SectionLabel>About</SectionLabel>
            <GroupedList>
              <ListRow label="Username" value={`@${profile.username}`} />
              <ListRow label="Joined" value={formatJoinDate(profile.created_at)} />
              {profile.location && (
                <ListRow label="Location" value={profile.location} />
              )}
            </GroupedList>
          </div>
        )}
      </div>

      <div className="md:hidden relative z-10">
        <BottomNav />
      </div>

      {profile && (
        <ShareProfileSheet
          open={shareOpen}
          onClose={() => setShareOpen(false)}
          userId={profile.id}
          username={profile.username}
        />
      )}

      {/* 3-dots menu — phone: the iOS action sheet. */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center md:hidden"
          onClick={() => setMenuOpen(false)}
          role="menu"
          aria-label="Profile options"
        >
          <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
          <div
            className="relative w-full max-w-lg rounded-t-3xl px-2 pt-3 pb-6"
            style={{ background: "var(--color-surface)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-3" style={{ background: "var(--color-gray-3)" }} />
            {menuBody}
          </div>
        </div>
      )}
    </div>
  );
}
