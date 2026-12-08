/**
 * services/push-service.ts
 * ─────────────────────────────────────────────────────────────────────────
 * Web Push, client side. Three jobs:
 *   1. enable/disable — the Settings → Notifications toggle subscribes
 *      this browser via the service worker and saves the subscription
 *      (RLS: a user owns only their own push_subscriptions rows).
 *   2. triggerPush — fire-and-forget: after the user sends a message,
 *      starts a call, or sends/accepts a Spark Request, the actor's
 *      client asks the server to push the OTHER side. It never throws
 *      and never blocks the action that triggered it; the server
 *      verifies the action really happened before sending anything.
 *   3. The VAPID public key — public by design (it goes to every
 *      browser). It comes from NEXT_PUBLIC_VAPID_PUBLIC_KEY, with the
 *      literal as fallback so a missing env var cannot silently break
 *      subscribe. The PRIVATE key is never here, never in the repo.
 */

import { createClient } from "@/lib/supabase";

const supabase = createClient();

export const VAPID_PUBLIC_KEY =
  process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY ??
  "BHdKtJ7UR0JA3hMecTy6XADOpjOmKHGzhU17shb-hyq2wG_JRmPVR24fFw7FwpMOnO81-OLCyT7pzZdK9YFx9v4";

export type PushKind = "message" | "call" | "spark_request" | "spark_accepted";

export interface PushTrigger {
  kind: PushKind;
  chatId?: string;
  messageId?: string;
  callId?: string;
  calleeId?: string;
  requestId?: string;
}

/** Push only exists where the browser has a service worker + PushManager. */
export function isPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
  return outputArray;
}

export type PushState =
  | { supported: false }
  | { supported: true; permission: NotificationPermission; enabled: boolean };

/** Current state for the Settings toggle: supported? permission? subscribed? */
export async function getPushState(): Promise<PushState> {
  if (!isPushSupported()) return { supported: false };
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    return {
      supported: true,
      permission: Notification.permission,
      enabled: subscription !== null,
    };
  } catch {
    return { supported: true, permission: Notification.permission, enabled: false };
  }
}

/**
 * Turn push on: ask permission, subscribe this browser, save the
 * subscription. On any failure the subscription is removed again so
 * the toggle and the server never disagree.
 */
export async function enablePushNotifications(): Promise<{ ok: boolean; message: string }> {
  if (!isPushSupported()) {
    return { ok: false, message: "Push notifications aren't supported in this browser." };
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    return { ok: false, message: "Notifications are off — allow them to turn push on." };
  }
  let subscription: PushSubscription | null = null;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js");
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
    });
  } catch {
    return { ok: false, message: "Couldn't turn push on. Please try again." };
  }
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    await subscription.unsubscribe().catch(() => {});
    return { ok: false, message: "Sign in first." };
  }
  const subJson = subscription.toJSON();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { error } = await (supabase.from("push_subscriptions") as any).upsert(
    {
      user_id: user.id,
      endpoint: subscription.endpoint,
      p256dh: subJson.keys?.p256dh ?? "",
      auth: subJson.keys?.auth ?? "",
      user_agent: navigator.userAgent,
    },
    { onConflict: "endpoint" }
  );
  if (error) {
    await subscription.unsubscribe().catch(() => {});
    return { ok: false, message: "Couldn't save this device. Please try again." };
  }
  return { ok: true, message: "Push notifications on." };
}

/** Turn push off: unsubscribe this browser and delete its row. Best-effort. */
export async function disablePushNotifications(): Promise<{ ok: boolean; message: string }> {
  if (!isPushSupported()) return { ok: false, message: "" };
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (supabase.from("push_subscriptions") as any)
        .delete()
        .eq("endpoint", subscription.endpoint);
      await subscription.unsubscribe();
    }
  } catch {
    // Best effort — the row and the subscription are both harmless if
    // one of the two deletes fails; the next enable upserts cleanly.
  }
  return { ok: true, message: "Push notifications off." };
}

/**
 * Ask the server to push the other side of something the user just
 * did. Fire-and-forget on purpose: the message/call/request already
 * succeeded, and a push failure must never fail it. The server
 * verifies the action really happened (and that the recipient wants
 * it) before sending anything, so a tampered client cannot push
 * strangers.
 */
export function triggerPush(trigger: PushTrigger): void {
  try {
    void fetch("/api/push/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(trigger),
    }).catch(() => {});
  } catch {
    // Never throw — the action that triggered the push already worked.
  }
}
