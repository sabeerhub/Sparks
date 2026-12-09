/**
 * app/(profile)/profile/[userId]/page.tsx
 * Another user's profile — simple, like the owner's TikTok sample,
 * and nothing more. The page is just the header (back on the left,
 * 3-dots on the right; name + tick, @username, big avatar, stats
 * close together, bio in the normal system font, tappable link row)
 * and the actions (Spark request / Message, voice, video). That is
 * all. NO recent-images grid, no tab bar, no About section, no
 * Block row on the page — those live in the 3-dots menu (Share
 * profile, Shared media when photos exist, About account, Report
 * user, Block user).
 *
 * The Sparks stat is friend-gated (migration 0055, Snapchat-like):
 * it shows only when the server says the viewer may see it (owner's
 * setting ON and an accepted Spark connection); otherwise the row
 * just shows Connections and Days — no placeholder, no zero.
 * The detailed "Why I earned" history stays private (own profile
 * only) and is never shown here.
 *
 * Block is always two taps, so it can never happen by accident.
 * The menu's Block row runs the same two-tap flow as the page used
 * to — it just lives in the menu now.
 */
"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { ChevronLeft, Share2, Pencil, Phone, Video, Ban, X, MoreHorizontal, Info, Flag, LayoutGrid } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { BottomNav } from "@/components/layout/BottomNav";
import { ShareProfileSheet } from "@/components/profile/ShareProfileSheet";
import { AboutSheet } from "@/components/profile/AboutSheet";
import { ReportSheet } from "@/components/report/ReportSheet";
import { ProfileHeader, daysOnSparks } from "@/components/profile/ProfileHeader";
import { SparkRequestButton } from "@/components/spark/SparkRequestButton";
import { ImageViewer, type ViewerImage } from "@/components/chat/ImageViewer";
import { createClient } from "@/lib/supabase";
import { getSparkConnectionsCount, getNickname, setNickname, findDirectChatId, isUserBlocked, blockUser, unblockUser } from "@/services/chat-service";
import { hasAcceptedSpark } from "@/services/spark-service";
import { getVisibleSparkTotal } from "@/services/points-service";
import { getChatMedia, getMediaUrl } from "@/services/media-service";
import { useCallActions } from "@/components/call/CallProvider";
import { formatMessageTime } from "@/utils/helpers";
import type { Profile } from "@/types";
import { PUBLIC_PROFILE_COLUMNS, PUBLIC_PROFILES_VIEW } from "@/types";

const supabase = createClient();

function formatJoinDate(createdAt: string | undefined): string {
  if (!createdAt) return "—";
  return new Date(createdAt).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export default function PublicProfilePage() {
  const { userId } = useParams<{ userId: string }>();
  const router = useRouter();

  const [profile, setProfile] = useState<Profile | null>(null);
  const [nickname, setNicknameState] = useState<string | null>(null);
  const [sparkConnections, setSparkConnections] = useState(0);
  // Migration 0055 — the Sparks stat, friend-gated. Null = hidden
  // (setting OFF, or viewer is not an accepted friend). Awaited in
  // load() so the stats row paints correctly the first time.
  const [visibleSparks, setVisibleSparks] = useState<number | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [canCall, setCanCall] = useState(false);
  // Shared media — kept for the full image viewer behind the Media
  // tab only. There is NO grid on the profile itself (owner's order).
  const [mediaItems, setMediaItems] = useState<{ id: string; mediaPath: string; url: string; senderId: string; createdAt: string; fileName: string }[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [blockArmed, setBlockArmed] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [nickOpen, setNickOpen] = useState(false);
  const [nickDraft, setNickDraft] = useState("");
  const [nickSaving, setNickSaving] = useState(false);
  const { placeCall } = useCallActions();

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    setCurrentUserId(user?.id ?? null);

    // This profile may be someone else's: public columns only, never
    // select("*") — their birth date is owner-only (migration 0012, T3).
    // Read through the profiles_public view (migration 0063, F6) —
    // the profiles table itself is owner-only for SELECT now. A
    // closed account (deletion_requested_at set, T13 grace period,
    // migration 0027) has no row in the view at all, so it shows as
    // if the profile does not exist — exactly as before, without the
    // deletion timestamp ever being readable by another user.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
      .select(PUBLIC_PROFILE_COLUMNS)
      .eq("id", userId)
      .maybeSingle();

    if (!data) {
      setProfile(null);
      setMediaLoading(false);
      setLoading(false);
      return;
    }

    setProfile(data as Profile | null);
    getSparkConnectionsCount(userId).then(setSparkConnections);
    hasAcceptedSpark(userId).then(setCanCall);
    // Friend-gated Sparks total (0055) — awaited so the stats row
    // paints correctly the first time instead of popping in late.
    // Returns null when the viewer may not see it.
    const visible = await getVisibleSparkTotal(userId);
    setVisibleSparks(visible);
    if (user && user.id !== userId) {
      getNickname(userId).then(setNicknameState);
      isUserBlocked(userId).then(setBlocked);
      // Shared media: only photos that exist in the chat with them.
      // findDirectChatId never creates a chat — viewing a profile
      // must not silently open a conversation.
      findDirectChatId(userId).then(async (chatId) => {
        if (!chatId) {
          setMediaLoading(false);
          return;
        }
        // The viewer shows the whole shared history, sent and
        // received, newest first — not just the first few photos.
        const items = await getChatMedia(chatId, 100);
        const resolved = await Promise.all(
          items.map(async (t) => ({ ...t, url: await getMediaUrl(t.mediaPath) }))
        );
        setMediaItems(resolved.filter((t): t is typeof t & { url: string } => !!t.url));
        setMediaLoading(false);
      });
    } else {
      setMediaLoading(false);
    }
    setLoading(false);
  }, [userId]);

  useEffect(() => { load(); }, [load]);

  const isSelf = currentUserId === userId;
  const firstName = profile?.full_name.split(" ")[0] ?? "this person";

  const openNicknameSheet = () => {
    setNickDraft(nickname ?? "");
    setNickOpen(true);
  };

  const handleSaveNickname = async () => {
    setNickSaving(true);
    await setNickname(userId, nickDraft);
    setNicknameState(nickDraft.trim() || null);
    setNickSaving(false);
    setNickOpen(false);
  };

  const handleBlockToggle = async () => {
    if (blockBusy) return;
    if (blocked) {
      setBlockBusy(true);
      try {
        await unblockUser(userId);
        setBlocked(false);
      } finally {
        setBlockBusy(false);
      }
      return;
    }
    // Two taps to block: the first arms it, the second confirms.
    // No pop-up, no accidental block.
    if (!blockArmed) {
      setBlockArmed(true);
      return;
    }
    setBlockBusy(true);
    try {
      await blockUser(userId);
      setBlocked(true);
      setBlockArmed(false);
    } finally {
      setBlockBusy(false);
    }
  };

  // The menu's Block row runs the SAME two-tap flow as the Block row
  // below — it just lives in the menu. First tap arms it (the menu
  // stays open and the row becomes "Confirm block"); second tap
  // confirms and the menu closes. Unblocking closes straight away.
  const handleMenuBlock = async () => {
    if (blocked || blockArmed) {
      await handleBlockToggle();
      setMenuOpen(false);
      return;
    }
    handleBlockToggle();
  };

  // Every shared photo, in grid order, for the full image viewer.
  const viewerImages: ViewerImage[] = mediaItems.map((t) => ({
    path: t.mediaPath,
    url: t.url,
    senderName: t.senderId === currentUserId ? "You" : profile?.full_name ?? "",
    timestamp: formatMessageTime(t.createdAt),
    fileName: t.fileName,
  }));

  if (loading || !profile) {
    return (
      <div className="h-full w-full flex flex-col" style={{ background: "var(--color-background)" }}>
        <StatusBar />
        <div className="flex-1 flex items-center justify-center">
          <div className="w-6 h-6 rounded-full border-2 animate-spin" style={{ borderColor: "var(--color-gray-3)", borderTopColor: "var(--color-blue)" }} />
        </div>
      </div>
    );
  }

  // The 3-dot menu rows, shared by the phone bottom sheet and the
  // desktop popover anchored to the button. Plain icons, no tiles:
  // blue for neutral actions, red only for Report / Block.
  const menuBody = (
    <>
      <div
        className="rounded-2xl overflow-hidden"
        style={{ background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
      >
        <button
          type="button"
          onClick={() => { setMenuOpen(false); setShareOpen(true); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Share2 size={20} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Share profile</span>
        </button>
        {/* Shared media lives in the menu, not on the page — and only
            when photos exist, so the row is never dead. */}
        {!mediaLoading && mediaItems.length > 0 && (
          <>
            <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
            <button
              type="button"
              onClick={() => { setMenuOpen(false); setViewerIndex(0); }}
              className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
            >
              <LayoutGrid size={20} color="var(--color-blue)" strokeWidth={1.8} />
              <span className="text-body" style={{ color: "var(--color-black)" }}>Shared media</span>
            </button>
          </>
        )}
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); setAboutOpen(true); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Info size={20} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>About account</span>
        </button>
        {!isSelf && (
          <>
            <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
            <button
              type="button"
              onClick={() => { setMenuOpen(false); setReportOpen(true); }}
              className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
            >
              <Flag size={20} color="var(--color-red)" strokeWidth={1.8} />
              <span className="text-body font-medium" style={{ color: "var(--color-red)" }}>
                Report user
              </span>
            </button>
            <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
            <button
              type="button"
              onClick={handleMenuBlock}
              disabled={blockBusy}
              className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left disabled:opacity-50"
            >
              <Ban size={20} color="var(--color-red)" strokeWidth={1.8} />
              <span className="text-body font-medium" style={{ color: blocked ? "var(--color-blue)" : "var(--color-red)" }}>
                {blocked ? "Unblock user" : blockArmed ? "Confirm block" : "Block user"}
              </span>
            </button>
          </>
        )}
      </div>

      <button
        type="button"
        onClick={() => { setMenuOpen(false); setBlockArmed(false); }}
        className="pressable w-full mt-2 py-3.5 rounded-2xl text-body font-semibold"
        style={{ background: "var(--color-gray-2)", color: "var(--color-blue)" }}
      >
        Cancel
      </button>
    </>
  );

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ background: "var(--color-background)" }}>
      <StatusBar />

      {/* Top bar — icons only: back on the left, 3-dots on the right.
          Both are the standard 22px. */}
      <div className="flex items-center justify-between px-4 pt-3 flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="pressable w-11 h-11 rounded-full flex items-center justify-center"
          aria-label="Back"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <div className="flex items-center">
          <div className="relative">
            <button
              onClick={() => setMenuOpen(true)}
              className="pressable w-11 h-11 rounded-full flex items-center justify-center"
              aria-label="More options"
              aria-haspopup="menu"
            >
              <MoreHorizontal size={22} color="var(--color-black)" strokeWidth={2} />
            </button>
            {/* Desktop: the menu is a popover anchored to this button,
                not a sheet floating in the middle of the screen.
                Phone still gets the bottom sheet below. */}
            {menuOpen && (
              <>
                <div className="hidden md:block fixed inset-0 z-40" onClick={() => { setMenuOpen(false); setBlockArmed(false); }} />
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

      <div className="flex-1 overflow-y-auto">
        <div className="w-full max-w-[640px] md:max-w-[720px] mx-auto px-4 pb-8">
          <ProfileHeader
            name={nickname || profile.full_name}
            username={profile.username}
            verified={profile.is_verified}
            businessVerified={profile.is_business_verified}
            premium={profile.is_premium}
            avatarUrl={profile.avatar_url}
            bio={profile.bio}
            website={profile.website}
            stats={{
              connections: sparkConnections,
              days: daysOnSparks(profile.created_at),
              // Friend-gated (0055): null when the viewer may not
              // see it — the row just shows the other two stats.
              sparks: visibleSparks,
            }}
            nameExtra={
              !isSelf ? (
                <button
                  onClick={openNicknameSheet}
                  aria-label="Edit nickname"
                  className="pressable w-7 h-7 rounded-full flex items-center justify-center ml-0.5"
                  style={{ background: "var(--color-gray-3)" }}
                >
                  <Pencil size={14} color="var(--color-gray-1)" strokeWidth={1.8} />
                </button>
              ) : undefined
            }
            actions={
              blocked ? (
                <p className="text-body" style={{ color: "var(--color-gray-1)" }}>
                  You blocked {firstName}. Unblock from the menu to message or call them again.
                </p>
              ) : (
                /* One 48px action height, one row, nothing squeezed:
                   Spark request / Message flexes, voice / video are
                   48px circles. Surface circles with a hairline
                   border — no glass. Share lives in the top bar now,
                   not in this row. */
                <div className="flex items-center gap-2">
                  {currentUserId && !isSelf && (
                    <div className="flex-1 min-w-0">
                      <SparkRequestButton targetUserId={userId} currentUserId={currentUserId} />
                    </div>
                  )}
                  {canCall && (
                    <>
                      <button
                        onClick={() => placeCall(userId, nickname || profile.full_name, profile.avatar_url, "voice", { isVerified: profile.is_verified, isBusinessVerified: profile.is_business_verified })}
                        className="pressable w-12 h-12 flex items-center justify-center rounded-full flex-shrink-0"
                        style={{ background: "var(--color-surface)", border: "1px solid var(--hairline)" }}
                        aria-label="Voice call"
                      >
                        <Phone size={20} color="var(--color-blue)" strokeWidth={1.8} />
                      </button>
                      <button
                        onClick={() => placeCall(userId, nickname || profile.full_name, profile.avatar_url, "video", { isVerified: profile.is_verified, isBusinessVerified: profile.is_business_verified })}
                        className="pressable w-12 h-12 flex items-center justify-center rounded-full flex-shrink-0"
                        style={{ background: "var(--color-surface)", border: "1px solid var(--hairline)" }}
                        aria-label="Video call"
                      >
                        <Video size={20} color="var(--color-blue)" strokeWidth={1.8} />
                      </button>
                    </>
                  )}
                </div>
              )
            }
          />
        </div>
      </div>

      <div className="md:hidden relative z-10">
        <BottomNav />
      </div>

      <ShareProfileSheet
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        userId={profile.id}
        username={profile.username}
      />

      {/* About — from the 3-dots menu, not a section on the page.
          When you set a nickname, the header shows it, so the sheet
          also carries the real name. */}
      <AboutSheet
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        title="About account"
        rows={[
          ...(nickname ? [{ label: "Real name", value: profile.full_name }] : []),
          { label: "Username", value: `@${profile.username}` },
          { label: "Joined", value: formatJoinDate(profile.created_at) },
          ...(profile.location ? [{ label: "Location", value: profile.location }] : []),
        ]}
      />

      {/* 3-dot menu — phone: the iOS action sheet. Desktop gets the
          popover anchored to the button in the top bar instead. */}
      {menuOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center md:hidden"
          onClick={() => { setMenuOpen(false); setBlockArmed(false); }}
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

      {/* Full-screen image viewer for the shared-media grid. */}
      {viewerIndex !== null && (
        <ImageViewer
          images={viewerImages}
          index={viewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      )}

      {/* Nickname sheet — a real editor, not a browser prompt. */}
      {nickOpen && (
        <div className="fixed inset-0 z-50 flex items-end" onClick={() => setNickOpen(false)}>
          <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.4)" }} />
          <div
            className="relative w-full rounded-t-3xl px-4 pt-3 pb-8 max-w-lg mx-auto"
            style={{ background: "var(--color-surface)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full mx-auto mb-5" style={{ background: "var(--color-gray-3)" }} />
            <h2 className="text-body font-semibold text-center mb-1">Nickname</h2>
            <p className="text-caption text-center mb-5" style={{ color: "var(--color-gray-1)" }}>
              Only you will see this name for {profile.full_name}.
            </p>
            <input
              value={nickDraft}
              onChange={(e) => setNickDraft(e.target.value)}
              placeholder={profile.full_name}
              autoFocus
              aria-label="Nickname"
              className="w-full rounded-full px-4 py-3 text-body outline-none mb-3"
              style={{ color: "var(--color-black)", background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
              maxLength={40}
            />
            <div className="flex gap-2">
              <button
                onClick={() => setNickOpen(false)}
                className="pressable flex-1 rounded-full py-3 text-body font-semibold"
                style={{ color: "var(--color-black)", background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
              >
                Cancel
              </button>
              <button
                onClick={handleSaveNickname}
                disabled={nickSaving}
                className="pressable flex-1 rounded-full py-3 text-body font-semibold disabled:opacity-50"
                style={{ background: "var(--color-blue)", color: "white" }}
              >
                {nickSaving ? "Saving…" : "Save"}
              </button>
            </div>
            {nickname && (
              <button
                onClick={async () => {
                  setNickSaving(true);
                  await setNickname(userId, "");
                  setNicknameState(null);
                  setNickSaving(false);
                  setNickOpen(false);
                }}
                className="w-full text-center text-body font-medium mt-3 py-1"
                style={{ color: "var(--color-red)" }}
              >
                Remove nickname
              </button>
            )}
            <button
              onClick={() => setNickOpen(false)}
              aria-label="Close"
              className="absolute top-3 right-4 w-8 h-8 rounded-full flex items-center justify-center"
              style={{ background: "var(--color-gray-2)", border: "1px solid var(--hairline)" }}
            >
              <X size={16} color="var(--color-gray-1)" strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {/* Report sheet — Phase 4: file a report about this user. */}
      <ReportSheet
        open={reportOpen}
        targetUserId={userId}
        targetName={nickname || profile.full_name}
        onClose={() => setReportOpen(false)}
      />
    </div>
  );
}
