/**
 * app/(profile)/profile/page.tsx
 * Your own profile — Apple Contacts / Settings style, not TikTok.
 *
 * Top: avatar, name + tick, @username, bio, then Edit / Share.
 * Below: grouped lists on a flat grey page — Your Sparks (your total
 * is yours alone; tapping it opens the history screen), Shared Media
 * (real photos from your chats, plain 3-column grid, no tabs), About
 * (username / joined / location — no "Days Active", it means nothing),
 * then account navigation and Log Out.
 * No gradients, no glass, no glow, no stats row, no tabs.
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ChevronLeft, ChevronRight, Share2, Pencil, ShieldCheck, BadgeCheck, Bookmark, Settings } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { ShareProfileSheet } from "@/components/profile/ShareProfileSheet";
import { ProfileHeader } from "@/components/profile/ProfileHeader";
import { SectionLabel, GroupedList, ListRow, NavRow } from "@/components/profile/ProfileSections";
import { useAuth } from "@/hooks/useAuth";
import { createClient } from "@/lib/supabase";
import { getSparkConnectionsCount, openSavedMessages } from "@/services/chat-service";
import { getMySparkTotal } from "@/services/points-service";
import { getRecentMediaThumbnails, getMediaUrl } from "@/services/media-service";
import type { Profile } from "@/types";

const supabase = createClient();

function ProfileSkeleton() {
  return (
    <div className="flex flex-col items-center pt-6 px-4">
      <div className="w-[112px] h-[112px] rounded-full animate-pulse mb-4" style={{ background: "var(--color-gray-3)" }} />
      <div className="h-5 w-36 rounded-full mb-2 animate-pulse" style={{ background: "var(--color-gray-3)" }} />
      <div className="h-4 w-24 rounded-full animate-pulse" style={{ background: "var(--color-gray-3)" }} />
    </div>
  );
}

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
  const [sparkTotal, setSparkTotal] = useState(0);
  const [mediaThumbs, setMediaThumbs] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [shareOpen, setShareOpen] = useState(false);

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

      const thumbs = await getRecentMediaThumbnails(9);
      const urls = await Promise.all(thumbs.map((t) => getMediaUrl(t.mediaPath)));
      setMediaThumbs(urls.filter((u): u is string => !!u));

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

  return (
    <div className="h-full w-full flex flex-col overflow-hidden relative" style={{ background: "var(--color-gray-2)" }}>
      <StatusBar />

      {/* Top bar — plain back chevron, @username centred. No glass. */}
      <div className="flex items-center justify-between px-4 pt-3 relative z-10 flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="pressable w-11 h-11 rounded-full flex items-center justify-center"
          aria-label="Back"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <span className="text-body font-semibold truncate" style={{ color: "var(--color-black)" }}>
          @{profile?.username ?? ""}
        </span>
        <span className="w-11 h-11 flex-shrink-0" aria-hidden />
      </div>

      <div className="flex-1 overflow-y-auto relative z-10">
        {loading || !profile ? (
          <ProfileSkeleton />
        ) : (
          <div className="w-full max-w-[640px] md:max-w-[720px] mx-auto px-4 pb-24">
            <ProfileHeader
              name={profile.full_name ?? "—"}
              username={profile.username}
              verified={profile.is_verified}
              businessVerified={profile.is_business_verified}
              premium={profile.is_premium}
              avatarUrl={profile.avatar_url}
              online
              bio={profile.bio}
              actions={
                <div className="flex gap-3">
                  <button
                    onClick={() => router.push("/profile/edit")}
                    className="pressable flex-1 flex items-center justify-center gap-1.5 py-3 rounded-full text-body font-semibold"
                    style={{ background: "var(--color-gray-3)", color: "var(--color-black)" }}
                  >
                    <Pencil size={16} strokeWidth={1.8} /> Edit profile
                  </button>
                  {/* Solid blue, no glow shadow. */}
                  <button
                    onClick={() => setShareOpen(true)}
                    className="pressable flex-1 flex items-center justify-center gap-1.5 py-3 rounded-full text-body font-semibold text-white"
                    style={{ background: "var(--color-blue)" }}
                  >
                    <Share2 size={16} strokeWidth={2} /> Share profile
                  </button>
                </div>
              }
            />

            {/* Your Sparks — Migration 0050: the balance in
                spark_point_balances, awarded server-side only
                (profile +100, accept +25, daily chat +10, voice +50,
                video +100; verified 5x). Tapping Sparks opens the
                history screen ("Why I earned"). Other people's
                profiles never show a Sparks total — yours is yours
                alone. Connections is the count of accepted Sparks. */}
            <SectionLabel>Your Sparks</SectionLabel>
            <GroupedList>
              <ListRow
                label="Sparks"
                value={sparkTotal.toLocaleString()}
                onClick={() => router.push("/profile/sparks")}
              />
              <ListRow label="Connections" value={sparkConnections.toLocaleString()} />
            </GroupedList>

            {/* Shared media — real photos from chats, plain 3-column
                square grid, flush to the section edges. No tabs. */}
            <div className="flex items-end justify-between px-1 pt-6 pb-2">
              <span
                className="text-caption font-semibold uppercase tracking-wide"
                style={{ color: "var(--color-gray-1)" }}
              >
                Shared Media
              </span>
              {mediaThumbs.length > 0 && (
                <button
                  onClick={() => router.push("/profile/media")}
                  className="pressable flex items-center gap-0.5 text-caption font-medium"
                  style={{ color: "var(--color-blue)" }}
                >
                  View all <ChevronRight size={14} strokeWidth={2} />
                </button>
              )}
            </div>
            {mediaThumbs.length > 0 ? (
              <div className="grid grid-cols-3 gap-[2px] -mx-4">
                {mediaThumbs.map((url) => (
                  <button
                    key={url}
                    onClick={() => router.push("/profile/media")}
                    className="pressable overflow-hidden"
                    aria-label="Open shared media"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={url}
                      alt=""
                      loading="lazy"
                      className="w-full object-cover"
                      style={{ aspectRatio: "1 / 1" }}
                      onError={() => setMediaThumbs((prev) => prev.filter((u) => u !== url))}
                    />
                  </button>
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center py-10 px-4 text-center">
                <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>No shared media yet</p>
                <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>Photos you share in chats will appear here.</p>
              </div>
            )}

            {/* About — username, joined, location. No "Days Active". */}
            <SectionLabel>About</SectionLabel>
            <GroupedList>
              <ListRow label="Username" value={`@${profile.username}`} />
              <ListRow label="Joined" value={formatJoinDate(profile.created_at)} />
              {profile.location && (
                <ListRow label="Location" value={profile.location} />
              )}
            </GroupedList>

            {/* Account navigation. */}
            <div className="pt-6">
              <GroupedList>
                <NavRow icon={ShieldCheck} label="Security Center" desc="Manage your account security" onClick={() => router.push("/settings/security")} />
                {/* Business-only (0044, owner decision 2026-12-07):
                    only business accounts may request verification —
                    personal accounts get the tick from the company
                    directly. The row is hidden for personal accounts. */}
                {profile.account_category === "business" && (
                  <NavRow icon={BadgeCheck} label="Request verification" desc={profile.is_verified ? "You are verified" : "Apply for the Blue Verified badge"} onClick={() => router.push("/profile/verification")} />
                )}
                <NavRow icon={Bookmark} label="Saved Messages" desc="Messages you saved" onClick={handleMessageSelf} />
                <NavRow icon={Settings} label="Settings" desc="Account, privacy, notifications" onClick={() => router.push("/settings")} />
              </GroupedList>
              <div className="flex justify-center pt-4">
                <button onClick={handleLogout} className="pressable px-5 py-2.5 text-body font-semibold rounded-full" style={{ color: "var(--color-red)" }}>
                  Log Out
                </button>
              </div>
            </div>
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
    </div>
  );
}
