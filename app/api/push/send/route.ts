/**
 * app/api/push/send/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Sends ONE web push to the other side of an action the caller just
 * performed (a message, a call, a Spark Request sent/accepted).
 *
 * How it stays safe — read this before touching it:
 *   1. The caller must be signed in (session cookies). The route only
 *      ever pushes to the OTHER side of the caller's own action.
 *   2. The route verifies the action from the database with a
 *      service-role client: the message/call/request must exist, must
 *      have been made by the caller, and must be less than 2 minutes
 *      old. A tampered client cannot push strangers — there is no
 *      action to verify, so the route refuses with 403.
 *   3. The title and body are composed HERE, from the verified rows —
 *      never from the request body. The client only passes ids.
 *   4. The recipient's own rules are respected, mirroring the
 *      in-app notification triggers: muted chats stay silent, blocked
 *      senders never notify, and the recipient's notify_* toggles in
 *      Settings are honoured (message / Spark request / accepted /
 *      voice / video).
 *   5. At-most-once: push_deliveries has a unique (recipient, kind,
 *      ref) key. The route inserts first; if the row already exists
 *      (a replayed or retried trigger), nothing is sent again.
 *   6. Dead subscriptions are deleted: a 404/410 from the push
 *      service means the user removed the app or turned notifications
 *      off, so the row is deleted at once instead of retried forever.
 *
 * Node.js runtime (NOT Edge): web-push needs Node's crypto for
 * aes128gcm payload encryption. VAPID keys come from env at runtime;
 * the private key is server-only and never in the repo.
 */

import { NextResponse, type NextRequest } from "next/server";
import { setVapidDetails, sendNotification } from "web-push";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PushKind = "message" | "call" | "spark_request" | "spark_accepted";

interface PushBody {
  kind?: PushKind;
  chatId?: string;
  messageId?: string;
  callId?: string;
  calleeId?: string;
  requestId?: string;
}

const RECENT_MS = 120_000;

const VAPID_PUBLIC_KEY_FALLBACK =
  "BHdKtJ7UR0JA3hMecTy6XADOpjOmKHGzhU17shb-hyq2wG_JRmPVR24fFw7FwpMOnO81-OLCyT7pzZdK9YFx9v4";

function isUuid(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  );
}

export async function POST(request: NextRequest) {
  // ─── 1. Who is calling? ──────────────────────────────────────────────
  let callerId: string;
  try {
    const authClient = createServerSupabaseClient();
    const {
      data: { user },
    } = await authClient.auth.getUser();
    if (!user) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
    callerId = user.id;
  } catch {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  let body: PushBody;
  try {
    body = (await request.json()) as PushBody;
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (
    !body ||
    (body.kind !== "message" &&
      body.kind !== "call" &&
      body.kind !== "spark_request" &&
      body.kind !== "spark_accepted")
  ) {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  const kind = body.kind;

  // ─── 2. Server config — fail closed. ──────────────────────────────────
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const vapidPublic = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ?? VAPID_PUBLIC_KEY_FALLBACK;
  const vapidPrivate = process.env.VAPID_PRIVATE_KEY;
  const vapidSubject = process.env.VAPID_SUBJECT ?? "mailto:mustaphaabdulsalam1666@gmail.com";
  if (!url || !serviceKey || !vapidPrivate) {
    return NextResponse.json({ error: "Push is not configured" }, { status: 500 });
  }

  const admin = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const sinceMs = Date.now() - RECENT_MS;
  // Numeric comparison on purpose: ISO strings from Postgres carry a
  // "+00:00" suffix while toISOString() ends in "Z", so string
  // comparison would be wrong at the boundary.
  const isRecent = (iso: string | null | undefined): boolean =>
    !!iso && new Date(iso).getTime() >= sinceMs;
  const forbidden = () => NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const skipped = (reason: string) => NextResponse.json({ ok: true, sent: 0, skipped: reason });

  // ─── 3. Verify the action, find the recipient, compose the push. ──────
  // Title/body/url are built here from verified rows — never from the
  // request body.
  let recipientId: string | null = null;
  let title = "Sparks";
  let bodyText = "";
  let pushUrl = "/chats";
  let tag = "";
  let refId: string | null = null;
  let prefOff = false;

  // The caller's display name, used as the title for message/call pushes.
  const callerName = async (): Promise<string> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (admin.from("profiles") as any)
      .select("full_name")
      .eq("id", callerId)
      .maybeSingle();
    return (data?.full_name as string | undefined) ?? "Sparks";
  };

  // The recipient's notify_* toggles. A toggle that is off means no push
  // of that kind — the Settings page is the user's word on it.
  const recipientPrefs = async (id: string) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (admin.from("profiles") as any)
      .select(
        "notify_messages, notify_spark_requests, notify_spark_accepted, notify_voice_calls, notify_video_calls"
      )
      .eq("id", id)
      .maybeSingle();
    return (data ?? {}) as {
      notify_messages?: boolean;
      notify_spark_requests?: boolean;
      notify_spark_accepted?: boolean;
      notify_voice_calls?: boolean;
      notify_video_calls?: boolean;
    };
  };

  // Blocked senders never notify — same rule as the in-app triggers.
  const isBlocked = async (recipient: string): Promise<boolean> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data } = await (admin.from("blocked_users") as any)
      .select("blocker_id")
      .eq("blocker_id", recipient)
      .eq("blocked_id", callerId)
      .maybeSingle();
    return !!data;
  };

  if (kind === "message") {
    if (!isUuid(body.chatId) || !isUuid(body.messageId)) {
      return NextResponse.json({ error: "Bad request" }, { status: 400 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: msg } = await (admin.from("messages") as any)
      .select("id, chat_id, sender_id, content, content_type, created_at")
      .eq("id", body.messageId)
      .maybeSingle();
    if (
      !msg ||
      msg.sender_id !== callerId ||
      msg.chat_id !== body.chatId ||
      !isRecent(msg.created_at as string)
    ) {
      return forbidden();
    }
    // The other member of the chat is the recipient. A self-chat
    // (Saved Messages) has no one to notify.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: members } = await (admin.from("chat_members") as any)
      .select("user_id, is_muted")
      .eq("chat_id", body.chatId);
    const other = (members ?? []).find(
      (m: { user_id: string }) => m.user_id !== callerId
    ) as { user_id: string; is_muted?: boolean } | undefined;
    if (!other) return skipped("self_chat");
    if (other.is_muted) return skipped("muted");
    recipientId = other.user_id;
    refId = msg.id as string;
    tag = `chat:${body.chatId}`;
    pushUrl = `/chats/${body.chatId}`;
    title = await callerName();
    // Same preview rule as the in-app trigger (migration 0007): a
    // short preview, never more than a preview.
    if (msg.content_type === "image") bodyText = "Photo";
    else if (msg.content_type === "voice") bodyText = "Voice message";
    else if (msg.content_type === "file") bodyText = (msg.content as string) || "File";
    else bodyText = (msg.content as string | null)?.slice(0, 120) ?? "";
    prefOff = (await recipientPrefs(recipientId)).notify_messages === false;
  } else if (kind === "call") {
    if (!isUuid(body.callId) || !isUuid(body.calleeId)) {
      return NextResponse.json({ error: "Bad request" }, { status: 400 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: call } = await (admin.from("calls") as any)
      .select("id, caller_id, callee_id, call_type, status, started_at")
      .eq("id", body.callId)
      .maybeSingle();
    if (
      !call ||
      call.caller_id !== callerId ||
      call.callee_id !== body.calleeId ||
      (call.status !== "ringing" && call.status !== "accepted") ||
      !isRecent(call.started_at as string)
    ) {
      return forbidden();
    }
    recipientId = body.calleeId;
    refId = call.id as string;
    tag = `call:${call.id}`;
    title = await callerName();
    bodyText = call.call_type === "video" ? "Incoming video call" : "Incoming voice call";
    // Tap opens the chat with the caller (the call screen lives
    // there); if the two have no chat, the calls list.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: memberRows } = await (admin.from("chat_members") as any)
      .select("chat_id, user_id")
      .in("user_id", [callerId, body.calleeId]);
    const chats = new Map<string, Set<string>>();
    for (const row of (memberRows ?? []) as { chat_id: string; user_id: string }[]) {
      if (!chats.has(row.chat_id)) chats.set(row.chat_id, new Set());
      chats.get(row.chat_id)!.add(row.user_id);
    }
    const sharedChat = [...chats.entries()].find(([, users]) => users.size === 2)?.[0];
    pushUrl = sharedChat ? `/chats/${sharedChat}` : "/calls";
    const prefs = await recipientPrefs(recipientId);
    prefOff =
      call.call_type === "video"
        ? prefs.notify_video_calls === false
        : prefs.notify_voice_calls === false;
  } else if (kind === "spark_request") {
    if (!isUuid(body.requestId)) {
      return NextResponse.json({ error: "Bad request" }, { status: 400 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: req } = await (admin.from("spark_requests") as any)
      .select("id, sender_id, receiver_id, status, created_at")
      .eq("id", body.requestId)
      .maybeSingle();
    if (
      !req ||
      req.sender_id !== callerId ||
      req.status !== "pending" ||
      !isRecent(req.created_at as string)
    ) {
      return forbidden();
    }
    recipientId = req.receiver_id as string;
    refId = req.id as string;
    tag = `spark:${req.id}`;
    pushUrl = "/activity";
    title = await callerName();
    bodyText = "Wants to connect with you";
    prefOff = (await recipientPrefs(recipientId)).notify_spark_requests === false;
  } else {
    // kind === "spark_accepted": the caller is the receiver who just
    // accepted; the push goes to the original sender.
    if (!isUuid(body.requestId)) {
      return NextResponse.json({ error: "Bad request" }, { status: 400 });
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: req } = await (admin.from("spark_requests") as any)
      .select("id, sender_id, receiver_id, status, updated_at, created_at")
      .eq("id", body.requestId)
      .maybeSingle();
    if (
      !req ||
      req.receiver_id !== callerId ||
      req.status !== "accepted" ||
      !isRecent((req.updated_at as string | null) ?? (req.created_at as string))
    ) {
      return forbidden();
    }
    recipientId = req.sender_id as string;
    refId = req.id as string;
    tag = `spark-accepted:${req.id}`;
    title = await callerName();
    bodyText = "Accepted your Spark Request";
    // respondToSparkRequest returns the new chat id; the client
    // passes it so the tap opens the chat. It must be a chat both
    // users belong to, or the tap falls back to the chats list.
    if (isUuid(body.chatId)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data: members } = await (admin.from("chat_members") as any)
        .select("user_id")
        .eq("chat_id", body.chatId);
      const ids = new Set((members ?? []).map((m: { user_id: string }) => m.user_id));
      if (ids.has(callerId) && ids.has(recipientId)) pushUrl = `/chats/${body.chatId}`;
    }
    prefOff = (await recipientPrefs(recipientId)).notify_spark_accepted === false;
  }

  if (!recipientId || !refId) return forbidden();
  if (recipientId === callerId) return skipped("self");
  if (await isBlocked(recipientId)) return skipped("blocked");
  if (prefOff) return skipped("preference_off");

  // ─── 4. At-most-once: claim this delivery first. ───────────────────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: delivery, error: deliveryError } = await (admin.from("push_deliveries") as any)
    .insert({ recipient_id: recipientId, kind, ref_id: refId })
    .select("id")
    .single();
  if (deliveryError || !delivery) {
    // Unique conflict (23505) means this exact push already went out
    // — a replayed or retried trigger. Anything else is a real
    // failure, so fail closed instead of sending twice.
    if ((deliveryError as { code?: string } | null)?.code === "23505") {
      return NextResponse.json({ ok: true, sent: 0, deduped: true });
    }
    return NextResponse.json({ error: "Couldn't send push" }, { status: 500 });
  }

  // ─── 5. Send to every device the recipient enabled push on. ───────────
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: subs } = await (admin.from("push_subscriptions") as any)
    .select("endpoint, p256dh, auth")
    .eq("user_id", recipientId);
  const subscriptions = (subs ?? []) as { endpoint: string; p256dh: string; auth: string }[];
  if (!subscriptions.length) return NextResponse.json({ ok: true, sent: 0, skipped: "no_subscriptions" });

  setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  const payload = JSON.stringify({ title, body: bodyText, url: pushUrl, tag });

  let sent = 0;
  for (const sub of subscriptions) {
    try {
      await sendNotification(
        { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
        payload
      );
      sent += 1;
    } catch (err) {
      const status = (err as { statusCode?: number } | null)?.statusCode;
      // 404/410: the subscription is dead (app removed, notifications
      // turned off at OS level). Delete the row at once instead of
      // retrying it forever.
      if (status === 404 || status === 410) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (admin.from("push_subscriptions") as any).delete().eq("endpoint", sub.endpoint);
      }
      // Any other failure is transient — skip this device, keep the row.
    }
  }

  return NextResponse.json({ ok: true, sent });
}
