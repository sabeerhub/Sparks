/**
 * Sparks points — read-only client service (migration 0050).
 *
 * Points are awarded server-side only (award_sparks() + triggers).
 * This service only READS the owner's own total and history:
 *  - spark_point_balances: owner-or-admin SELECT (the total lives
 *    here, not on profiles, because profile rows are publicly
 *    readable and a total there would leak everyone's score).
 *  - spark_transactions: owner-only SELECT (the append-only ledger).
 * A client can never write points — there is no INSERT policy.
 */
import { createClient } from "@/lib/supabase";
import type { SparkPointEvent } from "@/types";

const supabase = createClient();

function asNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** The signed-in user's Sparks total. 0 when they have no balance row yet. */
export async function getMySparkTotal(): Promise<number> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return 0;
  const { data } = await (supabase.from("spark_point_balances") as any)
    .select("total")
    .eq("user_id", user.id)
    .maybeSingle();
  return asNumber((data as { total?: unknown } | null)?.total);
}

/**
 * Another user's Sparks total — friend-gated (migration 0055).
 * Returns the total when the caller may see it, NULL when they may
 * not (setting OFF, or not an accepted friend). The server decides:
 * the owner always sees their own total; a friend sees it only when
 * the owner's "Show my Sparks count" setting is ON; a stranger never
 * sees it. NULL means "show no stat at all" — never a placeholder.
 */
export async function getVisibleSparkTotal(userId: string): Promise<number | null> {
  const { data, error } = await (supabase as any).rpc("get_visible_spark_total", {
    p_user_id: userId,
  });
  if (error || typeof data !== "number" || !Number.isFinite(data)) return null;
  return data;
}

const REASON_CODES = [
  "profile_complete",
  "request_accepted",
  "daily_conversation",
  "voice_call",
  "video_call",
] as const;

type ReasonCode = (typeof REASON_CODES)[number];

function isReasonCode(value: unknown): value is ReasonCode {
  return (
    typeof value === "string" &&
    (REASON_CODES as readonly string[]).includes(value)
  );
}

/** The signed-in user's points history, newest first. Empty when none yet. */
export async function getMySparkHistory(
  limit: number = 50,
): Promise<SparkPointEvent[]> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];
  const { data } = await (supabase.from("spark_transactions") as any)
    .select("id, amount, reason, reason_code, created_at")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(limit);
  const rows = Array.isArray(data) ? data : [];
  return rows.map((row) => {
    const r = row as Record<string, unknown>;
    return {
      id: asString(r.id),
      amount: asNumber(r.amount),
      reason: asString(r.reason),
      reason_code: isReasonCode(r.reason_code)
        ? r.reason_code
        : "profile_complete",
      created_at: asString(r.created_at),
    } satisfies SparkPointEvent;
  });
}
