"use client";

import { useEffect } from "react";

/**
 * components/push/PushBootstrap.tsx
 * ─────────────────────────────────────────────────────────────────────────
 * Registers the web-push service worker (/sw.js) once the app loads, so
 * push notifications can arrive even when Sparks is closed. Silent:
 * no UI, no permission prompt here — Settings → Notifications asks
 * for permission. If this browser cannot do push, nothing happens.
 */
export default function PushBootstrap() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      // Push simply stays unavailable; the Settings toggle explains it.
    });
  }, []);
  return null;
}
