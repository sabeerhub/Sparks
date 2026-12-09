"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useCall } from "@/hooks/useCall";
import { subscribeToIncomingCalls } from "@/services/call-service";
import { CallScreen } from "@/components/call/CallScreen";
import { createClient } from "@/lib/supabase";
import type { CallType } from "@/services/call-service";
import { PUBLIC_PROFILES_VIEW } from "@/types";

const supabase = createClient();

interface CallContextValue {
  placeCall: (
    targetUserId: string,
    targetName: string,
    targetAvatar: string | null,
    callType: CallType,
    verified?: { isVerified: boolean; isBusinessVerified: boolean }
  ) => void;
}

const CallContext = createContext<CallContextValue | null>(null);

export function useCallActions(): CallContextValue {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error("useCallActions must be used within CallProvider");
  return ctx;
}

/**
 * Mounted once at the app root. Owns the single active call for the whole
 * app session: listens for incoming calls on any screen, and exposes
 * placeCall() so any component (chat header, profile page) can start an
 * outgoing call without needing its own WebRTC plumbing.
 */
export function CallProvider({ children }: { children: React.ReactNode }) {
  const call = useCall();
  // The peer on the call screen: name, avatar, and their verified
  // flags (is_verified → blue tick, is_business_verified → gold tick;
  // both false → no badge). Set fresh on every call — incoming from
  // the caller-profile fetch below, outgoing from placeCall's caller,
  // which already holds the peer's profile. The badge is always the
  // PEER's, never the caller's own.
  const [otherUser, setOtherUser] = useState<{
    name: string;
    avatar: string | null;
    isVerified: boolean;
    isBusinessVerified: boolean;
  } | null>(null);

  const currentUserIdRef = useRef<string | null>(null);

  useEffect(() => {
    let unsubscribeIncoming: (() => void) | null = null;

    const setup = async () => {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      currentUserIdRef.current = user.id;

      unsubscribeIncoming = subscribeToIncomingCalls(user.id, async (incomingRow) => {
        // The caller's public profile, through the profiles_public
        // view (migration 0063, F6) — the profiles table itself is
        // owner-only for SELECT now.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data: callerProfile } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
          .select("full_name, avatar_url, is_verified, is_business_verified")
          .eq("id", incomingRow.caller_id)
          .maybeSingle();

        setOtherUser({
          name: callerProfile?.full_name ?? "Unknown",
          avatar: callerProfile?.avatar_url ?? null,
          isVerified: callerProfile?.is_verified === true,
          isBusinessVerified: callerProfile?.is_business_verified === true,
        });
        call.setIncoming(incomingRow, callerProfile?.full_name ?? "Unknown", callerProfile?.avatar_url ?? null);
      });
    };

    setup();

    return () => { unsubscribeIncoming?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const placeCall = (
    targetUserId: string,
    targetName: string,
    targetAvatar: string | null,
    callType: CallType,
    verified?: { isVerified: boolean; isBusinessVerified: boolean }
  ) => {
    setOtherUser({
      name: targetName,
      avatar: targetAvatar,
      isVerified: verified?.isVerified === true,
      isBusinessVerified: verified?.isBusinessVerified === true,
    });
    call.startCall(targetUserId, callType);
  };

  const displayName = call.incomingCall?.callerName ?? otherUser?.name ?? "";
  const displayAvatar = call.incomingCall?.callerAvatar ?? otherUser?.avatar ?? null;
  const displayVerified = otherUser?.isVerified === true;
  const displayBusinessVerified = otherUser?.isBusinessVerified === true;

  return (
    <CallContext.Provider value={{ placeCall }}>
      {children}
      <CallScreen
        phase={call.phase}
        callType={call.callType}
        otherUserName={displayName}
        otherUserAvatar={displayAvatar}
        otherUserVerified={displayVerified}
        otherUserBusinessVerified={displayBusinessVerified}
        localStream={call.localStream}
        remoteStream={call.remoteStream}
        muted={call.muted}
        cameraOff={call.cameraOff}
        speakerOn={call.speakerOn}
        callDurationSec={call.callDurationSec}
        error={call.error}
        reconnecting={call.reconnecting}
        onAccept={call.acceptIncoming}
        onDecline={call.declineIncoming}
        onHangUp={call.hangUp}
        onToggleMute={call.toggleMute}
        onToggleCamera={call.toggleCamera}
        onSwitchCamera={call.switchCamera}
        onToggleSpeaker={call.toggleSpeaker}
      />
      {/* Call error banner — the reason a call ended must be VISIBLE.
          Before this, a failed call vanished silently: resetWithError
          sets phase to "idle", and CallScreen returns null on idle, so
          the error was stored in state but never rendered anywhere.
          The user saw the call screen close and return to the chat
          ("getting back soon, no ringing") with zero explanation.
          Now the real reason stays on screen (dismissible) until the
          next call or until dismissed, on any screen — CallProvider
          wraps the whole app. Standard sizes only (body 17 text,
          20px icon). */}
      {call.error && (
        <div
          className="fixed left-4 right-4 z-[90] flex items-center gap-3 rounded-2xl px-4 py-3"
          style={{
            bottom: "max(96px, calc(env(safe-area-inset-bottom, 0px) + 96px))",
            background: "#1D1D1F",
            boxShadow: "0 8px 24px rgba(0,0,0,0.25)",
          }}
          role="alert"
        >
          <p className="flex-1 text-white text-body">{call.error}</p>
          <button
            onClick={call.clearError}
            aria-label="Dismiss"
            className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center active:scale-95 transition-transform duration-200"
            style={{ background: "rgba(255,255,255,0.16)" }}
          >
            <X size={20} color="white" strokeWidth={2} />
          </button>
        </div>
      )}
    </CallContext.Provider>
  );
}
