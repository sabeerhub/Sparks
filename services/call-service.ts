/**
 * services/call-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Two responsibilities, deliberately kept in one file since they're tightly
 * coupled to the same call lifecycle:
 *
 * 1. Call row CRUD — persisted state (ringing/accepted/declined/missed/
 *    ended) in the `calls` table, so history and missed-call notifications
 *    work (via a Postgres trigger — see migration).
 *
 * 2. WebRTC signaling — offer/answer/ICE candidates relayed through the
 *    `call_signals` table (migration 0049) and delivered over a
 *    postgres_changes subscription. Each message is one row, readable
 *    only by the call's two participants (RLS), and sent only through
 *    the `send_call_signal` RPC, which checks participation from the
 *    `calls` row before writing. Actual audio/video never touches
 *    Supabase at all — that flows peer-to-peer once WebRTC
 *    negotiation completes.
 */

import { createClient } from "@/lib/supabase";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { PUBLIC_PROFILES_VIEW } from "@/types";

const supabase = createClient();

export type CallType = "voice" | "video";
export type CallStatus = "ringing" | "accepted" | "declined" | "missed" | "ended";

export interface CallRow {
  id: string;
  caller_id: string;
  callee_id: string;
  call_type: CallType;
  status: CallStatus;
  started_at: string;
  answered_at: string | null;
  ended_at: string | null;
}

export interface CallHistoryItem extends CallRow {
  otherUserId: string;
  otherUserName: string;
  otherUserAvatar: string | null;
  otherUserVerified: boolean;
  otherUserBusinessVerified: boolean;
  isOutgoing: boolean;
}

// ─── Call row lifecycle ─────────────────────────────────────────────────────

export async function initiateCall(calleeId: string, callType: CallType): Promise<CallRow> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error("Not authenticated");

  // Calls are created ONLY through the start_call RPC (migration 0009):
  // it checks the callee has not blocked the caller, an accepted Spark
  // exists, and the per-user rate limit — then inserts the row as
  // 'ringing'. Direct client inserts are no longer possible (the
  // calls_insert_caller_self policy was dropped), so a tampered client
  // cannot ring a stranger or a user who blocked them.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("start_call", {
    p_callee_id: calleeId,
    p_call_type: callType,
  });

  if (error) throw error;

  // Wave J (T11 follow-up, migration 0025): start_call no longer raises
  // on refusal — it returns a jsonb envelope { ok, call | error_code,
  // message } so the transaction commits and the security_events row
  // written before the refusal persists. A refusal is re-thrown here
  // with the same message the UI already handled when the RPC raised.
  // Transport errors (network, etc.) still surface via `error` above.
  const envelope = data as { ok?: boolean; call?: CallRow; message?: string } | null;
  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    throw new Error(envelope.message ?? "Unable to start call");
  }
  if (envelope && typeof envelope === "object" && envelope.ok === true && envelope.call) {
    return envelope.call as CallRow;
  }
  // Pre-0025 server: the RPC returned the call row directly.
  return data as CallRow;
}

export async function acceptCall(callId: string): Promise<void> {
  // Status only — the state-machine trigger (migration 0010) stamps
  // answered_at server-side and rejects the update unless the caller
  // is the callee and the call is still ringing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("calls") as any)
    .update({ status: "accepted" })
    .eq("id", callId);
}

export async function declineCall(callId: string): Promise<void> {
  // Status only — the trigger stamps ended_at server-side and rejects
  // the update unless the caller is the callee and the call is ringing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("calls") as any)
    .update({ status: "declined" })
    .eq("id", callId);
}

export async function markCallMissed(callId: string): Promise<void> {
  // Status only — the trigger stamps ended_at server-side and rejects
  // the update unless the caller is the call's caller (only the
  // caller's ring timeout marks a call missed) and it is ringing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("calls") as any)
    .update({ status: "missed" })
    .eq("id", callId);
}

export async function endCall(callId: string): Promise<void> {
  // Status only — the trigger stamps ended_at server-side and rejects
  // the update unless the caller is a participant and the call is
  // ringing or accepted.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabase.from("calls") as any)
    .update({ status: "ended" })
    .eq("id", callId);
}

/** Listens for a new incoming call (INSERT where I'm the callee, still ringing). */
export function subscribeToIncomingCalls(
  userId: string,
  onIncoming: (call: CallRow) => void
): () => void {
  const channel = supabase
    .channel(`incoming-calls:${userId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "calls", filter: `callee_id=eq.${userId}` },
      (payload) => {
        const row = payload.new as CallRow;
        if (row.status === "ringing") onIncoming(row);
      }
    )
    .subscribe();

  return () => { supabase.removeChannel(channel); };
}

/** Listens for status changes on a specific call (e.g. callee declined, or caller hung up). */
export function subscribeToCallStatus(
  callId: string,
  onChange: (call: CallRow) => void
): () => void {
  const channel = supabase
    .channel(`call-status:${callId}`)
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "calls", filter: `id=eq.${callId}` },
      (payload) => onChange(payload.new as CallRow)
    )
    .subscribe();

  return () => { supabase.removeChannel(channel); };
}

export async function fetchCallHistory(limit = 50): Promise<CallHistoryItem[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: calls, error } = await (supabase.from("calls") as any)
    .select("*")
    .or(`caller_id.eq.${user.id},callee_id.eq.${user.id}`)
    .order("started_at", { ascending: false })
    .limit(limit);

  if (error || !calls?.length) return [];

  const otherIds = [...new Set((calls as CallRow[]).map((c) =>
    c.caller_id === user.id ? c.callee_id : c.caller_id
  ))];

  // The other side of each call: public columns only, read through
  // the profiles_public view (migration 0063, F6) — the profiles
  // table itself is owner-only for SELECT now.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profiles } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
    .select("id, full_name, avatar_url, is_verified, is_business_verified")
    .in("id", otherIds);

  const profileById = new Map<string, { full_name: string; avatar_url: string | null; is_verified: boolean; is_business_verified: boolean }>();
  (profiles ?? []).forEach((p: { id: string; full_name: string; avatar_url: string | null; is_verified: boolean; is_business_verified: boolean }) =>
    profileById.set(p.id, p)
  );

  return (calls as CallRow[]).map((c) => {
    const isOutgoing = c.caller_id === user.id;
    const otherUserId = isOutgoing ? c.callee_id : c.caller_id;
    const otherProfile = profileById.get(otherUserId);
    return {
      ...c,
      otherUserId,
      otherUserName: otherProfile?.full_name ?? "Unknown",
      otherUserAvatar: otherProfile?.avatar_url ?? null,
      otherUserVerified: otherProfile?.is_verified === true,
      otherUserBusinessVerified: otherProfile?.is_business_verified === true,
      isOutgoing,
    };
  });
}

// ─── WebRTC signaling (call_signals table + postgres_changes) ──────────────
//
// T7 (migration 0049, 2026-12-07): signaling used to travel over a
// Realtime BROADCAST channel named `call-signal:<callId>`. Broadcast
// has no membership check — anyone who learned the id could join,
// listen, and inject. The owner ruled that UUID secrecy is NOT
// protection, so signaling now goes through the `call_signals` table
// instead, and the database is the gate, exactly as it is for
// messages:
//   - READ: the table's RLS SELECT policy allows only the call's two
//     participants, and Realtime applies that policy to the
//     postgres_changes subscription below — a non-participant who
//     subscribes anyway receives zero rows.
//   - JOIN: the client calls `authorize_call_signaling` first. The
//     RPC checks participation from the `calls` row and returns a
//     refusal envelope (logged server-side) for a stranger. A
//     tampered client that skips this call still receives nothing,
//     because the subscription itself is RLS-filtered.
//   - SEND: the `send_call_signal` RPC checks participation, call
//     status, event, payload size, and a per-sender rate limit, and
//     logs refusals to security_events. Direct inserts are blocked
//     by the RLS INSERT policy as a backstop.
// Rows are deleted when the call ends (trigger) and pruned after 1
// hour (cron). Nothing about the call id is ever logged — the id is
// still a secret by hygiene, but it is no longer the protection.
// The sender also receives its own rows (postgres_changes has no
// `self: false` equivalent), so rows from the current user are
// ignored below.

export interface CallSignalRow {
  id: string;
  call_id: string;
  sender_id: string;
  event: "offer" | "answer" | "ice-candidate" | "ready" | "hangup";
  payload: Record<string, unknown>;
  created_at: string;
}

export interface SignalingHandlers {
  onOffer?: (sdp: RTCSessionDescriptionInit) => void;
  onAnswer?: (sdp: RTCSessionDescriptionInit) => void;
  onIceCandidate?: (candidate: RTCIceCandidateInit) => void;
  onHangup?: () => void;
  onReady?: () => void;
}

export async function subscribeToCallSignaling(callId: string, handlers: SignalingHandlers): Promise<RealtimeChannel> {
  // Join gate first: a non-participant is refused here, before any
  // channel exists, and the refusal is logged server-side. Throws
  // with the plain-words message; callers (hooks/useCall) treat it
  // like any other call-setup failure.
  const { data: authData, error: authError } = await (supabase as any).rpc(
    "authorize_call_signaling",
    { p_call_id: callId },
  );
  const envelope = authData as { ok?: boolean; message?: string } | null;
  if (authError) throw authError;
  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    throw new Error(envelope.message ?? "You cannot join this call");
  }

  const { data: { user } } = await supabase.auth.getUser();
  // The authorize call above already required a session, so this
  // cannot realistically be null — but without an id the own-row
  // filter below cannot work, and processing your own offer as an
  // incoming one would break the peer connection. Fail closed.
  if (!user) throw new Error("Not authenticated");
  const myId = user.id;

  const channel = supabase
    .channel(`call-signals:${callId}`)
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "call_signals", filter: `call_id=eq.${callId}` },
      (payload) => {
        const row = payload.new as CallSignalRow;
        // Own rows come back too — ignore them.
        if (myId && row.sender_id === myId) return;
        if (row.event === "offer" && handlers.onOffer) {
          handlers.onOffer((row.payload as { sdp: RTCSessionDescriptionInit }).sdp);
        } else if (row.event === "answer" && handlers.onAnswer) {
          handlers.onAnswer((row.payload as { sdp: RTCSessionDescriptionInit }).sdp);
        } else if (row.event === "ice-candidate" && handlers.onIceCandidate) {
          handlers.onIceCandidate((row.payload as { candidate: RTCIceCandidateInit }).candidate);
        } else if (row.event === "ready" && handlers.onReady) {
          handlers.onReady();
        } else if (row.event === "hangup" && handlers.onHangup) {
          handlers.onHangup();
        }
      }
    )
    .subscribe();

  return channel;
}

/** Sends one signaling message through the server-checked RPC. Throws on refusal. */
async function sendSignal(callId: string, event: CallSignalRow["event"], payload: Record<string, unknown>): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("send_call_signal", {
    p_call_id: callId,
    p_event: event,
    p_payload: payload,
  });
  if (error) throw error;
  const envelope = data as { ok?: boolean; message?: string } | null;
  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    throw new Error(envelope.message ?? "Unable to send signal");
  }
}

export async function sendOffer(callId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
  await sendSignal(callId, "offer", { sdp });
}
export async function sendAnswer(callId: string, sdp: RTCSessionDescriptionInit): Promise<void> {
  await sendSignal(callId, "answer", { sdp });
}
export async function sendIceCandidate(callId: string, candidate: RTCIceCandidateInit): Promise<void> {
  await sendSignal(callId, "ice-candidate", { candidate });
}
export async function sendReady(callId: string): Promise<void> {
  await sendSignal(callId, "ready", {});
}

export async function sendHangupSignal(callId: string): Promise<void> {
  await sendSignal(callId, "hangup", {});
}
