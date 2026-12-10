/**
 * app/api/avatar/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * F8 (migration 0061) — the server-side avatar upload path. Before this
 * route, the client uploaded straight to Storage: any File/Blob went
 * to the public `avatars` bucket as avatar.jpg, with no sniffing and
 * no size cap (services/chat-service.ts uploadAvatar, audit F8).
 * The bucket policy checked only the path, so a tampered client could
 * store an HTML/SVG blob — or a huge file — under its own avatar.jpg.
 *
 * Now the file comes HERE first:
 *
 *   1. The caller must be logged in (session cookie). A suspended or
 *      banned caller uploads nothing (same check as /api/upload, 0058).
 *   2. The file must be ≤ 5 MB — enforced here, where it lands. The
 *      edit page's client-side check stays too, for fast feedback.
 *      The declared Content-Length is checked BEFORE formData()
 *      reads the body, so an oversized POST is refused without
 *      ever being buffered (the F11 pattern from /api/upload,
 *      G9 in migration 0065).
 *   3. The real file type is sniffed from the magic bytes, not taken
 *      from the client-declared MIME. Only JPEG, PNG, GIF, and WebP
 *      are accepted. SVG is refused (XML that can carry script), as
 *      are HTML, executables, and anything unrecognised. HEIC/HEIF
 *      are refused too: the UI always sends a JPEG (AvatarCropper
 *      re-draws through a canvas to image/jpeg), so the server only
 *      ever sees JPEG from the real flow — and next/image cannot
 *      display HEIC in most browsers anyway.
 *   4. Only then is the file stored in the `avatars` bucket, under
 *      the same {userId}/avatar.jpg convention as before, with the
 *      VERIFIED MIME as its content type, via the service-role client.
 *      Migration 0061 drops the client INSERT/UPDATE policies on the
 *      bucket, so this route is the only writer.
 *   5. The public URL is returned (with a cache-bust query, as
 *      before) so services/chat-service.ts uploadAvatar can store it
 *      in profiles.avatar_url.
 *
 * Rate limit: uploads share the 10/minute per-user limit from
 * /api/upload (can_upload_file, migration 0038) — an avatar change
 * is an upload like any other, and this bounds retry spam. Avatar
 * uploads do NOT count toward the 100 MB/day chat-media quota (that
 * quota is summed from the upload_ledger, which this route does not
 * write to), and each upload overwrites the same single object, so
 * storage cannot grow from avatar spam.
 *
 * The service-role key is server-only, never in client code.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase-server";

const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5 MB, server-enforced (matches the edit page)
const AVATAR_RATE_LIMIT_PER_MINUTE = 10;

// The Content-Length pre-check allows this much slack above the
// 5 MB file cap for multipart framing. A body whose declared length
// is past this is refused before formData() buffers anything.
const MULTIPART_SLACK_BYTES = 1 * 1024 * 1024; // 1 MB

type SniffedImage = { mimeType: string };

function bytesEqual(b: Uint8Array, offset: number, ...values: number[]): boolean {
  if (offset + values.length > b.length) return false;
  return values.every((v, i) => b[offset + i] === v);
}

function asciiAt(b: Uint8Array, offset: number, length: number): string {
  let s = "";
  for (let i = 0; i < length; i++) s += String.fromCharCode(b[offset + i] ?? 0);
  return s;
}

/**
 * Sniffs the real image type from the magic bytes. Same pattern as
 * /api/upload's sniffFileType, image subset only. Returns null when
 * the bytes match nothing allowed — SVG, HEIC/HEIF, HTML, executables,
 * and anything unrecognised are all refused.
 */
function sniffAvatarImage(bytes: Uint8Array): SniffedImage | null {
  if (bytesEqual(bytes, 0, 0xff, 0xd8, 0xff)) return { mimeType: "image/jpeg" };
  if (bytesEqual(bytes, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mimeType: "image/png" };
  if (asciiAt(bytes, 0, 4) === "GIF8") return { mimeType: "image/gif" };
  if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return { mimeType: "image/webp" };
  return null;
}

export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  // 0058 (F3): a suspended or banned caller cannot upload anything.
  // Checked here, before formData() reads the body, so a refused
  // upload never buffers a file first. A status read that fails is
  // a 500, not a guess: fail closed.
  const { data: profileRow, error: statusError } = await supabase
    .from("profiles")
    .select("account_status")
    .eq("id", user.id)
    .maybeSingle();
  if (statusError) {
    return NextResponse.json(
      { error: "Uploads are not available right now" },
      { status: 500 },
    );
  }
  const accountStatus = (profileRow as { account_status?: string } | null)
    ?.account_status;
  if (accountStatus === "suspended") {
    return NextResponse.json(
      { error: "Your account is suspended and cannot upload files." },
      { status: 403 },
    );
  }
  if (accountStatus === "banned") {
    return NextResponse.json(
      { error: "Your account is banned and cannot upload files." },
      { status: 403 },
    );
  }

  // G9 (0065) — refuse an oversized body BEFORE formData() buffers
  // it (the F11 pattern from /api/upload). Before this, the route
  // only checked file.size after the whole body had been parsed into
  // memory, so repeated huge POSTs forced each invocation to buffer
  // the body before refusing it. A missing Content-Length (chunked
  // transfer) cannot be checked here — that body still hits the
  // file.size check below. A Content-Length that LIES low is caught
  // there too.
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) {
      return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
    }
    if (declaredLength > MAX_AVATAR_BYTES + MULTIPART_SLACK_BYTES) {
      return NextResponse.json({ error: "Image must be smaller than 5MB." }, { status: 413 });
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a file upload" }, { status: 400 });
  }

  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string" || typeof fileEntry.arrayBuffer !== "function") {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  const file = fileEntry as File;

  // Server-side size enforcement — the edit page's check is UX only.
  if (file.size > MAX_AVATAR_BYTES) {
    return NextResponse.json({ error: "Image must be smaller than 5MB." }, { status: 413 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffAvatarImage(bytes);
  if (!sniffed) {
    return NextResponse.json({ error: "That file type is not allowed" }, { status: 415 });
  }

  // Declared-vs-actual: the client-declared MIME must agree with the
  // sniffed bytes. The generic application/octet-stream (sent when
  // the browser reports no type) is the one exception — then the
  // sniffed type decides.
  const declared = (file.type || "").toLowerCase().trim();
  if (declared && declared !== "application/octet-stream" && declared !== sniffed.mimeType) {
    return NextResponse.json({ error: "File type does not match its contents" }, { status: 415 });
  }

  // Rate limit (10/minute per user, mirroring /api/upload). Called
  // through the session client so auth.uid() is the caller. An RPC
  // error means the migration has not run yet — fail closed with 500
  // rather than guessing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: canUpload, error: rateError } = await (supabase as any).rpc(
    "can_upload_file",
    { p_limit: AVATAR_RATE_LIMIT_PER_MINUTE }
  );
  if (rateError) {
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 500 });
  }
  if (canUpload !== true) {
    return NextResponse.json({ error: "Too many uploads — please slow down." }, { status: 429 });
  }

  // The service-role client does the storing from here on. It is the
  // only writer to `avatars` (migration 0061 drops the client INSERT
  // and UPDATE policies). Fail closed when the key is not configured.
  const serviceUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceUrl || !serviceKey) {
    return NextResponse.json({ error: "Uploads are not configured" }, { status: 500 });
  }
  const service = createClient(serviceUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // The attempt counts toward the rate limit even if the store below
  // fails — that also blunts retry spam.
  const { error: rateLogError } = await service
    .from("upload_rate_log")
    .insert({ user_id: user.id });
  if (rateLogError) {
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  // Same {userId}/avatar.jpg convention as before, so existing avatar
  // URLs keep working and each upload overwrites the last. The stored
  // content type is the VERIFIED MIME, not the client-declared one.
  const path = `${user.id}/avatar.jpg`;
  const { error: uploadError } = await service.storage
    .from("avatars")
    .upload(path, new Blob([bytes], { type: sniffed.mimeType }), {
      contentType: sniffed.mimeType,
      upsert: true,
      cacheControl: "3600",
    });
  if (uploadError) {
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  const { data } = service.storage.from("avatars").getPublicUrl(path);
  const publicUrl = `${data.publicUrl}?t=${Date.now()}`; // cache-bust so the new photo shows immediately

  return NextResponse.json({ url: publicUrl, mimeType: sniffed.mimeType });
}
