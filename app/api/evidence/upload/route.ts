/**
 * app/api/evidence/upload/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * F18 (migration 0063) — the server-side verification-evidence upload
 * path. Before this route, the client uploaded straight to Storage:
 * the 'verification-evidence' bucket policy checked only that the
 * first folder was the caller's own id, so any file of any type or
 * size — an .html or script-carrying .svg filed as "evidence" —
 * could land in the bucket, and the admin then opened it from a
 * signed URL. Now the file comes HERE first:
 *
 *   1. The caller must be logged in (session cookie) and not
 *      suspended/banned (the 0058 F3 rule, same as /api/upload).
 *   2. The request named in the form must be the caller's own OPEN
 *      request (pending / more_evidence), and it must have fewer
 *      than 5 evidence files already (the client cap in
 *      services/admin-verification-service.ts, enforced here too).
 *   3. The file must be ≤ 10 MB — enforced here, where it lands.
 *      The declared Content-Length is checked BEFORE formData()
 *      reads the body, so an oversized POST is refused without
 *      ever being buffered (the F11 pattern from /api/upload).
 *   4. The real file type is sniffed from the magic bytes, not taken
 *      from the client-declared MIME. Only images (JPEG, PNG, GIF,
 *      WebP, HEIC/HEIF) and PDF are allowed — exactly what the
 *      verification screen asks for (CAC certificate, government ID
 *      photo). Executables, HTML, scripts and SVG are refused.
 *   5. Only then is the file stored in the private
 *      'verification-evidence' bucket, under the same
 *      {user_id}/{request_id}/{file} convention as before, with the
 *      VERIFIED MIME as its content type — and registered through
 *      add_verification_evidence(), which re-checks ownership and
 *      the open request server-side.
 *
 * Rate limit: uploads share the 10/minute per-user limit from
 * /api/upload (can_upload_file, migration 0038) — G10, migration
 * 0065. Before this the route had no rate limit at all, so one user
 * could hammer the service-role store with 10 MB uploads.
 *
 * This route uses the user's own session client (anon key + cookies)
 * for auth and the request check — and a SERVICE-ROLE client for the
 * actual store. The service role is the ONLY writer to the bucket
 * now: the client INSERT/UPDATE policies are dropped in migration
 * 0063, so a direct upload from a user session is refused. The
 * service-role key is server-only, never in client code.
 *
 * Report evidence has NO upload route: submit_report() copies message
 * text only, and the bucket's client INSERT policy is dropped in
 * 0063 too — there is nothing to route.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase-server";
import { VERIFICATION_EVIDENCE_BUCKET } from "@/lib/verification-policy";

export const dynamic = "force-dynamic";

const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024; // 10 MB, server-enforced
const MAX_EVIDENCE_FILES = 5; // same cap as the client (admin-verification-service.ts)
const EVIDENCE_RATE_LIMIT_PER_MINUTE = 10; // G10 (0065): per-user, shared with /api/upload and /api/avatar

// The Content-Length pre-check allows this much slack above the
// 10 MB file cap for multipart framing. A body whose declared length
// is past this is refused before formData() buffers anything.
const MULTIPART_SLACK_BYTES = 1 * 1024 * 1024; // 1 MB

/** Extensions that are never uploaded, whatever the bytes say. */
const DENIED_EXTENSIONS = new Set([
  "exe", "html", "htm", "js", "mjs", "sh", "bat", "cmd", "ps1",
  "apk", "svg", "php", "jar", "msi", "com", "scr", "dll", "bin",
]);

/** Declared MIME aliases normalised before comparison. */
const MIME_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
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
 * Sniffs the real type from the magic bytes. Returns the verified
 * MIME, or null when the bytes match nothing allowed. Only images
 * and PDF are allowed here — evidence is a document photo or a PDF,
 * never a video, voice note, archive or text file. SVG is refused:
 * it is XML that can carry script.
 */
function sniffEvidenceType(bytes: Uint8Array): string | null {
  if (bytesEqual(bytes, 0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (bytesEqual(bytes, 0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (asciiAt(bytes, 0, 4) === "GIF8") return "image/gif";
  if (asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") return "image/webp";
  if (asciiAt(bytes, 4, 4) === "ftyp") {
    const brand = asciiAt(bytes, 8, 4);
    if (["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs"].includes(brand)) return "image/heic";
    if (["mif1", "msf1", "heif"].includes(brand)) return "image/heif";
  }
  if (asciiAt(bytes, 0, 4) === "%PDF") return "application/pdf";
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

  // Refuse an oversized body BEFORE formData() buffers it. A missing
  // Content-Length (chunked transfer) cannot be checked here — that
  // body still hits the file.size check below. A Content-Length that
  // LIES low is caught there too.
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const declaredLength = Number(contentLength);
    if (!Number.isFinite(declaredLength) || declaredLength < 0) {
      return NextResponse.json({ error: "Invalid upload" }, { status: 400 });
    }
    if (declaredLength > MAX_EVIDENCE_BYTES + MULTIPART_SLACK_BYTES) {
      return NextResponse.json({ error: "That file is over 10 MB." }, { status: 413 });
    }
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Expected a file upload" }, { status: 400 });
  }

  const requestId = form.get("requestId");
  const fileEntry = form.get("file");
  if (typeof requestId !== "string" || !requestId) {
    return NextResponse.json({ error: "Missing requestId" }, { status: 400 });
  }
  if (!fileEntry || typeof fileEntry === "string" || typeof fileEntry.arrayBuffer !== "function") {
    return NextResponse.json({ error: "Missing file" }, { status: 400 });
  }
  const file = fileEntry as File;

  // Request ids are UUIDs — anything else cannot name a request.
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
    return NextResponse.json({ error: "Invalid requestId" }, { status: 400 });
  }

  // The request must be the caller's own OPEN request — re-derived
  // from the database, never trusted from the client. The register
  // RPC below checks this again server-side; this check fails fast
  // before any file is buffered or stored.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: verificationRequest } = await (supabase.from("verification_requests") as any)
    .select("id, user_id, status")
    .eq("id", requestId)
    .maybeSingle();
  const reqRow = verificationRequest as { user_id?: string; status?: string } | null;
  if (!reqRow || reqRow.user_id !== user.id || (reqRow.status !== "pending" && reqRow.status !== "more_evidence")) {
    return NextResponse.json({ error: "That verification request is not open." }, { status: 403 });
  }

  // Server-side size enforcement — the screen's check is UX only.
  if (file.size > MAX_EVIDENCE_BYTES) {
    return NextResponse.json({ error: "That file is over 10 MB." }, { status: 413 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "File is empty" }, { status: 400 });
  }

  const fileName = file.name || "evidence";
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (DENIED_EXTENSIONS.has(ext)) {
    return NextResponse.json({ error: "That file type is not allowed" }, { status: 415 });
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const sniffedMime = sniffEvidenceType(bytes);
  if (!sniffedMime) {
    return NextResponse.json({ error: "That file type is not allowed — send a photo or a PDF." }, { status: 415 });
  }

  // Declared-vs-actual: the client-declared MIME must agree with the
  // sniffed bytes. The generic application/octet-stream (sent when
  // the browser reports no type) is the one exception — then the
  // sniffed type decides.
  const declaredRaw = (file.type || "").toLowerCase().trim();
  const declared = MIME_ALIASES[declaredRaw] ?? declaredRaw;
  if (declared && declared !== "application/octet-stream" && declared !== sniffedMime) {
    return NextResponse.json({ error: "File type does not match its contents" }, { status: 415 });
  }

  // G10 (0065) — rate limit (10/minute per user, mirroring
  // /api/upload and /api/avatar). Called through the session client
  // so auth.uid() is the caller. Before this the route had no rate
  // limit at all: the 5-file cap is per request, not per user, so one
  // user could hammer the service-role store with 10 MB uploads. An
  // RPC error means the migration has not run yet — fail closed with
  // 500 rather than guessing.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: canUpload, error: rateError } = await (supabase as any).rpc(
    "can_upload_file",
    { p_limit: EVIDENCE_RATE_LIMIT_PER_MINUTE }
  );
  if (rateError) {
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 500 });
  }
  if (canUpload !== true) {
    return NextResponse.json({ error: "Too many uploads — please slow down." }, { status: 429 });
  }

  // The service-role client does the storing from here on. It is the
  // only writer to verification-evidence (migration 0063 drops the
  // client INSERT/UPDATE policies). Fail closed when the key is not
  // configured.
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

  // The 5-file cap, enforced server-side: the screen's slice is UX
  // only. Counted through the service client so the count is exact
  // regardless of the table's client read policies.
  const { data: existingRows, error: countError } = await service
    .from("verification_evidence")
    .select("id")
    .eq("request_id", requestId);
  if (countError) {
    return NextResponse.json({ error: "Uploads are not available right now" }, { status: 500 });
  }
  if ((existingRows ?? []).length >= MAX_EVIDENCE_FILES) {
    return NextResponse.json({ error: "That request already has 5 evidence files." }, { status: 400 });
  }

  const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
  const path = `${user.id}/${requestId}/${Date.now()}-${safeName}`;

  const { error: uploadError } = await service.storage
    .from(VERIFICATION_EVIDENCE_BUCKET)
    .upload(path, new Blob([bytes], { type: sniffedMime }), {
      contentType: sniffedMime,
      upsert: false,
    });
  if (uploadError) {
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  // Register the file against the request. The RPC re-checks that
  // the request is the caller's own open request and that the path
  // is {caller}/{request_id}/… — a second server-side check on top
  // of the one above. If it cannot be registered, the file must not
  // stay: delete it again (best effort) so no unregistered file is
  // left behind for anyone to reference.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error: registerError } = await (supabase as any).rpc("add_verification_evidence", {
    p_request_id: requestId,
    p_storage_path: path,
  });
  if (registerError) {
    await service.storage.from(VERIFICATION_EVIDENCE_BUCKET).remove([path]);
    return NextResponse.json({ error: "Couldn't store the file. Please try again." }, { status: 502 });
  }

  // The verified MIME — not the client-declared one — is what the
  // admin queue uses to decide how the file opens.
  return NextResponse.json({ path, mimeType: sniffedMime });
}
