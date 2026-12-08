"use client";

import { useEffect, useRef } from "react";
import { Phone, PhoneOff, Mic, MicOff, Video, VideoOff, Volume2, VolumeX, SwitchCamera } from "lucide-react";
import { Avatar } from "@/components/ui/Avatar";
import VerifiedBadge from "@/components/VerifiedBadge";
import type { CallPhase } from "@/hooks/useCall";
import type { CallType } from "@/services/call-service";

interface CallScreenProps {
  phase: CallPhase;
  callType: CallType;
  otherUserName: string;
  otherUserAvatar: string | null;
  otherUserVerified: boolean;
  otherUserBusinessVerified: boolean;
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  muted: boolean;
  cameraOff: boolean;
  speakerOn: boolean;
  callDurationSec: number;
  error: string | null;
  reconnecting: boolean;
  onAccept: () => void;
  onDecline: () => void;
  onHangUp: () => void;
  onToggleMute: () => void;
  onToggleCamera: () => void;
  onSwitchCamera: () => void;
  onToggleSpeaker: () => void;
}

function formatDuration(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = totalSeconds % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * Speaker volume (honest): browsers expose no earpiece-routing API, so the
 * speaker toggle switches remote volume between loudspeaker level (1.0)
 * and earpiece level (0.35) — applied here to the remote audio element
 * for voice calls and the remote video element for video calls.
 */
const SPEAKER_VOLUME = 1.0;
const EARPIECE_VOLUME = 0.35;

/**
 * CallScreen — FaceTime / iOS Phone pattern with Instagram's call-screen
 * touches: a top "Sparks Voice – 03:08" label like Instagram's
 * "Instagram Audio – 15:04", the peer's photo heavily blurred and
 * darkened as the audio-call backdrop, one bottom row holding mute,
 * video, speaker and the red end button, and a blue Accept button
 * (Instagram's Accept is blue, not green). Flat black, no gradients,
 * no decoration. The call IS the content, so nothing competes with the
 * person you are talking to: a big photo, the name with their verified
 * tick, the status, and the buttons — that is the whole screen.
 *
 * The old screen sat on a dark blue aurora (three radial gradients)
 * with frosted glass bars and coloured glow shadows on every button.
 * That is the generated look this rebuild removes. The remote video
 * still fills the screen while a video call is live; the only scrim
 * is a plain dark layer over the video so white text stays legible.
 * The screen is always black, like FaceTime — it does not follow the
 * app's light/dark theme.
 *
 * Every control here is real — mute, camera, speaker, flip camera,
 * end, accept, decline are all wired to hooks/useCall through
 * CallProvider. Nothing on this screen is decoration: a control that
 * could not work would be removed, not left dead.
 */
export function CallScreen({
  phase,
  callType,
  otherUserName,
  otherUserAvatar,
  otherUserVerified,
  otherUserBusinessVerified,
  localStream,
  remoteStream,
  muted,
  cameraOff,
  speakerOn,
  callDurationSec,
  error,
  reconnecting,
  onAccept,
  onDecline,
  onHangUp,
  onToggleMute,
  onToggleCamera,
  onSwitchCamera,
  onToggleSpeaker,
}: CallScreenProps) {
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const remoteVideoRef = useRef<HTMLVideoElement>(null);
  const remoteAudioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
  }, [localStream]);

  useEffect(() => {
    if (callType === "video" && remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
    if (callType === "voice" && remoteAudioRef.current) remoteAudioRef.current.srcObject = remoteStream;
  }, [remoteStream, callType]);

  useEffect(() => {
    const volume = speakerOn ? SPEAKER_VOLUME : EARPIECE_VOLUME;
    if (remoteAudioRef.current) remoteAudioRef.current.volume = volume;
    if (remoteVideoRef.current) remoteVideoRef.current.volume = volume;
  }, [speakerOn, remoteStream, callType]);

  if (phase === "idle") return null;

  const isVideo = callType === "video";
  const isRinging = phase === "incoming-ringing" || phase === "outgoing-ringing";
  const isActive = phase === "active";
  const remoteVideoVisible = isVideo && isActive && remoteStream && !reconnecting;

  const statusLabel = reconnecting
    ? "Reconnecting…"
    : phase === "incoming-ringing"
      ? `Incoming ${isVideo ? "video" : "voice"} call`
      : phase === "outgoing-ringing"
        ? "Ringing…"
        : phase === "connecting"
          ? "Connecting…"
          : isActive
            ? formatDuration(callDurationSec)
            : "";

  // Instagram-style top label: "Sparks Voice – 03:08", like Instagram's
  // "Instagram Audio – 15:04". The live timer lives here once the call
  // is active, so the status line under the name only shows a state
  // (Ringing… / Connecting… / Reconnecting…) and stays empty once the
  // call is connected — no duplicated timer anywhere.
  const topLabel =
    `Sparks ${isVideo ? "Video" : "Voice"}` +
    (isActive ? ` – ${formatDuration(callDurationSec)}` : "");
  const showStatus = Boolean(error) || reconnecting || isRinging || phase === "connecting";

  return (
    <div className="fixed inset-0 z-[100] flex flex-col" style={{ background: "#000000" }}>
      {/* Instagram audio-screen backdrop: the peer's photo, heavily
          blurred and darkened, behind everything. Flat black when
          there is no photo. Never shown over live remote video. */}
      {!remoteVideoVisible && otherUserAvatar && (
        <>
          <div
            className="absolute inset-0"
            aria-hidden
            style={{
              backgroundImage: `url(${otherUserAvatar})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
              filter: "blur(40px) brightness(0.45)",
              transform: "scale(1.25)",
            }}
          />
          <div className="absolute inset-0" aria-hidden style={{ background: "rgba(0,0,0,0.55)" }} />
        </>
      )}
      {/* Top label — Instagram puts "Instagram Audio – 15:04" here. */}
      <div
        className="absolute top-0 left-0 right-0 z-10 flex justify-center pointer-events-none"
        style={{ paddingTop: "max(16px, env(safe-area-inset-top, 0px))" }}
      >
        <span className="text-footnote font-medium" style={{ color: "rgba(255,255,255,0.6)" }}>
          {topLabel}
        </span>
      </div>
      {isVideo && (
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className="absolute inset-0 w-full h-full object-cover"
          style={{ opacity: remoteVideoVisible ? 1 : 0 }}
        />
      )}
      {!isVideo && <audio ref={remoteAudioRef} autoPlay />}

      {/* Plain dark scrim over live video only, so white text stays
          legible. No scrim over the flat black background — black on
          black needs nothing. */}
      {remoteVideoVisible && (
        <div className="absolute inset-0" style={{ background: "rgba(0,0,0,0.25)" }} />
      )}

      {/* Header — big photo, large name, status, call-type chip */}
      <div
        className="relative z-10 flex flex-col items-center px-6"
        style={{ paddingTop: "max(64px, env(safe-area-inset-top, 0px))" }}
      >
        {(!isVideo || !isActive || !remoteStream) && (
          <div className="mb-6">
            <Avatar name={otherUserName} src={otherUserAvatar} size={160} />
          </div>
        )}
        {/* The peer's name with their verified tick — the badge the
            profile header, Settings, chats list and search already show.
            Same display rule everywhere: business → gold, else verified
            → blue, else nothing. The name here is 28px, so the badge is
            20 (the component default; profile uses 18 next to a 21px
            name, lists use 14). Only the PEER's badge: the local
            preview below is labelled "You" and never gets one. */}
        <h1
          className="text-white font-semibold text-center tracking-tight flex items-center justify-center gap-2"
          style={{ fontSize: 28, lineHeight: 1.2 }}
        >
          <span>{otherUserName}</span>
          {(otherUserVerified || otherUserBusinessVerified) && (
            <VerifiedBadge
              size={20}
              variant={otherUserBusinessVerified ? "gold" : "blue"}
              className="flex-shrink-0"
            />
          )}
        </h1>
        {showStatus && (
          <p className="text-white/75 text-body mt-2 text-center flex items-center justify-center gap-2">
            {reconnecting && (
              <span
                aria-hidden
                className="inline-block w-4 h-4 rounded-full border-2 border-white/30 border-t-white animate-spin"
              />
            )}
            {error ?? statusLabel}
          </p>
        )}
        {isVideo && isActive && !remoteStream && (
          <p className="text-white/50 text-body mt-3">Waiting for video…</p>
        )}
      </div>

      {/* Local preview — flat dark frame, no glass, no glow. */}
      {isVideo && (
        <div
          className="absolute top-6 right-5 z-20 w-24 h-32 rounded-[20px] overflow-hidden"
          style={{ top: "max(24px, env(safe-area-inset-top, 0px))", background: "#1C1C1E" }}
        >
          {cameraOff || !localStream ? (
            <div className="w-full h-full flex flex-col items-center justify-center gap-1.5 px-2">
              <Avatar name="You" src={null} size={40} />
              <span className="text-white/80 text-caption font-medium text-center">Camera off</span>
            </div>
          ) : (
            <video ref={localVideoRef} autoPlay playsInline muted className="w-full h-full object-cover" />
          )}
        </div>
      )}

      <div className="flex-1" />

      {/* Controls sit in one row on the background — no frosted bar,
          no card, no glow. Instagram puts mute, video, speaker and
          the red end button in a single bottom row; the person is the
          content, the buttons just sit under them. */}
      <div
        className="relative z-10 px-4 pt-5"
        style={{ paddingBottom: "max(20px, env(safe-area-inset-bottom, 0px))" }}
      >
        {isRinging && phase === "incoming-ringing" ? (
          <div className="flex items-center justify-center gap-20 pb-1">
            <button onClick={onDecline} className="flex flex-col items-center gap-2.5 active:scale-95 transition-transform duration-200" aria-label="Decline call">
              <div
                className="w-[72px] h-[72px] rounded-full flex items-center justify-center"
                style={{ background: "#FF3B30" }}
              >
                <PhoneOff size={22} color="white" strokeWidth={2} />
              </div>
              <span className="text-white text-caption font-medium">Decline</span>
            </button>
            <button onClick={onAccept} className="flex flex-col items-center gap-2.5 active:scale-95 transition-transform duration-200" aria-label="Accept call">
              <div
                className="w-[72px] h-[72px] rounded-full flex items-center justify-center"
                style={{ background: "#007AFF" }}
              >
                <Phone size={22} color="white" strokeWidth={2} />
              </div>
              <span className="text-white text-caption font-medium">Accept</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-center gap-2.5">
            <CallControlButton active={muted} onClick={onToggleMute} icon={muted ? MicOff : Mic} label={muted ? "Unmute" : "Mute"} />
            {isVideo && (
              <CallControlButton active={cameraOff} onClick={onToggleCamera} icon={cameraOff ? VideoOff : Video} label="Camera" />
            )}
            {isVideo && (
              <CallControlButton active={false} onClick={onSwitchCamera} icon={SwitchCamera} label="Flip" />
            )}
            <CallControlButton active={speakerOn} onClick={onToggleSpeaker} icon={speakerOn ? Volume2 : VolumeX} label="Speaker" />
            <button onClick={onHangUp} aria-label="End call" className="flex flex-col items-center gap-2 active:scale-95 transition-transform duration-200">
              <div className="w-14 h-14 rounded-full flex items-center justify-center" style={{ background: "#FF3B30" }}>
                <PhoneOff size={22} color="white" strokeWidth={2} />
              </div>
              <span className="text-white text-caption font-medium">End</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function CallControlButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: import("lucide-react").LucideIcon;
  label: string;
}) {
  return (
    <button onClick={onClick} className="flex flex-col items-center gap-2 active:scale-95 transition-transform duration-200" aria-label={label}>
      <div
        className="w-14 h-14 rounded-full flex items-center justify-center"
        style={
          active
            ? { background: "white" }
            : { background: "rgba(255,255,255,0.16)" }
        }
      >
        <Icon size={22} color={active ? "#1D1D1F" : "white"} strokeWidth={1.8} />
      </div>
      <span className="text-white text-caption font-medium">{label}</span>
    </button>
  );
}
