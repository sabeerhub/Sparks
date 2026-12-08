/**
 * app/(profile)/profile/[userId]/page.tsx
 * Another user's profile — Apple Contacts / Settings style.
 *
 * Top: avatar, name + tick, @username, bio, then the actions
 * (Spark request / Message, voice, video, share). Below: Shared
 * Media (real photos from your chats with them, plain 3-column
 * grid, tap opens the full image viewer), About (username / joined /
 * location / connections), then Block. No stats row, no "Days
 * Active", no Media/About tabs, no glass, no glow, no gradient.
 *
 * The 3-dot menu holds Share profile, About account, Report user
 * and Block user. Block is always two taps, so it can never happen
 * by accident. The bottom Block row runs the same two-tap flow.
 */
"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { ChevronLeft, Share2, Pencil, Phone, Video, Ban, X, MoreHorizontal, Info, Flag } from "lucide-react";
import { StatusBar } from "@/components/layout/StatusBar";
import { ShareProfileSheet } from "@/components/profile/ShareProfileSheet";
import { ReportSheet } from "@/components/report/ReportSheet";
import { ProfileHeader } from "@/components/profile/ProfileHeader";
import { SectionLabel, GroupedList, ListRow } from "@/components/profile/ProfileSections";
import { SparkRequestButton } from "@/components/spark/SparkRequestButton";
import { ImageViewer, type ViewerImage } from "@/components/chat/ImageViewer";
import { createClient } from "@/lib/supabase";
import { getSparkConnectionsCount, getNickname, setNickname, findDirectChatId, isUserBlocked, blockUser, unblockUser } from "@/services/chat-service";
import { hasAcceptedSpark } from "@/services/spark-service";
import { getChatMedia, getMediaUrl } from "@/services/media-service";
import { useCallActions } from "@/components/call/CallProvider";
import { formatMessageTime } from "@/utils/helpers";
import type { Profile } from "@/types";
import { PUBLIC_PROFILE_COLUMNS } from "@/types";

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
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [canCall, setCanCall] = useState(false);
  // Shared media, with sender + time + file name attached — the grid
  // needs them to open a photo in the full image viewer.
  const [mediaItems, setMediaItems] = useState<{ id: string; mediaPath: string; url: string; senderId: string; createdAt: string; fileName: string }[]>([]);
  const [mediaLoading, setMediaLoading] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [blockArmed, setBlockArmed] = useState(false);
  const [blockBusy, setBlockBusy] = useState(false);
  const [nickOpen, setNickOpen] = useState(false);
  const [nickDraft, setNickDraft] = useState("");
  const [nickSaving, setNickSaving] = useState(false);
  const { placeCall } = useCallActions();
  // The About section sits below the media grid now (no tabs) —
  // the menu's "About account" row scrolls to it.
  const aboutRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    const { data: { user } } = await supabase.auth.getUser();
    setCurrentUserId(user?.id ?? null);

    // This profile may be someone else's: public columns only, never
    // select("*") — their birth date is owner-only (migration 0012, T3).
    // The deletion flag is read alongside (not part of the public
    // columns): a closed account (deletion_requested_at set, T13 grace
    // period, migration 0027) must not be seen by anyone, so it shows
    // as if the profile does not exist.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (supabase.from("profiles") as any)
      .select(`${PUBLIC_PROFILE_COLUMNS}, deletion_requested_at`)
      .eq("id", userId)
      .maybeSingle();

    if ((data as { deletion_requested_at?: string | null } | null)?.deletion_requested_at) {
      setProfile(null);
      setMediaLoading(false);
      setLoading(false);
      return;
    }

    setProfile(data as Profile | null);
    getSparkConnectionsCount(userId).then(setSparkConnections);
    hasAcceptedSpark(userId).then(setCanCall);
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
        // The grid + viewer show the whole shared history, sent and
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
      <div className="h-full w-full flex flex-col" style={{ background: "var(--color-gray-2)" }}>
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
          <Share2 size={19} color="var(--color-blue)" strokeWidth={1.8} />
          <span className="text-body" style={{ color: "var(--color-black)" }}>Share profile</span>
        </button>
        <div className="ml-4" style={{ height: 1, background: "var(--hairline)" }} />
        <button
          type="button"
          onClick={() => { setMenuOpen(false); aboutRef.current?.scrollIntoView({ behavior: "smooth" }); }}
          className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left"
        >
          <Info size={19} color="var(--color-blue)" strokeWidth={1.8} />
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
              <Flag size={19} color="var(--color-red)" strokeWidth={1.8} />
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
              <Ban size={19} color="var(--color-red)" strokeWidth={1.8} />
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
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ background: "var(--color-gray-2)" }}>
      <StatusBar />

      {/* Top bar — plain back chevron, @username centred, 3-dot menu.
          No glass. */}
      <div className="flex items-center justify-between px-4 pt-3 flex-shrink-0">
        <button
          onClick={() => router.back()}
          className="pressable w-11 h-11 rounded-full flex items-center justify-center"
          aria-label="Back"
        >
          <ChevronLeft size={22} color="var(--color-blue)" strokeWidth={2} />
        </button>
        <span className="text-body font-semibold truncate" style={{ color: "var(--color-black)" }}>
          @{profile.username}
        </span>
        <div className="relative">
          <button
            onClick={() => setMenuOpen(true)}
            className="pressable w-11 h-11 rounded-full flex items-center justify-center"
            aria-label="More options"
            aria-haspopup="menu"
          >
            <MoreHorizontal size={20} color="var(--color-blue)" strokeWidth={2} />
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

      <div className="flex-1 overflow-y-auto">
        <div className="w-full max-w-[640px] md:max-w-[720px] mx-auto px-4 pb-8">
          <ProfileHeader
            name={nickname || profile.full_name}
            username={profile.username}
            verified={profile.is_verified}
            businessVerified={profile.is_business_verified}
            premium={profile.is_premium}
            avatarUrl={profile.avatar_url}
            online={profile.is_online}
            bio={profile.bio}
            nameExtra={
              !isSelf ? (
                <button
                  onClick={openNicknameSheet}
                  aria-label="Edit nickname"
                  className="pressable w-7 h-7 rounded-full flex items-center justify-center ml-0.5"
                  style={{ background: "var(--color-gray-3)" }}
                >
                  <Pencil size={13} color="var(--color-gray-1)" strokeWidth={1.8} />
                </button>
              ) : undefined
            }
            actions={
              blocked ? (
                <p className="text-center text-body" style={{ color: "var(--color-gray-1)" }}>
                  You blocked {firstName}. Unblock below to message or call them again.
                </p>
              ) : (
                /* One 48px action height, one row, nothing squeezed:
                   Message flexes, voice / video / Share are 48px
                   circles. Surface circles with a hairline border —
                   no glass. The header already pads px-4, so this row
                   adds none — everything aligns to the same 16px edge. */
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
                  <button
                    onClick={() => setShareOpen(true)}
                    className="pressable w-12 h-12 flex items-center justify-center rounded-full flex-shrink-0"
                    style={{ background: "var(--color-surface)", border: "1px solid var(--hairline)" }}
                    aria-label="Share profile"
                  >
                    <Share2 size={19} color="var(--color-blue)" strokeWidth={1.8} />
                  </button>
                </div>
              )
            }
          />
          {nickname && (
            <p className="text-center text-caption mt-2" style={{ color: "var(--color-gray-1)" }}>
              Real name: {profile.full_name} (nickname only you can see)
            </p>
          )}

          {/* Shared media — real photos from your chats with them:
              square 1:1 tiles, uniform 2px gaps, flush to the section
              edges. Tapping a photo opens it full-screen in the image
              viewer (sender + time, n of m, Download + Share,
              pinch / double-tap zoom). No tabs. */}
          <div className="flex items-end justify-between px-1 pt-6 pb-2">
            <span
              className="text-caption font-semibold uppercase tracking-wide"
              style={{ color: "var(--color-gray-1)" }}
            >
              Shared Media
            </span>
            {mediaItems.length > 0 && (
              <span
                className="text-caption font-medium"
                style={{ color: "var(--color-gray-1)" }}
              >
                {mediaItems.length} {mediaItems.length === 1 ? "photo" : "photos"} shared
              </span>
            )}
          </div>
          {mediaLoading ? (
            <div className="grid grid-cols-3 gap-[2px] -mx-4">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div key={i} className="aspect-square animate-pulse" style={{ background: "var(--color-gray-3)" }} />
              ))}
            </div>
          ) : mediaItems.length > 0 ? (
            <div className="grid grid-cols-3 gap-[2px] -mx-4">
              {mediaItems.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setViewerIndex(i)}
                  aria-label={`Open shared photo ${i + 1} of ${mediaItems.length}`}
                  className="pressable relative aspect-square overflow-hidden"
                  style={{ background: "var(--color-gray-3)" }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={item.url}
                    alt=""
                    loading="lazy"
                    className="absolute inset-0 w-full h-full object-cover"
                    onError={() => setMediaItems((prev) => prev.filter((t) => t.id !== item.id))}
                  />
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-col items-center py-10 px-4 text-center">
              <p className="text-body font-medium" style={{ color: "var(--color-black)" }}>No shared media yet</p>
              <p className="text-caption mt-1" style={{ color: "var(--color-gray-1)" }}>
                Photos shared in your chats with {firstName} will appear here.
              </p>
            </div>
          )}

          {/* About — username, joined, location, connections.
              No "Days Active". */}
          <div ref={aboutRef}>
            <SectionLabel>About</SectionLabel>
            <GroupedList>
              <ListRow label="Username" value={`@${profile.username}`} />
              <ListRow label="Joined" value={formatJoinDate(profile.created_at)} />
              {profile.location && (
                <ListRow label="Location" value={profile.location} />
              )}
              <ListRow label="Connections" value={sparkConnections.toLocaleString()} />
            </GroupedList>
          </div>

          {/* Block — the one real safety action. Two taps to block, so
              it can never happen by accident; tap again to unblock. */}
          {!isSelf && (
            <div className="pt-6">
              <GroupedList>
                <button
                  onClick={handleBlockToggle}
                  disabled={blockBusy}
                  className="pressable w-full flex items-center gap-3 px-4 py-3.5 text-left disabled:opacity-50"
                >
                  <Ban size={20} color="var(--color-red)" strokeWidth={1.8} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-body font-medium whitespace-normal" style={{ color: "var(--color-black)" }}>
                      {blocked ? `Unblock ${firstName}` : `Block ${firstName}`}
                    </span>
                    <span className="block text-caption whitespace-normal break-words" style={{ color: "var(--color-gray-1)", lineHeight: "18px" }}>
                      {blocked
                        ? "They can't message or call you right now."
                        : "They won't be able to message or call you."}
                    </span>
                  </span>
                  <span
                    className="text-body font-semibold flex-shrink-0 whitespace-nowrap"
                    style={{ color: blockArmed ? "var(--color-red)" : "var(--color-blue)" }}
                  >
                    {blocked ? "Unblock" : blockArmed ? "Confirm" : "Block"}
                  </span>
                </button>
              </GroupedList>
            </div>
          )}
        </div>
      </div>

      <ShareProfileSheet
        open={shareOpen}
        onClose={() => setShareOpen(false)}
        userId={profile.id}
        username={profile.username}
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
