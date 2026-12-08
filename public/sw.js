/**
 * public/sw.js — Sparks web-push service worker.
 * ─────────────────────────────────────────────────────────────────────────
 * Registered once by components/push/PushBootstrap.tsx (and again when
 * the user turns push on in Settings → Notifications). The browser
 * wakes this worker when a push arrives — even when Sparks is closed
 * and the browser is closed — and it shows a plain system
 * notification. Tapping the notification opens (or focuses) Sparks
 * at the right chat, call list, or Activity page.
 *
 * Honest limit: a web push can only show a notification. It cannot
 * show WhatsApp's full-screen incoming-call screen or ring like a
 * native call — tapping the notification is what opens Sparks.
 *
 * Plain script, no imports, no build step: it is served as-is from
 * the origin root (/sw.js). Keep it small.
 */

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }

  const title =
    typeof data.title === "string" && data.title ? data.title : "Sparks";
  const body = typeof data.body === "string" ? data.body : "";
  // The server only ever sends same-site paths (/chats/..., /calls,
  // /activity). Anything else falls back to the chats list.
  const url =
    typeof data.url === "string" && data.url.startsWith("/")
      ? data.url
      : "/chats";
  const tag = typeof data.tag === "string" ? data.tag : undefined;

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: "/icon",
      badge: "/icon",
      tag,
      data: { url },
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url =
    (event.notification.data && event.notification.data.url) || "/chats";

  event.waitUntil(
    (async () => {
      const fullUrl = new URL(url, self.location.origin).href;
      const allClients = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });

      // A tab already on the right page: just bring it forward.
      for (const client of allClients) {
        if (client.url === fullUrl && "focus" in client) {
          return client.focus();
        }
      }
      // Any Sparks tab: focus it and go to the right page.
      for (const client of allClients) {
        if ("focus" in client) {
          await client.focus();
          return client.navigate(fullUrl);
        }
      }
      // No tab open: open one.
      if (self.clients.openWindow) {
        return self.clients.openWindow(fullUrl);
      }
    })()
  );
});
