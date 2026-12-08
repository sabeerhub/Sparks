/**
 * hooks/useCall.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Orchestrates the full call lifecycle as a state machine:
 *
 *   idle -> outgoing-ringing -> connecting -> active -> ended
 *   idle -> incoming-ringing -> connecting -> active -> ended
 *
 * Handshake to avoid a lost-offer race (Realtime broadcast channels don't
 * replay messages to late subscribers):
 *   1. Caller creates the call row, subscribes to the signaling channel,
 *      creates the peer connection, and waits. Getting the microphone is
 *      deliberately NOT on this critical path: a caller with no mic
 *      used to throw inside getLocalMedia before ever subscribing, so
 *      no offer was ever sent and the callee sat on "Connecting..."
 *      forever. Now the handshake starts first; if the mic then fails,
 *      the call is ended cleanly (the other side is told) and a plain
 *      error is shown.
 *   2. Callee sees the incoming call, taps Accept: gets local media,
 *      creates the peer connection, subscribes to the signaling channel,
 *      marks the call accepted in the DB, then broadcasts "ready".
 *   3. Caller (already listening) receives "ready", creates the SDP offer
 *      once local media is ready, and sends it. From here it's the
 *      standard offer/answer/ICE dance.
 *
 * Two safety nets so a call can never hang forever:
 *   - A connecting timeout (~25s): if the peer connection never reaches
 *     "connected", the call ends with a plain error on both sides.
 *   - No error is ever set before reset(): reset() wipes the error, so
 *     every failure path sets it AFTER reset (see resetWithError).
 *
 * Media never touches Supabase — only the SDP/ICE signaling messages do,
 * via the `call_signals` table (migration 0049): each message is a row
 * the server checks for call participation before writing, delivered
 * over a postgres_changes subscription. Once connected, audio/video
 * flows directly peer-to-peer, encrypted by WebRTC itself.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { createPeerConnection, getLocalMedia, stopMediaStream } from "@/lib/webrtc";
import { startRingtone, stopRingtone } from "@/lib/ringtone";
import { createClient } from "@/lib/supabase";
import { triggerPush } from "@/services/push-service";

const supabase = createClient();
import {
  initiateCall,
  acceptCall,
  declineCall,
  endCall,
  markCallMissed,
  subscribeToCallSignaling,
  subscribeToCallStatus,
  sendOffer,
  sendAnswer,
  sendIceCandidate,
  sendHangupSignal,
  sendReady,
  type CallType,
  type CallRow,
} from "@/services/call-service";

export type CallPhase = "idle" | "outgoing-ringing" | "incoming-ringing" | "connecting" | "active" | "ended";

const RING_TIMEOUT_MS = 45_000;

// Connecting timeout: once a side is waiting for the media path
// (caller got "ready", callee sent "ready"), the peer connection has
// ~25s to reach "connected". Offer/answer/ICE normally takes a second
// or two; if it never completes, the call ends with a plain error
// instead of sitting on "Connecting..." forever.
const CONNECT_TIMEOUT_MS = 25_000;

// Reconnect policy (v1.6.0): a mobile network wobble must never end a
// call by itself. 15s of grace with up to 3 ICE restarts a few seconds
// apart — the old 5s + one restart could not survive a real carrier
// network change, which is why calls ended by themselves after about
// a minute. Only when the grace truly runs out, still disconnected,
// does the call end.
const RECONNECT_GRACE_MS = 15_000;
const MAX_ICE_RESTARTS = 3;
const ICE_RESTART_INTERVAL_MS = 4_000;

interface IncomingCallInfo {
  call: CallRow;
  callerName: string;
  callerAvatar: string | null;
}

export function useCall() {
  const [phase, setPhase] = useState<CallPhase>("idle");
  const [callType, setCallType] = useState<CallType>("voice");
  const [callId, setCallId] = useState<string | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallInfo | null>(null);
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [muted, setMuted] = useState(false);
  const [cameraOff, setCameraOff] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(true);
  const [callDurationSec, setCallDurationSec] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const ringTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const durationIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const statusUnsubRef = useRef<(() => void) | null>(null);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceRestartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iceRestartCountRef = useRef(0);
  const ringEnabledRef = useRef(true);
  const connectingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Offer gating (caller side): the offer is only created once BOTH
  // the callee's "ready" arrived AND local media is ready. Creating
  // the offer before the tracks exist would leave the caller's audio
  // out of the negotiation, so a slow permission prompt defers the
  // offer instead of sending a track-less one.
  const readyReceivedRef = useRef(false);
  const offerSentRef = useRef(false);

  const cleanup = useCallback(() => {
    if (ringTimeoutRef.current) clearTimeout(ringTimeoutRef.current);
    if (connectingTimeoutRef.current) clearTimeout(connectingTimeoutRef.current);
    connectingTimeoutRef.current = null;
    readyReceivedRef.current = false;
    offerSentRef.current = false;
    if (durationIntervalRef.current) clearInterval(durationIntervalRef.current);
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    if (iceRestartTimerRef.current) clearTimeout(iceRestartTimerRef.current);
    iceRestartTimerRef.current = null;
    iceRestartCountRef.current = 0;
    stopRingtone();
    setReconnecting(false);
    statusUnsubRef.current?.();
    statusUnsubRef.current = null;

    pcRef.current?.close();
    pcRef.current = null;

    channelRef.current?.unsubscribe();
    channelRef.current = null;

    stopMediaStream(localStreamRef.current);
    localStreamRef.current = null;

    pendingIceRef.current = [];
    setLocalStream(null);
    setRemoteStream(null);
    setCallDurationSec(0);
    setMuted(false);
    setCameraOff(false);
  }, []);

  const reset = useCallback(() => {
    cleanup();
    setPhase("idle");
    setCallId(null);
    setIncomingCall(null);
    setError(null);
  }, [cleanup]);

  // reset() wipes the error (setError(null) above) — so an error must
  // ALWAYS be set after reset(), never before it. Every failure path
  // below uses this helper instead of calling setError + reset in
  // either order. This was the silent-vanish bug: the old catches did
  // setError(...) then reset(), and the user saw nothing.
  const resetWithError = useCallback((message: string) => {
    reset();
    setError(message);
  }, [reset]);

  // Dismiss a call error shown in the banner (CallProvider). The error
  // otherwise persists until the next call starts (startCall clears it)
  // — it must be dismissible so it never blocks the screen forever.
  const clearError = useCallback(() => setError(null), []);

  const clearConnectingTimeout = useCallback(() => {
    if (connectingTimeoutRef.current) clearTimeout(connectingTimeoutRef.current);
    connectingTimeoutRef.current = null;
  }, []);

  // End a call that never connected, with a plain error the user can
  // actually see. Guards: if the call already connected, or the call
  // was already torn down (pc gone — e.g. the user hung up while an
  // end was in flight), this is a no-op.
  const failConnecting = useCallback(async (callId: string) => {
    const pc = pcRef.current;
    if (!pc || pc.connectionState === "connected") return;
    clearConnectingTimeout();
    // Best effort — the call may already be over, in which case the
    // server refuses the update and nothing happens.
    try { await endCall(callId); } catch { /* already over */ }
    if (!pcRef.current) return;
    resetWithError("Couldn't connect — check your connection and try again.");
  }, [clearConnectingTimeout, resetWithError]);

  const startConnectingTimeout = useCallback((callId: string) => {
    clearConnectingTimeout();
    connectingTimeoutRef.current = setTimeout(() => {
      connectingTimeoutRef.current = null;
      void failConnecting(callId);
    }, CONNECT_TIMEOUT_MS);
  }, [clearConnectingTimeout, failConnecting]);

  // Caller side: create and send the SDP offer — but only once the
  // callee's "ready" has arrived AND local media is ready. Called
  // from onReady and again after getLocalMedia succeeds, so whichever
  // of the two lands last triggers the offer. A failure here is fatal
  // to the handshake: the call ends with a visible error instead of
  // hanging on "Connecting...".
  const maybeSendOffer = useCallback(async (callId: string) => {
    if (!readyReceivedRef.current || offerSentRef.current) return;
    const pc = pcRef.current;
    if (!pc || !localStreamRef.current) return;
    offerSentRef.current = true;
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await sendOffer(callId, offer);
    } catch (err) {
      console.error("[useCall] failed to create/send offer", err);
      void failConnecting(callId);
    }
  }, [failConnecting]);

  const setupPeerConnection = useCallback((callId: string) => {
    const pc = createPeerConnection();

    pc.onicecandidate = (event) => {
      // A refused/dropped candidate is logged, not silently swallowed —
      // but it never ends the call by itself: one lost candidate is
      // harmless (the peer connection keeps gathering others), and a
      // refusal is expected when the call already ended.
      if (event.candidate) {
        sendIceCandidate(callId, event.candidate.toJSON()).catch((err) =>
          console.error("[useCall] sendIceCandidate failed", err)
        );
      }
    };

    pc.ontrack = (event) => {
      if (event.streams[0]) setRemoteStream(event.streams[0]);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") {
        if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
        if (iceRestartTimerRef.current) clearTimeout(iceRestartTimerRef.current);
        iceRestartTimerRef.current = null;
        iceRestartCountRef.current = 0;
        // The media path is up — the connecting timeout no longer applies.
        clearConnectingTimeout();
        stopRingtone();
        setReconnecting(false);
        setPhase("active");
      } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
        // A brief network drop must never end a call by itself. Give it
        // the full 15s grace with up to 3 ICE restarts a few seconds
        // apart, and only end the call when the grace truly runs out
        // with the connection still down. The screen shows
        // "Reconnecting…" the whole time (see CallScreen) — never a
        // fake "connected" while the media path is down.
        if (reconnectTimerRef.current) return;
        setReconnecting(true);
        iceRestartCountRef.current = 0;

        // Fresh ICE candidates travel over the signaling channel — if
        // that channel dropped too, rejoin it so the restart can
        // actually get through. The Supabase socket normally rejoins
        // channels itself on reconnect; this is the belt-and-braces
        // check for a channel left closed/errored.
        const channel = channelRef.current;
        if (channel && (channel.state === "closed" || channel.state === "errored")) {
          try {
            channel.subscribe();
          } catch {
            // Socket rejoin still covers it; the grace timer decides.
          }
        }

        const tryRestart = () => {
          // Call already cleaned up, or recovered on its own — stop.
          if (pcRef.current !== pc || pc.connectionState === "connected") return;
          if (iceRestartCountRef.current >= MAX_ICE_RESTARTS) return;
          iceRestartCountRef.current += 1;
          try {
            pc.restartIce();
          } catch {
            // restartIce is best-effort; the grace timer still decides.
          }
          // Space the next try a few seconds out — a restart needs
          // time to gather fresh candidates before another one helps.
          iceRestartTimerRef.current = setTimeout(tryRestart, ICE_RESTART_INTERVAL_MS);
        };
        tryRestart();

        reconnectTimerRef.current = setTimeout(() => {
          reconnectTimerRef.current = null;
          if (iceRestartTimerRef.current) clearTimeout(iceRestartTimerRef.current);
          iceRestartTimerRef.current = null;
          if (pcRef.current?.connectionState !== "connected") {
            resetWithError("Call connection lost.");
          }
        }, RECONNECT_GRACE_MS);
      }
    };

    pcRef.current = pc;
    return pc;
  }, [reset, resetWithError, clearConnectingTimeout]);

  const startDurationTimer = useCallback(() => {
    durationIntervalRef.current = setInterval(() => {
      setCallDurationSec((s) => s + 1);
    }, 1000);
  }, []);

  const startCall = useCallback(async (calleeId: string, type: CallType) => {
    setError(null);
    setCallType(type);
    setPhase("outgoing-ringing");
    startRingtone();

    let call: CallRow | null = null;
    try {
      call = await initiateCall(calleeId, type);
      setCallId(call.id);
      const callId = call.id;

      // The callee's phone should pop a notification even if Sparks
      // is closed — the ring only reaches them if the app is open.
      // Fire-and-forget: the server verifies this call before sending.
      triggerPush({ kind: "call", callId: call.id, calleeId });

      // 1. Signalling + peer connection FIRST. The old order asked for
      // the microphone here, and a caller with no mic threw before
      // ever subscribing — so no offer was ever sent and the callee
      // sat on "Connecting..." forever. The handshake must start even
      // if the mic is missing.
      const channel = await subscribeToCallSignaling(callId, {
        onAnswer: async (sdp) => {
          const pc = pcRef.current;
          if (!pc) return;
          try {
            await pc.setRemoteDescription(sdp);
            for (const c of pendingIceRef.current) {
              try { await pc.addIceCandidate(c); } catch (e) {
                console.error("[useCall] dropping pending ICE candidate", e);
              }
            }
            pendingIceRef.current = [];
          } catch (err) {
            console.error("[useCall] failed to apply answer", err);
            void failConnecting(callId);
          }
        },
        onIceCandidate: async (candidate) => {
          const pc = pcRef.current;
          if (!pc) return;
          if (pc.remoteDescription) {
            try { await pc.addIceCandidate(candidate); } catch (e) {
              console.error("[useCall] dropping ICE candidate", e);
            }
          } else pendingIceRef.current.push(candidate);
        },
        onReady: async () => {
          const pc = pcRef.current;
          if (!pc) return;
          // The callee has answered — the "no answer" timeout no
          // longer applies.
          if (ringTimeoutRef.current) {
            clearTimeout(ringTimeoutRef.current);
            ringTimeoutRef.current = null;
          }
          readyReceivedRef.current = true;
          stopRingtone();
          setPhase("connecting");
          startConnectingTimeout(callId);
          // The offer goes out now if media is ready, or as soon as
          // it is (see maybeSendOffer).
          await maybeSendOffer(callId);
        },
        onHangup: () => reset(),
      });
      channelRef.current = channel;

      const pc = setupPeerConnection(callId);

      statusUnsubRef.current = subscribeToCallStatus(callId, (updated) => {
        if (updated.status === "declined") resetWithError("Call declined.");
        if (updated.status === "ended") reset();
      });

      ringTimeoutRef.current = setTimeout(() => {
        void (async () => {
          await markCallMissed(callId);
          resetWithError("No answer.");
        })();
      }, RING_TIMEOUT_MS);

      // 2. Microphone — best-effort, NOT on the critical path. If it
      // fails, end the call on the server so the other side is not
      // left ringing, and show a plain error instead of vanishing.
      try {
        const stream = await getLocalMedia(type);
        localStreamRef.current = stream;
        setLocalStream(stream);
        stream.getTracks().forEach((track) => pc.addTrack(track, stream));
        // The callee may already have answered while the permission
        // prompt was open — if so, send the offer now.
        await maybeSendOffer(callId);
      } catch (mediaErr) {
        console.error("[useCall] getLocalMedia failed in startCall — ending the call", mediaErr);
        try { await endCall(callId); } catch { /* best effort */ }
        resetWithError("Couldn't start call — no microphone found.");
        return;
      }
    } catch (err) {
      // Setup itself failed (initiateCall / subscribe / peer
      // connection). If a call row was already created, end it so the
      // other side is not left ringing, then show the error.
      // Show the REAL reason, not a generic mic message: a server
      // refusal (rate limit, no Spark, blocked) throws its plain-words
      // message from initiateCall/authorize, and the user needs to see
      // that reason — "check microphone/camera permissions" would be
      // wrong and misleading when the real cause is the rate limit.
      // The old hardcoded message hid the real cause and, combined
      // with the call screen vanishing on idle, the user saw the call
      // end with no explanation at all ("getting back soon, no
      // ringing"). The error is now surfaced by the CallProvider
      // banner, so the message here must be the true one.
      console.error("[useCall] startCall failed", err);
      if (call) {
        try { await endCall(call.id); } catch { /* best effort */ }
      }
      const message =
        err instanceof Error && err.message
          ? err.message
          : "Couldn't start call — check microphone/camera permissions.";
      resetWithError(message);
    }
  }, [reset, setupPeerConnection, maybeSendOffer, startConnectingTimeout, failConnecting, resetWithError]);

  const setIncoming = useCallback((call: CallRow, callerName: string, callerAvatar: string | null) => {
    setIncomingCall({ call, callerName, callerAvatar });
    setCallType(call.call_type);
    setCallId(call.id);
    setPhase("incoming-ringing");
    // The Voice/Video call notification toggles in Settings are real: the
    // ringtone only sounds if the user has that call type's notifications
    // on. The call screen itself still shows, so a silenced call is never
    // missed silently — it is visible, just quiet.
    void (async () => {
      try {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) {
          startRingtone();
          return;
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const { data } = await (supabase.from("profiles") as any)
          .select("notify_voice_calls, notify_video_calls")
          .eq("id", user.id)
          .maybeSingle();
        const row = data as { notify_voice_calls?: boolean; notify_video_calls?: boolean } | null;
        const enabled =
          call.call_type === "video" ? row?.notify_video_calls !== false : row?.notify_voice_calls !== false;
        ringEnabledRef.current = enabled;
        if (enabled) startRingtone();
      } catch {
        startRingtone();
      }
    })();

    ringTimeoutRef.current = setTimeout(() => { reset(); }, RING_TIMEOUT_MS);
  }, [reset]);

  const acceptIncoming = useCallback(async () => {
    if (!incomingCall) return;
    if (ringTimeoutRef.current) clearTimeout(ringTimeoutRef.current);
    stopRingtone();
    setPhase("connecting");

    // Tracks whether the DB row was accepted: a failure before that
    // point is a decline (so the caller hears "Call declined" instead
    // of ringing into the void); a failure after it is an end.
    // Media stays first here on purpose: the offer cannot arrive
    // before we send "ready" (which happens after subscribing below),
    // so the tracks are always added before any answer is created —
    // no renegotiation race.
    let accepted = false;
    try {
      const stream = await getLocalMedia(incomingCall.call.call_type);
      localStreamRef.current = stream;
      setLocalStream(stream);

      const channel = await subscribeToCallSignaling(incomingCall.call.id, {
        onOffer: async (sdp) => {
          const pc = pcRef.current;
          if (!pc) return;
          try {
            await pc.setRemoteDescription(sdp);
            for (const c of pendingIceRef.current) {
              try { await pc.addIceCandidate(c); } catch (e) {
                console.error("[useCall] dropping pending ICE candidate", e);
              }
            }
            pendingIceRef.current = [];
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            await sendAnswer(incomingCall.call.id, answer);
          } catch (err) {
            console.error("[useCall] failed to answer offer", err);
            void failConnecting(incomingCall.call.id);
          }
        },
        onIceCandidate: async (candidate) => {
          const pc = pcRef.current;
          if (!pc) return;
          if (pc.remoteDescription) {
            try { await pc.addIceCandidate(candidate); } catch (e) {
              console.error("[useCall] dropping ICE candidate", e);
            }
          } else pendingIceRef.current.push(candidate);
        },
        onHangup: () => reset(),
      });
      channelRef.current = channel;

      const pc = setupPeerConnection(incomingCall.call.id);
      stream.getTracks().forEach((track) => pc.addTrack(track, stream));

      await acceptCall(incomingCall.call.id);
      accepted = true;
      // The caller now has ~25s to get the offer/answer/ICE exchange
      // done — if the offer never arrives, the call ends with a plain
      // error instead of sitting on "Connecting..." forever.
      startConnectingTimeout(incomingCall.call.id);
      try {
        await sendReady(incomingCall.call.id);
      } catch (err) {
        // The caller will never get the ready signal, so the offer
        // will never come — fail loudly instead of hanging.
        console.error("[useCall] sendReady failed", err);
        throw err;
      }

      statusUnsubRef.current = subscribeToCallStatus(incomingCall.call.id, (updated) => {
        if (updated.status === "ended") reset();
      });
    } catch (err) {
      console.error("[useCall] acceptIncoming failed", err);
      // Tell the other side too: decline if we never accepted the
      // row (they are still ringing), end if we did.
      try {
        if (accepted) await endCall(incomingCall.call.id);
        else await declineCall(incomingCall.call.id);
      } catch { /* best effort — the call may already be over */ }
      resetWithError(
        accepted
          ? "Couldn't connect — check your connection and try again."
          : "Couldn't join call — check microphone/camera permissions."
      );
    }
  }, [incomingCall, reset, setupPeerConnection, startConnectingTimeout, failConnecting, resetWithError]);

  const declineIncoming = useCallback(async () => {
    if (!incomingCall) return;
    await declineCall(incomingCall.call.id);
    reset();
  }, [incomingCall, reset]);

  const hangUp = useCallback(async () => {
    // Best-effort: the hangup signal is a courtesy to the other side;
    // endCall is the authoritative end. If the signal is refused
    // (call already over), the call still ends below.
    if (callId) sendHangupSignal(callId).catch(() => undefined);
    if (callId) await endCall(callId);
    reset();
  }, [callId, reset]);

  const toggleMute = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !muted;
    stream.getAudioTracks().forEach((t) => { t.enabled = !next; });
    setMuted(next);
  }, [muted]);

  const toggleCamera = useCallback(() => {
    const stream = localStreamRef.current;
    if (!stream) return;
    const next = !cameraOff;
    stream.getVideoTracks().forEach((t) => { t.enabled = !next; });
    setCameraOff(next);
  }, [cameraOff]);

  const switchCamera = useCallback(async () => {
    const stream = localStreamRef.current;
    const pc = pcRef.current;
    if (!stream || !pc) return;
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return;

    const currentFacing = videoTrack.getSettings().facingMode;
    const nextFacing = currentFacing === "user" ? "environment" : "user";

    try {
      const newStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: nextFacing },
        audio: false,
      });
      const newTrack = newStream.getVideoTracks()[0];
      const sender = pc.getSenders().find((s) => s.track?.kind === "video");
      if (newTrack) await sender?.replaceTrack(newTrack);

      videoTrack.stop();
      stream.removeTrack(videoTrack);
      if (newTrack) stream.addTrack(newTrack);
      setLocalStream(new MediaStream(stream.getTracks()));
    } catch {
      // Device may not have a second camera — silently keep current one.
    }
  }, []);

  /**
   * Speaker toggle — honest limit: browsers expose NO API to route audio
   * to the earpiece vs the loudspeaker. What this toggle really does is
   * switch the remote audio volume between loudspeaker level (1.0) and
   * earpiece level (0.35); CallScreen applies it to the remote audio /
   * video element. It is labelled "Speaker" and never claims hardware
   * routing it cannot do.
   */
  const toggleSpeaker = useCallback(() => {
    setSpeakerOn((s) => !s);
  }, []);

  useEffect(() => {
    if (phase === "active" && !durationIntervalRef.current) startDurationTimer();
  }, [phase, startDurationTimer]);

  useEffect(() => () => cleanup(), [cleanup]);

  return {
    phase,
    callType,
    incomingCall,
    localStream,
    remoteStream,
    muted,
    cameraOff,
    speakerOn,
    callDurationSec,
    error,
    reconnecting,
    startCall,
    setIncoming,
    acceptIncoming,
    declineIncoming,
    hangUp,
    toggleMute,
    toggleCamera,
    switchCamera,
    toggleSpeaker,
    clearError,
  };
}
