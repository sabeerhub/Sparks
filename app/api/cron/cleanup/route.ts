/**
 * app/api/cron/cleanup/route.ts
 * ─────────────────────────────────────────────────────────────────────────
 * T10 — the real prune. prune_rate_log() and
 * cleanup_stale_typing_status() (0003) and prune_call_rate_log()
 * (0009, Wave A) were never called: the cron route they were written
 * for did not exist, so message_rate_log grew one row per message
 * sent, forever. This route calls all four cleanup functions,
 * including the T9 orphan-upload cleanup (0016).
 *
 * Callable ONLY by Vercel Cron. Vercel sends
 * `Authorization: Bearer <CRON_SECRET>` on cron invocations, where
 * CRON_SECRET is an env var the owner sets in Vercel. Anything
 * without that exact header is rejected with 401 — and if CRON_SECRET
 * is not set at all, the route fails closed with 500 instead of
 * running unauthenticated. The middleware lists this path as public
 * (middleware/auth-middleware.ts) ONLY so the login redirect does not
 * swallow the cron call; the CRON_SECRET check below is the real
 * gate, not the middleware.
 *
 * The cleanup functions are granted to service_role ONLY (0016), so
 * this route runs them through a service-role client built from
 * SUPABASE_SERVICE_ROLE_KEY — server-only, never in client code, and
 * never written anywhere in the repo. The owner must set both env
 * vars in Vercel (Project Settings → Environment Variables):
 *   SUPABASE_SERVICE_ROLE_KEY (already in .env.example)
 *   CRON_SECRET (added to .env.example by this wave — name only)
 *
 * Schedule: vercel.json runs this once a day at 03:00 UTC. The 0003
 * comment suggested every 5 minutes, but Vercel's Hobby plan only
 * allows cron jobs once a day; every 5 minutes needs a Pro plan.
 * Daily is enough for what these functions do: the rate logs are
 * pruned to minutes/hours of rows, typing rows go stale in 10
 * seconds anyway, and orphan uploads are only deleted after 24
 * hours. If the project moves to Pro, change the schedule to run
 * every 5 minutes instead.
 *
 * Phase 5 (migration 0043, INV-3 retention): the same route also runs
 * the retention prunes (one function per table) and the evidence
 * two-step — list_expired_evidence(), delete each file through the
 * Storage API first, then delete the row; a failed file delete keeps
 * the row for the next run. The route reports how many rows each job
 * deleted. The global legal_hold switch and per-row holds are checked
 * inside the SQL functions, not here.
 */

import { NextResponse, type NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

export const dynamic = "force-dynamic";

const CLEANUP_FUNCTIONS = [
  "cleanup_stale_typing_status",
  "prune_rate_log",
  "prune_call_rate_log",
  "cleanup_orphaned_uploads",
  // H5/H6 (0038): prune the upload ledger and the upload rate log.
  "prune_upload_ledger",
  "prune_upload_rate_log",
  // T7 (0049): prune orphaned call-signaling rows.
  "prune_call_signals",
] as const;

// Phase 5 (0043, INV-3 retention): one prune per table, with the
// periods as constants in the SQL, not magic numbers here. The route
// reports how many rows each job deleted. These run AFTER the
// evidence two-step below: prune_reports() and
// prune_verification_requests() refuse to delete a case that still
// has evidence rows, so the evidence must go first — deleting the
// case first would cascade the evidence row and orphan its Storage
// file (the T13 delete lesson: never delete storage.objects rows
// from SQL; delete the file through the Storage API, then the row).
const RETENTION_FUNCTIONS = [
  "prune_security_events",
  "prune_admin_actions",
  "prune_reports",
  "prune_verification_requests",
  "prune_user_warnings",
  "prune_appeals",
] as const;

type ExpiredEvidenceRow = {
  evidence_kind: "report" | "verification";
  evidence_id: string;
  bucket: string | null;
  storage_path: string | null;
};

const EVIDENCE_TABLE: Record<ExpiredEvidenceRow["evidence_kind"], string> = {
  report: "report_evidence",
  verification: "verification_evidence",
};

function secretsEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a);
  const bBuf = Buffer.from(b);
  return aBuf.length === bBuf.length && timingSafeEqual(aBuf, bBuf);
}

export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    // Fail closed: without a secret there is nothing to check
    // against, so the route must not run at all.
    return NextResponse.json({ error: "Cron is not configured" }, { status: 500 });
  }

  const auth = request.headers.get("authorization");
  if (!auth || !auth.startsWith("Bearer ") || !secretsEqual(auth.slice("Bearer ".length), cronSecret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    return NextResponse.json({ error: "Supabase is not configured" }, { status: 500 });
  }

  const supabase = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const results: Record<string, { ok: boolean; returned?: unknown; error?: string }> = {};
  let allOk = true;
  for (const fn of CLEANUP_FUNCTIONS) {
    const { data, error } = await supabase.rpc(fn);
    if (error) {
      allOk = false;
      results[fn] = { ok: false, error: error.message };
    } else {
      results[fn] = { ok: true, returned: data ?? null };
    }
  }

  // Phase 5 — evidence two-step (INV-3 §6). list_expired_evidence()
  // returns the evidence rows whose parent case is closed past its
  // period (report evidence: case close + 90 days; verification
  // evidence: decision + 30 days), excluding held rows. For each row:
  // delete the FILE through the Storage API first, then delete the
  // row — and only after the file delete succeeds. If the file delete
  // fails, the row is kept and retried tomorrow (fail closed). Rows
  // with no storage_path (a text-only evidence copy) have no file to
  // delete, so the row is deleted directly. The global legal_hold
  // switch and per-row holds are checked inside the SQL functions —
  // the route does not re-check, and held rows never reach this list.
  const evidenceResult: {
    ok: boolean;
    files_deleted: number;
    rows_deleted: number;
    kept: number;
    error?: string;
  } = { ok: true, files_deleted: 0, rows_deleted: 0, kept: 0 };
  const { data: expired, error: expiredError } = await supabase.rpc(
    "list_expired_evidence"
  );
  if (expiredError) {
    allOk = false;
    evidenceResult.ok = false;
    evidenceResult.error = expiredError.message;
  } else {
    for (const row of (expired ?? []) as ExpiredEvidenceRow[]) {
      const table = EVIDENCE_TABLE[row.evidence_kind];
      if (row.storage_path && row.bucket) {
        const { error: fileError } = await supabase.storage
          .from(row.bucket)
          .remove([row.storage_path]);
        if (fileError) {
          // Fail closed: keep the row, retry tomorrow.
          evidenceResult.kept += 1;
          continue;
        }
        evidenceResult.files_deleted += 1;
      }
      const { error: rowError } = await supabase
        .from(table)
        .delete()
        .eq("id", row.evidence_id);
      if (rowError) {
        allOk = false;
        evidenceResult.ok = false;
        evidenceResult.kept += 1;
      } else {
        evidenceResult.rows_deleted += 1;
      }
    }
  }
  results["expired_evidence_two_step"] = {
    ok: evidenceResult.ok,
    returned: {
      files_deleted: evidenceResult.files_deleted,
      rows_deleted: evidenceResult.rows_deleted,
      kept: evidenceResult.kept,
    },
    ...(evidenceResult.error ? { error: evidenceResult.error } : {}),
  };

  // Phase 5 — retention prunes. Each returns the rows it deleted.
  for (const fn of RETENTION_FUNCTIONS) {
    const { data, error } = await supabase.rpc(fn);
    if (error) {
      allOk = false;
      results[fn] = { ok: false, error: error.message };
    } else {
      results[fn] = { ok: true, returned: data ?? null };
    }
  }

  return NextResponse.json(
    { ok: allOk, results },
    { status: allOk ? 200 : 500 }
  );
}
