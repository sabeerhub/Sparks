/**
 * services/media-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Uploads media (images, files, voice notes) to the private `chat-media`
 * Storage bucket, then sends a message row pointing at it via the existing
 * send_message RPC.
 *
 * T9 (Wave F): the upload no longer goes direct to Storage from the
 * browser — the 25 MB cap lived only in the composer and the MIME type
 * was whatever the client declared. sendMediaMessage() now POSTs the
 * file to app/api/upload/route.ts, which verifies the session, chat
 * membership, size, and the real file type (magic-byte sniffing)
 * server-side before storing it. The route returns the storage path
 * and the VERIFIED MIME, which is what kindFromMimeType() runs on —
 * never the client-declared type. The client-side 25 MB check stays
 * for fast feedback; the server is the enforcement. send_message
 * re-checks the path server-side (migration 0015).
 */

import { createClient } from "@/lib/supabase";
import { canSendMessage, msUntilNextMessageSlot, RateLimitError } from "@/lib/rateLimit";
import { triggerPush } from "@/services/push-service";
import type { DecryptedMessage } from "@/types";

const supabase = createClient();

export const MAX_MEDIA_BYTES = 25 * 1024 * 1024; // 25MB

export type MediaKind = "image" | "file" | "voice" | "video";

function kindFromMimeType(mimeType: string): MediaKind {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  if (mimeType.startsWith("audio/")) return "voice";
  return "file";
}

interface SendMediaParams {
  chatId: string;
  file: File | Blob;
  fileName: string;
  mimeType: string;
  replyToId?: string | null;
}

/**
 * Uploads a file via the server-side upload route
 * (app/api/upload/route.ts — membership, 25 MB cap, and magic-byte
 * type sniffing all enforced there), then sends a message row
 * referencing the returned path. Returns the message the UI renders.
 */
export async function sendMediaMessage({
  chatId,
  file,
  fileName,
  mimeType,
  replyToId = null,
}: SendMediaParams): Promise<DecryptedMessage> {
  if (!canSendMessage(chatId)) {
    throw new RateLimitError(msUntilNextMessageSlot(chatId));
  }

  // Fast client-side feedback; the server re-enforces the cap.
  if (file.size > MAX_MEDIA_BYTES) {
    throw new Error("File must be smaller than 25MB.");
  }

  // Normalise to a File carrying the declared name and type, so the
  // upload route sees the same declared MIME the caller intended
  // (voice-note Blobs and forwarded Blobs may carry no name/type).
  // The declared type is only a claim — the route sniffs the bytes
  // and rejects a mismatch.
  const uploadFile = new File([file], fileName, {
    type: mimeType || file.type || "application/octet-stream",
  });
  const form = new FormData();
  form.append("file", uploadFile);
  form.append("chatId", chatId);

  const res = await fetch("/api/upload", { method: "POST", body: form });
  if (!res.ok) {
    let message = "Couldn't send file. Please try again.";
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) message = body.error;
    } catch {
      // Keep the generic message when the error body is unreadable.
    }
    throw new Error(message);
  }
  const { path, mimeType: verifiedMimeType } = (await res.json()) as {
    path: string;
    mimeType: string;
    kind: string;
  };

  // The kind comes from the server-verified MIME, never the
  // client-declared one.
  const contentType = kindFromMimeType(verifiedMimeType);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase as any).rpc("send_message", {
    p_chat_id: chatId,
    p_content: fileName, // shown as the file's display name / caption
    p_content_type: contentType,
    p_media_path: path,
    p_reply_to_id: replyToId,
  });

  if (error) throw error;

  // Wave J (T11 follow-up, migration 0025): send_message no longer
  // raises on refusal — it returns a jsonb envelope { ok, message_id |
  // error_code, message } so the transaction commits and the
  // security_events row written before the refusal persists. A refusal
  // is re-thrown here with the same message the UI already handled
  // when the RPC raised.
  const envelope = data as { ok?: boolean; message_id?: string; message?: string } | null;
  if (envelope && typeof envelope === "object" && envelope.ok === false) {
    throw new Error(envelope.message ?? "Couldn't send file. Please try again.");
  }
  const messageId =
    envelope && typeof envelope === "object" && envelope.ok === true && envelope.message_id
      ? envelope.message_id
      : (data as string); // Pre-0025 server: the RPC returned the id directly.

  // The other side should pop a notification even if Sparks is closed.
  // Fire-and-forget: the server verifies this message before sending.
  triggerPush({ kind: "message", chatId, messageId });

  const { data: { user } } = await supabase.auth.getUser();

  return {
    id: messageId,
    chat_id: chatId,
    sender_id: user!.id,
    text: fileName,
    content_type: contentType,
    media_url: path,
    reply_to_id: replyToId,
    is_forwarded: false,
    edited_at: null,
    deleted_at: null,
    created_at: new Date().toISOString(),
    status: "sent",
  };
}

/**
 * chat-media is a private bucket — files need a signed URL to view/download,
 * not a permanent public URL. Signed URLs expire (1 hour here), which is
 * fine since this is called fresh each time a message renders.
 */
export async function getMediaUrl(path: string): Promise<string | null> {
  const { data, error } = await supabase.storage
    .from("chat-media")
    .createSignedUrl(path, 3600);
  if (error) return null;
  return data.signedUrl;
}

/**
 * Recent images shared across the current user's chats (RLS already scopes
 * this to chats they're a member of — no extra filtering needed here).
 * Used for the profile's Media preview grid.
 */
export async function getRecentMediaThumbnails(limit = 4): Promise<{ id: string; mediaPath: string }[]> {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("messages") as any)
    .select("id, media_path")
    .eq("content_type", "image")
    .eq("sender_id", user.id)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) return [];
  return data.map((row: { id: string; media_path: string }) => ({ id: row.id, mediaPath: row.media_path }));
}

/**
 * v1.8.0 — photos shared in ONE chat, either side. Used for a friend's
 * profile Media tab: only media that actually exists in the chat with
 * them, newest first. No sender filter (unlike getRecentMediaThumbnails,
 * which is the current user's own sends) — a photo they sent you is
 * shared media too. RLS already scopes messages to chats the caller
 * is a member of; an empty chat simply returns an empty list.
 * v1.8.2 — also returns sender, time and file name, so the profile
 * grid can open a photo in the full image viewer (which shows who
 * sent it and when, and lets you move between photos).
 */
export async function getChatMedia(chatId: string, limit = 9): Promise<{ id: string; mediaPath: string; senderId: string; createdAt: string; fileName: string }[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (supabase.from("messages") as any)
    .select("id, media_path, sender_id, created_at, content")
    .eq("chat_id", chatId)
    .eq("content_type", "image")
    .not("media_path", "is", null)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(limit);

  if (error || !data) return [];
  return data.map((row: { id: string; media_path: string; sender_id: string; created_at: string; content: string | null }) => ({
    id: row.id,
    mediaPath: row.media_path,
    senderId: row.sender_id,
    createdAt: row.created_at,
    fileName: row.content || "Photo",
  }));
}
