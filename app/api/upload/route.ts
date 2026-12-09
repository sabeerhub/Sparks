/**
 * app/api/upload/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * T9 — the server-side upload path. Before this route, the client
 * uploaded straight to Storage: the 25 MB cap lived only in the
 * composer and the MIME type was whatever the client declared
 * (SYSTEM-ANALYSIS.md §5 T9). Now the file comes HERE first:
 *
 *   1. The caller must be logged in (session cookie) and a member of
 *      the chat named in the form — checked against chat_members in
 *      the database, never trusted from the client.
 *   2. The file must be ≤ 25 MB — enforced here, where it lands.
 *      The composer's client-side check stays too, for fast feedback.
 *      F11 (0062): the declared Content-Length is checked BEFORE
 *      formData() reads the body, so a multi-GB POST is refused
 *      without ever being buffered. A body sent without a
 *      Content-Length (chunked) still hits the file.size check
 *      below, after buffering — that case cannot be refused early
 *      without streaming the multipart parser, which Next.js does
 *      not offer for formData().
 *   3. The real file type is sniffed from the magic bytes, not taken
 *      from the client-declared MIME. The declared type must match
 *      the sniffed type (unless the client declared the generic
 *      application/octet-stream, which the composer sends when the
 *      browser reports no type — then the sniffed type decides).
 *      Executables, HTML, scripts, SVG, and anything whose bytes do
 *      not match its declared type are refused.
 *   4. Only then is the file stored in the chat-media bucket, under
 *      the same {chatId}/{timestamp}-{filename} convention as before,
 *      with the VERIFIED MIME as its content type — and the path is
 *      returned so services/media-service.ts can pass it to
 *      send_message, which re-checks the path server-side (0015).
 *
 * Allowed types — exactly what the UI actually offers (read from
 * components/chat/MessageComposer.tsx):
 *   Photo (accept="image/*"): JPEG, PNG, GIF, WebP, HEIC/HEIF.
 *     SVG is NOT allowed (XML that can carry script); BMP/TIFF are
 *     not offered by the picker and are not allowed either.
 *   Document (accept="application/pdf,.doc,.docx,.zip,.rar,.txt,.csv,
 *     .xlsx"): PDF, Word .doc (OLE) / .docx (ZIP), ZIP, RAR, plain
 *     text, CSV, Excel .xlsx (ZIP). F14 (0062): a .txt/.csv is
 *     judged on the WHOLE file — valid UTF-8 with no NUL byte
 *     anywhere — not only its first 8 KB, so binary or script
 *     content hidden past byte 8,192 no longer passes as text.
 *   Voice note (MediaRecorder, audio/webm): WebM audio, plus MP3,
 *     WAV, OGG and M4A for completeness — all audio, all sniffed.
 *   Video (0059): MOV (ftyp "qt") and MP4 (isom/mp42/avc1/mp41/
 *     dash) and 3GP, sniffed from the ftyp brand. M4A/M4B stay
 *     audio. Before 0059, isom/mp42 were misread as audio/mp4, so
 *     an MP4 arrived as a voice note, and a MOV was refused.
 * Denied outright, whatever the bytes say: executables (MZ/ELF/
 * Mach-O), HTML, scripts, SVG, and a denylist of dangerous
 * extensions (.exe, .html, .htm, .js, .mjs, .sh, .bat, .cmd, .ps1,
 * .apk, .svg, .php, .jar, .msi, .com, .scr).
 *
 * This route uses the user's own session client (anon key + cookies)
 * for auth and the membership check — and a SERVICE-ROLE client for
 * the actual store (H5, migration 0038). The service role is the
 * ONLY writer to chat-media now: the client INSERT policy is dropped
 * in 0038, so a direct upload from a user session is refused. The
 * route records every stored file in the upload_ledger table (who,
 * which chat, path, verified MIME, size) — that ledger is what
 * send_message checks to prove a file belongs to the sender, because
 * service-role uploads carry no user owner in storage.objects.
 * The service-role key is server-only, never in client code.
 *
 * H6 (migration 0038): uploads are rate-limited (10/minute per user,
 * via can_upload_file(), mirroring can_send_message) and quota-checked
 * (100 MB per user per rolling 24 hours, summed from the ledger).
 * Both numbers are starting points the owner can change below.
 * Past either limit the route refuses with 429.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase-server";

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB, server-enforced

// F11 — the Content-Length pre-check allows this much slack above the
// 25 MB file cap for multipart framing (boundary lines, the chatId
// field, headers). A body whose declared length is past this is
// refused before formData() buffers anything; the exact file.size
// check below still decides for honestly-sized bodies.
const MULTIPART_SLACK_BYTES = 1 * 1024 * 1024; // 1 MB

// H6 — starting points; the owner can change them. The rate limit
// mirrors can_send_message (25/min for text); uploads are heavier,
// so 10/min. The quota is a rolling 24-hour window on the ledger —
// it bounds an abuser to 100 MB/day per account while a normal user
// almost never uploads 100 MB in a day.
const UPLOAD_RATE_LIMIT_PER_MINUTE = 10;
const UPLOAD_QUOTA_BYTES_PER_DAY = 100 * 1024 * 1024; // 100 MB
const UPLOAD_QUOTA_WINDOW_MS = 24 * 60 * 60 * 1000;

type MediaKind = "image" | "file" | "voice" | "video";

interface SniffedFile {
  mimeType: string;
  kind: MediaKind;
}

/** Extensions that are never uploaded, whatever the bytes say. */
const DENIED_EXTENSIONS = new Set([
  "exe", "html", "htm", "js", "mjs", "sh", "bat", "cmd", "ps1",
  "apk", "svg", "php", "jar", "msi", "com", "scr", "dll", "bin",
]);

/** Declared MIME aliases normalised before comparison. */
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "audio/x-wav": "audio/wav",
  "application/x-rar-compressed": "application/vnd.rar",
};

const OFFICE_ZIP_MIMES: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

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
 * Sniffs the real type from the magic bytes. Returns null when the
 * bytes match nothing allowed. The file name is used only to tell a
 * ZIP container apart (.docx / .xlsx / .zip) and to tell text apart
 * (.txt / .csv) — both have no magic of their own, so for text the
 * bytes must also decode as UTF-8 with no NUL byte.
 */
function sniffFileType(bytes: Uint8Array, fileName: string): SniffedFile | null {
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";

  // Images
  if (bytesEqual(bytes, 0, 0xff, 0xd8, 0xff)) return { mimeType: "image/jpeg", kind: "image" };
  if (bytesEqual(bytes, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { mimeType: "image/png", kind: "image" };
  if (asciiAt(bytes, 0, 4) === "GIF8") return { mimeType: "image/gif", kind: "image" };
  if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return { mimeType: "image/webp", kind: "image" };
  if (asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].includes(brand)) return { mimeType: "image/heic", kind: "image" };
    if (["mif1", "msf1", "heif"].includes(brand)) return { mimeType: "image/heif", kind: "image" };
  }

  // Documents
  if (asciiAt(bytes, 0, 4) === "%PDF") return { mimeType: "application/pdf", kind: "file" };
  if (bytesEqual(bytes, 0, 0x50, 0x4b, 0x03, 0x04) || bytesEqual(bytes, 0, 0x50, 0x4b, 0x05, 0x06) || bytesEqual(bytes, 0, 0x50, 0x4b, 0x07, 0x08)) {
    // A ZIP container: .docx / .xlsx are ZIPs too — the extension
    // decides which one it is, and the declared MIME must agree.
    if (ext === "docx" || ext === "xlsx") return { mimeType: OFFICE_ZIP_MIMES[ext] ?? "application/zip", kind: "file" };
    return { mimeType: "application/zip", kind: "file" };
  }
  if (bytesEqual(bytes, 0, 0x52, 0x61, 0x72, 0x21, 0x1a, 0x07)) return { mimeType: "application/vnd.rar", kind: "file" };
  if (bytesEqual(bytes, 0, 0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) return { mimeType: "application/msword", kind: "file" };

  // Audio (voice notes are audio/webm from MediaRecorder)
  if (bytesEqual(bytes, 0, 0x1a, 0x45, 0xdf, 0xa3)) return { mimeType: "audio/webm", kind: "voice" };
  if (asciiAt(bytes, 0, 3) === "ID3" || bytesEqual(bytes, 0, 0xff, 0xfb) || bytesEqual(bytes, 0, 0xff, 0xf3) || bytesEqual(bytes, 0, 0xff, 0xf2)) return { mimeType: "audio/mpeg", kind: "voice" };
  if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WAVE") return { mimeType: "audio/wav", kind: "voice" };
  if (asciiAt(bytes, 0, 4) === "OggS") return { mimeType: "audio/ogg", kind: "voice" };
  // ftyp containers: M4A/M4B are audio. The rest are video — MOV is
  // "qt", MP4 is isom/mp42/avc1/mp41/dash, 3GP is 3gp4/3gp5. Before
  // 0059, isom/mp42 were misread here as audio/mp4, so an MP4
  // arrived as a voice note; a MOV ("qt") matched nothing at all
  // and was refused. WebM stays audio: its EBML magic is shared
  // with video/webm, and voice notes are audio/webm blobs.
  if (asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (brand === "M4A " || brand === "M4B ") return { mimeType: "audio/mp4", kind: "voice" };
    if (brand === "qt") return { mimeType: "video/quicktime", kind: "video" };
    if (["isom", "mp42", "avc1", "mp41", "dash", "M4V "].includes(brand)) return { mimeType: "video/mp4", kind: "video" };
    if (["3gp4", "3gp5", "3gpp"].includes(brand)) return { mimeType: "video/3gpp", kind: "video" };
  }

  // Plain text / CSV: no magic bytes. Accept only when the WHOLE
  // file is valid UTF-8 with no NUL byte — a binary file relabelled
  // .txt is refused by exactly that test. F14 (0062): the old code
  // judged only the first 8 KB, so content past byte 8,192 was never
  // checked at all. The file is already capped at 25 MB by the
  // checks above, so decoding it whole is bounded.
  if (ext === "txt" || ext === "csv") {
    if (!bytes.includes(0)) {
      try {
        new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return { mimeType: ext === "csv" ? "text/csv" : "text/plain", kind: "file" };
      } catch {
        return null;
      }
    }
  }

  // Everything else — executables (MZ/ELF/Mach-O), HTML, scripts,
  // SVG, and anything unrecognised — is refused.
  return null;
}

export async function POST(request: NextRequest) {
  const supabase = createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  }

  // 0058 (F3): a suspended or banned caller cannot upload anything —
  // the avatar/chat-media write path the audit named. Checked here,
  // before formData() reads the body, so a refused upload never
  // buffers a file first. A status read that fails is a 500, not a
  // guess: fail closed, like the rate-limit error below.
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

  // F11 — refuse an oversized body BEFORE formData() buffers it.
  // The old code only checked file.size after the whole body had
  // already been parsed into memory, so repeated multi-GB POSTs
  // forced each invocation to buffer the body before refusing it.
  // A missing Content-Length (chunked transfer) cannot be checked
  // here — that body still hits the file.size check below. A
  // Content-Length that LIES low is caught there too.
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) {
      return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
    }
    if (declaredLength > MAX_UPLOAD_BYTES + MULTIPART_SLACK_BYTES) {
      return NextResponse.json({ error: "File must be smaller than 25MB." }, { status: 413 });
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a file upload" }, { status: 400 });
  }

  const chatId = form.get("chatId");
  const fileEntry = form.get("file");
  if (typeof chatId !== "string" || !chatId) {
    return NextResponse.json({ error: "Missing chatId" }, { status: 400 });
  }
  if (!fileEntry || typeof fileEntry === "string" || typeof fileEntry.arrayBuffer !== "function") {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  const file = fileEntry as File;

  // Chat ids are UUIDs — anything else cannot name a chat.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(chatId)) {
    return NextResponse.json({ error: "Invalid chatId" }, { status: 400 });
  }

  // Membership, re-derived from the database — never trusted from
  // the client.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: member } = await (supabase.from("chat_members") as any)
    .select("chat_id")
    .eq("chat_id", chatId)
    .eq("user_id", user.id)
    .maybeSingle();
  if (!member) {
    return NextResponse.json({ error: "Not a member of this chat" }, { status: 403 });
  }

  // Server-side size enforcement — the composer's check is UX only.
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "File must be smaller than 25MB." }, { status: 413 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  const fileName = file.name || "file";
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (DENIED_EXTENSIONS.has(ext)) {
    return NextResponse.json({ error: "That file type is not allowed" }, { status: 415 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffed = sniffFileType(bytes, fileName);
  if (!sniffed) {
    return NextResponse.json({ error: "That file type is not allowed" }, { status: 415 });
  }

  // Declared-vs-actual: the client-declared MIME must agree with the
  // sniffed bytes. The generic application/octet-stream (sent when
  // the browser reports no type) is the one exception — then the
  // sniffed type decides.
  const declaredRaw = (file.type || "").toLowerCase().trim();
  const declared = MIME_ALIASES[declaredRaw] ?? declaredRaw;
  if (declared && declared !== "application/octet-stream" && declared !== sniffed.mimeType) {
    return NextResponse.json({ error: "File type does not match its contents" }, { status: 415 });
  }

  // H6 — rate limit (10/minute per user, mirroring can_send_message).
  // Called through the session client so auth.uid() is the caller.
  // An RPC error means the migration has not run yet — fail closed
  // with 500 rather than guessing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: canUpload, error: rateError } = await (supabase as any).rpc(
    "can_upload_file",
    { p_limit: UPLOAD_RATE_LIMIT_PER_MINUTE }
  );
  if (rateError) {
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 500 });
  }
  if (canUpload !== true) {
    return NextResponse.json({ error: "Too many uploads — please slow down." }, { status: 429 });
  }

  // H5 — the service-role client does the storing from here on. It is
  // the only writer to chat-media (migration 0038 drops the client
  // INSERT policy). Fail closed when the key is not configured.
  const serviceUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!serviceUrl || !serviceKey) {
    return NextResponse.json({ error: "Uploads are not configured" }, { status: 500 });
  }
  const service = createClient(serviceUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // H6 — quota: this user's stored bytes in the last 24 hours, from
  // the ledger (the only reliable record — service-role uploads carry
  // no user owner in storage.objects). Past the quota, refuse.
  const windowStart = new Date(Date.now() - UPLOAD_QUOTA_WINDOW_MS).toISOString();
  const { data: recentRows, error: quotaError } = await service
    .from("upload_ledger")
    .select("size_bytes")
    .eq("user_id", user.id)
    .gt("created_at", windowStart);
  if (quotaError) {
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 500 });
  }
  const used24h = (recentRows ?? []).reduce(
    (sum: number, row: { size_bytes: number }) => sum + (row.size_bytes ?? 0),
    0
  );
  if (used24h + file.size > UPLOAD_QUOTA_BYTES_PER_DAY) {
    return NextResponse.json(
      { error: "Upload limit reached for today — try again tomorrow." },
      { status: 429 }
    );
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${chatId}/${Date.now()}-${safeName}`;

  // The attempt counts toward the rate limit even if the store below
  // fails — that also blunts retry spam. (The row is written before
  // the upload so a failed upload leaves no orphan ledger row.)
  const { error: rateLogError } = await service
    .from("upload_rate_log")
    .insert({ user_id: user.id });
  if (rateLogError) {
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  const { error: uploadError } = await service.storage
    .from("chat-media")
    .upload(path, new Blob([bytes], { type: sniffed.mimeType }), {
      contentType: sniffed.mimeType,
      upsert: false,
    });
  if (uploadError) {
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  // H5 — the ledger row is the ownership record send_message checks.
  // If it cannot be written, the file must not stay: delete it again
  // (best effort) so no unowned file is left behind for anyone to
  // reference.
  const { error: ledgerError } = await service.from("upload_ledger").insert({
    user_id: user.id,
    chat_id: chatId,
    path,
    mime_type: sniffed.mimeType,
    size_bytes: file.size,
  });
  if (ledgerError) {
    await service.storage.from("chat-media").remove([path]);
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  // The verified MIME — not the client-declared one — is what the
  // client uses to pick the message kind (image/file/voice).
  return NextResponse.json({ path, mimeType: sniffed.mimeType, kind: sniffed.kind });
}
