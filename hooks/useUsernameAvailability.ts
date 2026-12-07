/**
 * hooks/useUsernameAvailability.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Debounced live username availability check for the signup form. Calls
 * the is_username_available() RPC (works for unauthenticated visitors)
 * and exposes a clean status value the form can render as ✓/✗ feedback.
 */

"use client";

import { useEffect, useRef, useState } from "react";
import { checkUsernameAvailable } from "@/services/auth-service";
import { isValidUsername } from "@/lib/username";

export type UsernameStatus = "idle" | "checking" | "available" | "taken" | "invalid";

const DEBOUNCE_MS = 400;

/**
 * Debounced live availability check. `checkAvailable` defaults to the
 * anonymous check (signup); the change screen passes
 * checkUsernameAvailableForMe so a name the caller gave up within
 * 14 days reads as available to them. Pass "" to stay idle (the
 * change screen does that while the name equals the saved one).
 */
export function useUsernameAvailability(
  username: string,
  checkAvailable: (name: string) => Promise<boolean> = checkUsernameAvailable,
): UsernameStatus {
  const [status, setStatus] = useState<UsernameStatus>("idle");
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestRef = useRef<string>("");

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    const trimmed = username.trim().toLowerCase();

    if (!trimmed) {
      setStatus("idle");
      return;
    }

    if (!isValidUsername(trimmed)) {
      setStatus("invalid");
      return;
    }

    setStatus("checking");
    latestRef.current = trimmed;

    timerRef.current = setTimeout(async () => {
      const snapshot = trimmed;
      const available = await checkAvailable(snapshot);

      // Discard stale results if the user kept typing while this was in flight.
      if (latestRef.current !== snapshot) return;

      setStatus(available ? "available" : "taken");
    }, DEBOUNCE_MS);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [username, checkAvailable]);

  return status;
}
