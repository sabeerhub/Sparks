/**
 * services/spark-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * All Spark Request operations. Spark Requests are the connection-request
 * gate that must be accepted before two users can chat.
 */

import { createClient } from "@/lib/supabase";
import type { SparkRequest, SparkRequestWithProfile, Profile } from "@/types";
import { PUBLIC_PROFILE_COLUMNS, PUBLIC_PROFILES_VIEW } from "@/types";
import { triggerPush } from "@/services/push-service";

const supabase = createClient();

export async function getSparkStatus(otherUserId: string): Promise<SparkRequest | null> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data } = await (supabase.from("spark_requests") as any)
    .select("*")
    .or(`and(sender_id.eq.${user.id},receiver_id.eq.${otherUserId}),and(sender_id.eq.${otherUserId},receiver_id.eq.${user.id})`)
    .maybeSingle();

  return data as SparkRequest | null;
}

export async function getIncomingRequests(): Promise<SparkRequestWithProfile[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: requests, error } = await (supabase.from("spark_requests") as any)
    .select("*")
    .eq("receiver_id", user.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error || !requests?.length) return [];

  const senderIds = (requests as SparkRequest[]).map((r) => r.sender_id);

  // Senders' profiles: public columns only, never select("*")
  // (migration 0012, T3). Through the profiles_public view
  // (migration 0063, F6) — the profiles table is owner-only now.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profiles } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
    .select(PUBLIC_PROFILE_COLUMNS)
    .in("id", senderIds);

  const profileMap = new Map<string, Profile>();
  (profiles ?? []).forEach((p: Profile) => profileMap.set(p.id, p));

  return (requests as SparkRequest[])
    .map((r): SparkRequestWithProfile | null => {
      const profile = profileMap.get(r.sender_id);
      if (!profile) return null;
      return { ...r, profile, direction: "incoming" };
    })
    .filter((r): r is SparkRequestWithProfile => r !== null);
}

export async function getOutgoingRequests(): Promise<SparkRequestWithProfile[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: requests, error } = await (supabase.from("spark_requests") as any)
    .select("*")
    .eq("sender_id", user.id)
    .eq("status", "pending")
    .order("created_at", { ascending: false });

  if (error || !requests?.length) return [];

  const receiverIds = (requests as SparkRequest[]).map((r) => r.receiver_id);

  // Receivers' profiles: public columns only, never select("*")
  // (migration 0012, T3). Through the profiles_public view
  // (migration 0063, F6) — the profiles table is owner-only now.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profiles } = await (supabase.from(PUBLIC_PROFILES_VIEW) as any)
    .select(PUBLIC_PROFILE_COLUMNS)
    .in("id", receiverIds);

  const profileMap = new Map<string, Profile>();
  (profiles ?? []).forEach((p: Profile) => profileMap.set(p.id, p));

  return (requests as SparkRequest[])
    .map((r): SparkRequestWithProfile | null => {
      const profile = profileMap.get(r.receiver_id);
      if (!profile) return null;
      return { ...r, profile, direction: "outgoing" };
    })
    .filter((r): r is SparkRequestWithProfile => r !== null);
}

export async function sendSparkRequest(
  receiverId: string,
  message?: string
): Promise<SparkRequest> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("send_spark_request", {
    p_receiver_id: receiverId,
    p_message: message ?? null,
  });
  if (error) throw error;

  // Wave J (T11 follow-up, migration 0025): send_spark_request no
  // longer raises on refusal — it returns a jsonb envelope { ok,
  // request | error_code, message } so the transaction commits and
  // the security_events row written before the refusal persists. A
  // refusal is re-thrown here with the same message the UI already
  // handled when the RPC raised.
  const envelope = data as { ok?: boolean; request?: SparkRequest; message?: string } | null;
  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    throw new Error(envelope.message ?? "Couldn't send request. Please try again.");
  }
  if (envelope && typeof envelope === "object" && envelope.ok === true && envelope.request) {
    const request = envelope.request as SparkRequest;
    // The receiver's phone should pop a notification even if Sparks
    // is closed. Fire-and-forget: the server verifies this request.
    triggerPush({ kind: "spark_request", requestId: request.id });
    return request;
  }
  // Pre-0025 server: the RPC returned the request row directly.
  const request = data as SparkRequest;
  triggerPush({ kind: "spark_request", requestId: request.id });
  return request;
}

export async function respondToSparkRequest(
  requestId: string,
  accept: boolean
): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("respond_to_spark_request", {
    p_request_id: requestId,
    p_accept: accept,
  });
  if (error) throw error;
  const chatId = data as string | null;
  if (accept && chatId) {
    // The original sender's phone should pop a notification even if
    // Sparks is closed. Fire-and-forget: the server verifies the accept.
    triggerPush({ kind: "spark_accepted", requestId, chatId });
  }
  return chatId;
}

export async function hasAcceptedSpark(otherUserId: string): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("has_accepted_spark", {
    p_other_user_id: otherUserId,
  });
  if (error) return false;
  return data === true;
}
