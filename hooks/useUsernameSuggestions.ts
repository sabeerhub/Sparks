/**
 * hooks/useUsernameSuggestions.ts
 * ─────────────────────────────────────────────────────────────────────────
 * When the username someone typed is taken, find 4 free alternatives
 * to suggest (owner decision 2026-12-07 — like Instagram). Candidates
 * come from lib/username.ts (suggestUsernameVariants, pure and
 * rule-checked); each one is verified as actually free with the
 * caller's availability check before it is ever shown, so a name held
 * for someone else in the 14-day window can never be suggested to a
 * stranger.
 *
 * Checks run in parallel batches of 6 and stop as soon as 4 free
 * names are found, so a suggestion run is at most a few round trips
 * — the database is never hammered. The anonymous check
 * (is_username_available) is used at signup; the change screen passes
 * the for-me check (is_username_available_for_me), so a name the
 * caller gave up within 14 days can be suggested back to them.
 */

"use client";

import { useEffect, useRef, useState } from "react";
import { suggestUsernameVariants } from "@/lib/username";
import type { UsernameStatus } from "@/hooks/useUsernameAvailability";

const BATCH_SIZE = 6;
const MAX_SUGGESTIONS = 4;

export function useUsernameSuggestions(
  username: string,
  status: UsernameStatus,
  checkAvailable: (name: string) => Promise<boolean>,
): string[] {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const runRef = useRef(0);

  useEffect(() => {
    if (status !== "taken") {
      setSuggestions([]);
      return;
    }

    const runId = ++runRef.current;
    const candidates = suggestUsernameVariants(username);
    if (candidates.length === 0) {
      setSuggestions([]);
      return;
    }

    let cancelled = false;
    (async () => {
      const found: string[] = [];
      for (let i = 0; i < candidates.length && found.length < MAX_SUGGESTIONS; i += BATCH_SIZE) {
        const batch = candidates.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(batch.map((c) => checkAvailable(c).catch(() => false)));
        if (cancelled || runRef.current !== runId) return;
        for (let j = 0; j < batch.length && found.length < MAX_SUGGESTIONS; j++) {
          const candidate = batch[j];
          if (results[j] === true && candidate !== undefined) found.push(candidate);
        }
      }
      if (!cancelled && runRef.current === runId) setSuggestions(found);
    })();

    return () => {
      cancelled = true;
    };
  }, [username, status, checkAvailable]);

  return suggestions;
}
